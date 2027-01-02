import "server-only";

import { getPrisma } from "@/lib/prisma";
import { eligibilityProblem, hasAgeLimit, hasEligibility, type AttendeeFacts } from "@/modules/attendee-groups/constraints";
import { ATTENDEE_GROUPS_MODULE_KEY, type SelfChoiceView } from "@/modules/attendee-groups/domain";
import {
  AttendeeGroupError,
  attendeeFacts,
  attendeeSelect,
  attendeeView,
  audit,
  currentMemberships,
  liveAttendee,
  liveRules,
  lockType,
  rulesFor,
  writeMembership,
  type Tx,
} from "@/modules/attendee-groups/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";

/**
 * Registrants choosing a group for their own people from the private registration page (#2444). The caller has already
 * proved the registration with its private link.
 *
 * A registrant never overrides anything. Only a place they chose themselves can be changed: staff placements stay. Anyone
 * named in a keep-together or keep-apart rule is placed by staff, whichever group they ask for, so a refusal never says
 * anything about where another person is. A place made from another registration (the same person can be on two) is
 * neither shown nor changed here. Capacity is always enforced here, also where it is advisory for staff, and
 * places wanted by a waiting list are kept for it. Nothing about other attendees is returned beyond free places.
 */

export type SelfChoiceAccess = { eventId: string; registrationId: string };

const unavailable = () => new AttendeeGroupError("NOT_FOUND", "Choosing a group is not open.");

/** Until the event starts, for a published event that is not archived, with the module on. */
async function choosingOpen(client: Tx, eventId: string) {
  if (!(await isModuleEnabled(eventId, ATTENDEE_GROUPS_MODULE_KEY))) return false;
  const event = await client.event.findUnique({ where: { id: eventId }, select: { startsAt: true, isPublished: true, archivedAt: true } });
  return Boolean(event && event.isPublished && !event.archivedAt && event.startsAt.getTime() > Date.now());
}

async function loadType(client: Tx, access: SelfChoiceAccess, groupTypeId: string) {
  const { eventId, registrationId } = access;
  const type = await client.attendeeGroupType.findFirst({ where: { id: groupTypeId, eventId, removedAt: null, selfChoice: true, isPrivate: false } });
  if (!type) return null;
  const rows = await client.registrationAttendee.findMany({
    where: { eventId, registrationId, ...liveAttendee },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: attendeeSelect,
  });
  const seen = new Set<string>();
  const people = rows.map(attendeeView).filter((view) => !seen.has(view.personId) && seen.add(view.personId));
  const groups = await client.attendeeGroup.findMany({ where: { eventId, groupTypeId, removedAt: null }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] });
  const members = await currentMemberships(client, { eventId, groupTypeId });
  // Every open row of these people, counted now or not: one that staff made keeps the choice with staff.
  const open = await client.attendeeGroupMembership.findMany({
    where: { eventId, groupTypeId, endedAt: null, OR: [{ personId: { in: people.map((view) => view.personId) } }, { attendeeId: { in: people.map((view) => view.id) } }] },
    select: { id: true, groupId: true, personId: true, attendeeId: true, startedByUserId: true, attendee: { select: { registrationId: true, personId: true, countsForEvent: true, registration: { select: { status: true } } } } },
  });
  // A place this person holds through another live registration is that registration's to change.
  const elsewhere = new Set(open.flatMap((row) => (row.attendee && row.attendee.personId === row.personId && row.attendee.registrationId !== registrationId
    && row.attendee.countsForEvent && (row.attendee.registration.status === "SUBMITTED" || row.attendee.registration.status === "CONFIRMED") ? [row.personId] : [])));
  const waits = await client.attendeeGroupWaitlistEntry.findMany({
    where: { eventId, groupTypeId, endedAt: null, attendee: { is: liveAttendee } },
    select: { groupId: true, personId: true, attendee: { select: { personId: true } } },
  });
  const inLine = waits.filter((row) => row.attendee?.personId === row.personId);
  const rules = await liveRules(client, eventId, people.map((view) => view.personId));
  const ruled = new Set(rulesFor(rules.pairs, groupTypeId).filter((rule) => rule.kind !== "WOULD_LIKE").flatMap((rule) => [rule.a, rule.b]));
  const facts = hasEligibility(type) ? await attendeeFacts(client, eventId, { registrationId }) : new Map<string, AttendeeFacts>();
  const eligible = (attendeeId: string) => {
    if (!hasEligibility(type)) return true;
    const known = facts.get(attendeeId);
    return Boolean(known) && !eligibilityProblem(type, hasAgeLimit(type) ? known! : { ...known!, age: null });
  };

  const ownAttendees = new Set(rows.map((row) => row.id));
  // A type that keeps registrations together is one choice for everyone who can be in it.
  const can = people.filter((view) => eligible(view.id));
  const units = type.keepRegistrationsTogether ? (can.length > 0 ? [can] : []) : can.map((view) => [view]);
  const choosers = units.map((unit) => {
    const ids = new Set(unit.map((view) => view.personId));
    const attendeeIds = new Set(unit.map((view) => view.id));
    // Also a row left on the attendee row by someone it belonged to before, which a new choice has to end.
    const places = open.filter((row) => ids.has(row.personId) || (row.attendeeId !== null && attendeeIds.has(row.attendeeId)));
    const other = unit.some((view) => elsewhere.has(view.personId));
    const groupIds = unit.map((view) => members.find((row) => row.personId === view.personId && ownAttendees.has(row.attendeeId as string))?.groupId ?? null);
    // Where registrations stay together, a staff place for anyone on it counts, also someone no longer eligible.
    const together = type.keepRegistrationsTogether ? new Set(people.map((view) => view.personId)) : ids;
    const staffPlaced = open.some((row) => together.has(row.personId) && row.startedByUserId !== null);
    const strandedElsewhere = type.keepRegistrationsTogether && open.some((row) => together.has(row.personId) && !ids.has(row.personId));
    const named = unit.some((view) => ruled.has(rules.idOf(view.personId)));
    return {
      attendeeIds: unit.map((view) => view.id),
      personIds: [...ids],
      names: unit.map((view) => view.name),
      // Null when they are in none, or not all in the same one.
      groupId: !other && groupIds.every((id) => id === groupIds[0]) ? groupIds[0] ?? null : null,
      split: !other && groupIds.some((id) => id !== groupIds[0]),
      // One message for every reason, so the page does not say which it is.
      locked: staffPlaced || named || other || strandedElsewhere,
      open: places,
    };
  });
  const freeIn = (group: { id: string; capacity: number }, movers: ReadonlySet<string>) => group.capacity
    - members.filter((row) => row.groupId === group.id && !movers.has(row.personId)).length
    - inLine.filter((row) => row.groupId === group.id).length;
  return { type, groups, choosers, freeIn };
}

/** What the private page offers, one entry per group type people may choose in. Empty when choosing is closed. */
export async function getSelfChoiceView(access: SelfChoiceAccess): Promise<SelfChoiceView[]> {
  const prisma = getPrisma();
  if (!(await choosingOpen(prisma, access.eventId))) return [];
  const types = await prisma.attendeeGroupType.findMany({
    where: { eventId: access.eventId, removedAt: null, selfChoice: true, isPrivate: false },
    orderBy: [{ nameKey: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const views: SelfChoiceView[] = [];
  for (const { id } of types) {
    const loaded = await loadType(prisma, access, id);
    if (!loaded || loaded.groups.length === 0 || loaded.choosers.length === 0) continue;
    const offered = loaded.choosers.some((chooser) => !chooser.locked);
    views.push({
      groupTypeId: id,
      typeName: loaded.type.name,
      // Sent once for the type, and not at all when every row is locked.
      groups: offered ? loaded.groups.map((group) => ({
        id: group.id,
        name: group.name,
        locationText: group.locationText,
        leaderName: group.leaderName,
        placesLeft: Math.max(0, loaded.freeIn(group, new Set())),
      })) : [],
      choosers: loaded.choosers.map((chooser) => {
        const movers = new Set(chooser.personIds);
        return {
          attendeeIds: chooser.attendeeIds,
          names: chooser.names,
          groupId: chooser.groupId,
          split: chooser.split,
          locked: chooser.locked,
          openGroupIds: chooser.locked ? [] : loaded.groups.filter((group) => group.id === chooser.groupId || loaded.freeIn(group, movers) >= chooser.attendeeIds.length).map((group) => group.id),
        };
      }),
    });
  }
  return views;
}

/** Puts one row of the page's people in a group, or takes them out of the one they chose. */
export async function chooseGroup(access: SelfChoiceAccess, input: { groupTypeId: string; attendeeIds: readonly string[]; groupId: string | null }) {
  const { eventId } = access;
  await getPrisma().$transaction(async (tx) => {
    // The same lock staff changes take, so capacity is counted while nobody else can add to the group.
    await lockType(tx, eventId, input.groupTypeId);
    if (!(await choosingOpen(tx, eventId))) throw unavailable();
    const loaded = await loadType(tx, access, input.groupTypeId);
    if (!loaded) throw unavailable();
    const asked = new Set(input.attendeeIds);
    const chooser = loaded.choosers.find((row) => row.attendeeIds.length === asked.size && row.attendeeIds.every((id) => asked.has(id)));
    if (!chooser) throw new AttendeeGroupError("CHANGED", "This registration has changed. Reload the page.");
    if (chooser.locked) throw new AttendeeGroupError("FORBIDDEN", "The event team chooses this group.");

    if (input.groupId === null) {
      if (chooser.open.length === 0) return;
      await tx.attendeeGroupMembership.updateMany({ where: { id: { in: chooser.open.map((row) => row.id) } }, data: { endedAt: new Date(), endedByRegistrantChoice: true } });
      for (const row of chooser.open) await audit(tx, eventId, null, "ATTENDEE_GROUP_MEMBER_REMOVED", "AttendeeGroupMembership", row.id, "A registrant left a group they had chosen.", { groupId: row.groupId });
      return;
    }

    const group = loaded.groups.find((row) => row.id === input.groupId);
    if (!group) throw new AttendeeGroupError("CHANGED", "That group no longer exists. Reload the page.");
    const movers = new Set(chooser.personIds);
    const toMove = chooser.attendeeIds.flatMap((attendeeId, index) => {
      const personId = chooser.personIds[index]!;
      const places = chooser.open.filter((row) => row.personId === personId || row.attendeeId === attendeeId);
      return places.length === 1 && places[0]!.groupId === group.id && places[0]!.personId === personId && places[0]!.attendeeId === attendeeId ? [] : [{ attendeeId, personId, open: places }];
    });
    if (toMove.length === 0) return;
    if (loaded.freeIn(group, movers) < chooser.attendeeIds.length) throw new AttendeeGroupError("GROUP_FULL", "That group is full.");
    for (const move of toMove) {
      await writeMembership(tx, { eventId, groupTypeId: input.groupTypeId, groupId: group.id, ...move, actorUserId: null, override: null });
    }
  });
}
