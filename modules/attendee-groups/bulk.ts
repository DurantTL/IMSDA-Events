import "server-only";

import { getPrisma } from "@/lib/prisma";
import { hasAgeLimit, unmetPreferences, unmetPreferenceText, type RuleKind } from "@/modules/attendee-groups/constraints";
import { nameKey, MAX_GROUP_MOVES, NOT_IN_A_GROUP, unassignedAttendees, type ApplyMove, type AttendeeView, type FillPreview, type ImportPreview, type PlannedMove } from "@/modules/attendee-groups/domain";
import { checkMoves, issueSentences, proposeFill, settleMoves, type Move, type PlacedSeat, type PlanContext, type Seat } from "@/modules/attendee-groups/placement";
import {
  AttendeeGroupError,
  attendeeFacts,
  attendeeSelect,
  attendeeView,
  currentMemberships,
  liveAttendee,
  liveRules,
  lockGroup,
  lockType,
  rulesFor,
  samePerson,
  writeMembership,
  type Tx,
} from "@/modules/attendee-groups/repository";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { parseCsvRecords, CsvImportError } from "@/modules/imports/csv-parser";

/**
 * Placing several people at once (#89): a whole registration, filling groups and a CSV import. Previews only read.
 * Every write locks the group type, reads everything again and checks it with the same rules as one assignment, then
 * makes all of the moves or none of them.
 */

const BATCH_TRANSACTION = { maxWait: 10_000, timeout: 60_000 };

async function loadContext(client: Tx, eventId: string, groupTypeId: string) {
  const type = await client.attendeeGroupType.findFirst({ where: { id: groupTypeId, eventId, removedAt: null } });
  if (!type) throw new AttendeeGroupError("NOT_FOUND", "That group type no longer exists.");
  const groups = await client.attendeeGroup.findMany({ where: { eventId, groupTypeId, removedAt: null }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] });
  const rows = await client.registrationAttendee.findMany({
    where: { eventId, ...liveAttendee },
    orderBy: [{ registration: { confirmationCode: "asc" } }, { position: "asc" }, { id: "asc" }],
    select: attendeeSelect,
  });
  const current = await currentMemberships(client, { eventId, groupTypeId });
  const held = (await client.attendeeGroupMembership.findMany({
    where: { eventId, groupTypeId, endedAt: null, attendeeId: { not: null }, id: { notIn: current.map((row) => row.id) } },
    select: { id: true, groupId: true, attendeeId: true, personId: true, attendee: { select: attendeeSelect } },
  })).filter(samePerson);
  const rules = await liveRules(client, eventId, [...rows.map((row) => row.personId), ...held.map((row) => row.personId)]);
  const views = rows.map(attendeeView);
  const seat = (view: AttendeeView): Seat => ({ attendeeId: view.id, personId: view.personId, person: rules.idOf(view.personId), registrationId: view.registrationId, name: view.name });
  const placed = (row: (typeof current)[number] | (typeof held)[number]): PlacedSeat => ({ ...seat(attendeeView(row.attendee!)), groupId: row.groupId });
  const context: PlanContext = {
    type, groups,
    members: current.map(placed),
    held: held.map(placed),
    rules: rulesFor(rules.pairs, groupTypeId),
    facts: await attendeeFacts(client, eventId),
  };
  return { type, context, views, seat, current };
}

type Loaded = Awaited<ReturnType<typeof loadContext>>;

function plannedMove(loaded: Loaded, move: Move): PlannedMove {
  const view = loaded.views.find((row) => row.id === move.attendeeId)!;
  const groupName = new Map(loaded.context.groups.map((group) => [group.id, group.name]));
  const from = loaded.current.find((row) => row.personId === move.personId)?.groupId ?? null;
  return {
    attendeeId: move.attendeeId, groupId: move.groupId, fromGroupId: from, name: view.name, confirmationCode: view.confirmationCode,
    groupName: groupName.get(move.groupId)!, fromGroupName: from && from !== move.groupId ? groupName.get(from) ?? null : null,
  };
}

/** The open rows a move replaces: any of this type for this person or this attendee row, counted now or not. */
const openRows = (tx: Tx, eventId: string, groupTypeId: string, move: Seat) => tx.attendeeGroupMembership.findMany({
  where: { eventId, groupTypeId, endedAt: null, OR: [{ personId: move.personId }, { attendeeId: move.attendeeId }] },
  select: { id: true, groupId: true, personId: true },
});

/** Free places kept for each group's line, and the people they are kept for. Only those who count now are in line. */
async function waitingLine(eventId: string, groupTypeId: string, loaded: Loaded) {
  const entries = await getPrisma().attendeeGroupWaitlistEntry.findMany({
    where: { eventId, groupTypeId, endedAt: null },
    orderBy: [{ addedAt: "asc" }, { id: "asc" }],
    select: { groupId: true, personId: true, attendeeId: true },
  });
  const reserved = new Map<string, number>();
  const waiting = new Map<string, string>();
  for (const group of loaded.context.groups) {
    const inLine = entries.flatMap((entry) => (entry.groupId === group.id ? loaded.views.filter((view) => view.id === entry.attendeeId && view.personId === entry.personId) : []));
    const free = group.capacity - loaded.context.members.filter((row) => row.groupId === group.id).length;
    if (free <= 0 || inLine.length === 0) continue;
    reserved.set(group.id, Math.min(free, inLine.length));
    for (const view of inLine.slice(0, free)) waiting.set(loaded.seat(view).person, `A place in ${group.name} is kept for its waiting list. Move people in from that group's list.`);
  }
  return { reserved, waiting };
}

export async function previewFill(eventId: string, groupTypeId: string): Promise<FillPreview> {
  const loaded = await loadContext(getPrisma(), eventId, groupTypeId);
  const unassigned = unassignedAttendees({ attendees: loaded.views, memberships: loaded.current.map((row) => ({ ...row, attendeeId: row.attendeeId as string })) }, groupTypeId);
  const line = await waitingLine(eventId, groupTypeId, loaded);
  const { moves, unplaced, remaining } = proposeFill({ ...loaded.context, ...line }, unassigned.map(loaded.seat), MAX_GROUP_MOVES);
  const reserved = loaded.context.groups.flatMap((group) => {
    const places = line.reserved.get(group.id);
    return places ? [`${places} ${places === 1 ? "place" : "places"} in ${group.name} ${places === 1 ? "is" : "are"} kept for its waiting list.`] : [];
  });
  const codeOf = new Map(loaded.views.map((view) => [view.id, view.confirmationCode]));
  // What the proposal would leave unmet, among everyone.
  const after = [...loaded.context.members, ...moves];
  const nameOf = new Map([...loaded.views.map((view) => loaded.seat(view)).map((seat) => [seat.person, seat.name] as const)]);
  const groupName = new Map(loaded.context.groups.map((group) => [group.id, group.name]));
  const named = (ids: string[]) => ids.map((id) => groupName.get(id)!);
  const unmet = unmetPreferences(loaded.context.rules, after, new Set(nameOf.keys()))
    .map(({ rule, first, second }) => unmetPreferenceText(nameOf.get(rule.a)!, nameOf.get(rule.b)!, named(first), named(second)));
  return {
    reserved,
    unmet,
    moves: moves.map((move) => plannedMove(loaded, move)),
    remaining,
    unplaced: unplaced.map(({ seat, reason }) => ({ attendeeId: seat.attendeeId, name: seat.name, confirmationCode: codeOf.get(seat.attendeeId)!, reason })),
  };
}

const HEADERS = {
  code: ["confirmation_code", "registration_code"],
  first: ["first_name"],
  last: ["last_name"],
  group: ["group", "group_name"],
  type: ["group_type"],
} as const;
const headerKey = (value: string) => value.replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[\s-]+/g, "_");

function readRows(csv: string) {
  let records: ReturnType<typeof parseCsvRecords>;
  try {
    records = parseCsvRecords(csv);
  } catch (error) {
    if (error instanceof CsvImportError) throw new AttendeeGroupError("INVALID_FILE", error.message);
    throw error;
  }
  const headers = records[0]!.values.map(headerKey);
  const column = (names: readonly string[]) => headers.findIndex((header) => names.includes(header));
  const at = { code: column(HEADERS.code), first: column(HEADERS.first), last: column(HEADERS.last), group: column(HEADERS.group), type: column(HEADERS.type) };
  if (at.code < 0 || at.first < 0 || at.last < 0 || at.group < 0) {
    throw new AttendeeGroupError("INVALID_FILE", "The first row needs these column names: Registration code, First name, Last name, Group.");
  }
  if (records.length === 1) throw new AttendeeGroupError("INVALID_FILE", "The file has column names and no rows.");
  if (records.length - 1 > MAX_GROUP_MOVES) throw new AttendeeGroupError("INVALID_FILE", `Use ${MAX_GROUP_MOVES} rows or fewer in one file.`);
  // Our own download puts an apostrophe before a value a spreadsheet could run as a formula.
  const cell = (row: string[], index: number) => (index < 0 ? "" : (row[index] ?? "").replace(/^'(?=[=+\-@\t\r])/, "").trim());
  return records.slice(1).map(({ values, record }) => ({
    row: record, code: cell(values, at.code), first: cell(values, at.first), last: cell(values, at.last), group: cell(values, at.group), type: cell(values, at.type),
  }));
}

export async function previewImport(eventId: string, groupTypeId: string, csv: string): Promise<ImportPreview> {
  const rows = readRows(csv);
  const loaded = await loadContext(getPrisma(), eventId, groupTypeId);
  const byCode = new Map<string, AttendeeView[]>();
  for (const view of loaded.views) {
    const code = view.confirmationCode.toUpperCase();
    byCode.set(code, [...(byCode.get(code) ?? []), view]);
  }
  const groupByName = new Map(loaded.context.groups.map((group) => [nameKey(group.name), group]));
  const problems: ImportPreview["problems"] = [];
  const moves: Array<Move & { row: number }> = [];
  const seen = new Set<string>();
  let unchanged = 0;
  for (const line of rows) {
    const label = `${line.first} ${line.last}`.trim() || "No name";
    const refuse = (reason: string) => problems.push({ row: line.row, name: label, reason });
    if (line.type && nameKey(line.type) !== nameKey(loaded.type.name)) { refuse(`This row is for another group type (${line.type}).`); continue; }
    if (!line.code || !line.first || !line.last || !line.group) { refuse("Fill in the registration code, first name, last name and group."); continue; }
    const onRegistration = byCode.get(line.code.toUpperCase());
    if (!onRegistration) { refuse(`No submitted or confirmed registration has the code ${line.code}.`); continue; }
    const matches = onRegistration.filter((view) => nameKey(view.firstName) === nameKey(line.first) && nameKey(view.lastName) === nameKey(line.last));
    if (matches.length === 0) { refuse("Nobody on that registration has this name."); continue; }
    if (matches.length > 1) { refuse("Two people on that registration have this name. Add them by hand."); continue; }
    // The downloaded lists include people with no group. Such a row changes nothing; it never removes anyone.
    if (nameKey(line.group) === nameKey(NOT_IN_A_GROUP)) {
      const there = loaded.current.find((row) => row.personId === matches[0]!.personId);
      const name = there && loaded.context.groups.find((row) => row.id === there.groupId)?.name;
      if (name) refuse(`The row says ${NOT_IN_A_GROUP}, but they are in ${name}. Importing does not remove anyone; use that group's list.`);
      else unchanged += 1;
      continue;
    }
    const group = groupByName.get(nameKey(line.group));
    if (!group) { refuse(`There is no group named ${line.group} in ${loaded.type.name}.`); continue; }
    const seat = loaded.seat(matches[0]!);
    if (seen.has(seat.personId)) { refuse("This person is already on an earlier row."); continue; }
    seen.add(seat.personId);
    if (loaded.current.some((row) => row.personId === seat.personId && row.attendeeId === seat.attendeeId && row.groupId === group.id && row.startedByUserId !== null)) { unchanged += 1; continue; }
    moves.push({ ...seat, groupId: group.id, row: line.row });
  }
  const { accepted, refused } = settleMoves(loaded.context, moves);
  problems.push(...refused.map(({ move, reason }) => ({ row: move.row, name: move.name, reason })));
  return { moves: accepted.map((move) => plannedMove(loaded, move)), problems: problems.sort((left, right) => left.row - right.row), unchanged };
}

/** Makes exactly the moves a preview showed, or none when anything has changed or would now break a rule or capacity. */
export async function applyMoves(eventId: string, groupTypeId: string, requested: readonly ApplyMove[], actorUserId: string) {
  const stale = (detail: string) => new AttendeeGroupError("CHANGED", `Nothing was changed. ${detail} Preview again.`);
  return getPrisma().$transaction(async (tx) => {
    await lockType(tx, eventId, groupTypeId);
    const loaded = await loadContext(tx, eventId, groupTypeId);
    const people = new Set<string>();
    const moves = requested.map((request): Move => {
      const view = loaded.views.find((row) => row.id === request.attendeeId);
      if (!view || !loaded.context.groups.some((group) => group.id === request.groupId)) throw stale("A person or group in the preview is no longer there.");
      const from = loaded.current.find((row) => row.personId === view.personId)?.groupId ?? null;
      if (people.has(view.personId) || from !== request.fromGroupId) throw stale(`${view.name} has been moved since the preview.`);
      people.add(view.personId);
      return { ...loaded.seat(view), groupId: request.groupId };
    });
    const { refused } = settleMoves(loaded.context, moves);
    if (refused.length > 0) throw stale(`${refused[0]!.move.name}: ${refused[0]!.reason}`);
    for (const move of moves) {
      await writeMembership(tx, {
        eventId, groupTypeId, groupId: move.groupId, attendeeId: move.attendeeId, personId: move.personId, actorUserId,
        open: await openRows(tx, eventId, groupTypeId, move), override: null,
      });
    }
    await writeAuditLog({ eventId, actorUserId, action: "ATTENDEE_GROUP_MEMBERS_APPLIED", entityType: "AttendeeGroupType", entityId: groupTypeId, summary: "Applied a group preview.", metadata: { people: moves.length } }, tx);
    return { applied: moves.length };
  }, BATCH_TRANSACTION);
}

export type PlaceRegistrationOptions = {
  expectedMoveIds?: readonly string[];
  overrideReason?: string;
  overrideRuleKeys?: readonly string[];
  canOverrideKeepApart?: boolean;
};

/**
 * Puts everyone on these registrations in one group, all or none. Eligibility and a hard capacity refuse; a keep-together
 * or keep-apart rule needs a reason as for one person (keep-apart also `canOverrideKeepApart`).
 */
async function placeRegistrations(
  eventId: string,
  groupId: string,
  registrationsOf: (tx: Tx) => Promise<readonly string[]>,
  actorUserId: string,
  options: PlaceRegistrationOptions,
) {
  return getPrisma().$transaction(async (tx) => {
    const group = await lockGroup(tx, eventId, groupId);
    const loaded = await loadContext(tx, eventId, group.groupTypeId);
    const registrationIds = new Set(await registrationsOf(tx));
    const household = loaded.views.filter((view) => registrationIds.has(view.registrationId));
    if (household.length === 0) throw new AttendeeGroupError("NOT_ELIGIBLE", "Only attendees on a submitted or confirmed registration for this event can be put in a group.");
    const people = new Set<string>();
    const moves: Move[] = [];
    for (const view of household) {
      const there = loaded.current.find((row) => row.personId === view.personId);
      // Someone who chose this group themselves is added again, so the place becomes a staff one.
      if (people.has(view.personId) || (there?.groupId === groupId && there.attendeeId === view.id && there.startedByUserId !== null)) continue;
      people.add(view.personId);
      if (there && there.groupId !== groupId && !options.expectedMoveIds?.includes(view.id)) {
        throw new AttendeeGroupError("CHANGED", `${view.name} is now in another group. Reload the page.`);
      }
      moves.push({ ...loaded.seat(view), groupId });
    }
    if (moves.length === 0) return { added: 0 };
    if (moves.length > MAX_GROUP_MOVES) throw new AttendeeGroupError("GROUP_FULL", `Nobody was added. Add ${MAX_GROUP_MOVES} people or fewer at a time.`);
    // Without an age limit, a missing age changes nothing; the same as adding one person.
    const context = hasAgeLimit(loaded.context.type) ? loaded.context : { ...loaded.context, facts: new Map([...loaded.context.facts].map(([id, facts]) => [id, { ...facts, age: null }])) };
    const issues = checkMoves(context, moves, { enforceCapacity: false, skipBlocked: false });
    const ineligible = moves.flatMap((move, index) => (issues[index]!.eligibility ? [`${move.name}: ${issues[index]!.eligibility}`] : []));
    if (ineligible.length > 0) throw new AttendeeGroupError("NOT_ELIGIBLE", `Nobody was added. ${ineligible.join(" ")}`);
    if (issues.some((row) => row.full !== null)) {
      const inGroup = context.members.filter((row) => row.groupId === groupId && !moves.some((move) => move.personId === row.personId)).length;
      throw new AttendeeGroupError("GROUP_FULL", `Nobody was added. That group does not have room for ${moves.length} more (${inGroup} of ${group.capacity}).`);
    }

    const splitKey = (index: number) => `registration:${moves[index]!.registrationId}`;
    const kindsOf = (index: number) => [...new Set<RuleKind>([...issues[index]!.conflicts.map((conflict) => conflict.kind), ...(issues[index]!.split.length > 0 ? ["KEEP_TOGETHER" as const] : [])])];
    const keysOf = (index: number) => [...new Set([...issues[index]!.conflicts.map((conflict) => conflict.ruleId), ...(issues[index]!.split.length > 0 ? [splitKey(index)] : [])])];
    const ruleKeys = [...new Set(moves.flatMap((_, index) => keysOf(index)))];
    if (ruleKeys.length > 0) {
      const sentences = moves.flatMap((move, index) => issueSentences(context, move, issues[index]!).map((sentence) => `${move.name}: ${sentence}`)).join(" ");
      if (moves.some((_, index) => kindsOf(index).includes("KEEP_APART")) && !options.canOverrideKeepApart) {
        throw new AttendeeGroupError("KEEP_APART", `${sentences} Only an event administrator can override a keep-apart rule.`);
      }
      if (!options.overrideReason || ruleKeys.some((key) => !options.overrideRuleKeys?.includes(key))) throw new AttendeeGroupError("RULE_CONFLICT", sentences, { ruleKeys });
    }
    // One reason covers everyone placed, so it is about one set of people: everyone on those registrations (also those
    // not counted now) and the other half of every broken rule. Removing any of them clears it from every row.
    const onRegistration = ruleKeys.length > 0 ? await tx.registrationAttendee.findMany({ where: { eventId, registrationId: { in: [...registrationIds] } }, select: { personId: true } }) : [];
    const about = [...new Set([
      ...onRegistration.map((row) => row.personId),
      ...issues.flatMap((row) => row.conflicts.map((conflict) => conflict.partner.personId)),
    ])];
    for (const [index, move] of moves.entries()) {
      const kinds = kindsOf(index);
      await writeMembership(tx, {
        eventId, groupTypeId: group.groupTypeId, groupId, attendeeId: move.attendeeId, personId: move.personId, actorUserId,
        open: await openRows(tx, eventId, group.groupTypeId, move),
        override: kinds.length > 0 ? { reason: options.overrideReason!, kinds, ruleKeys: keysOf(index), about } : null,
      });
    }
    return { added: moves.length };
  }, BATCH_TRANSACTION);
}

/** A whole registration at once. */
export const placeRegistration = (eventId: string, groupId: string, registrationId: string, actorUserId: string, options: PlaceRegistrationOptions = {}) =>
  placeRegistrations(eventId, groupId, async () => [registrationId], actorUserId, options);

/** A whole club at once: every team it registered for this event. */
export const placeClub = (eventId: string, groupId: string, organizationId: string, actorUserId: string, options: PlaceRegistrationOptions = {}) =>
  placeRegistrations(eventId, groupId, async (tx) => (await tx.clubEventRegistration.findMany({
    where: { eventId, organizationId },
    select: { registrationId: true },
  })).map((row) => row.registrationId), actorUserId, options);
