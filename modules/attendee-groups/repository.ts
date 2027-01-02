import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  ATTENDEE_GROUPS_MODULE_KEY,
  nameKey,
  typeRoster,
  type TypeRoster,
  type AttendeeView,
  type CurrentGroup,
  type GroupInput,
  type GroupTypeInput,
  type GroupsState,
  type GroupView,
  type RosterView,
  type RosterExtras,
  NO_EXTRAS,
  type RuleInput,
  type RuleView,
  type ViolationView,
} from "@/modules/attendee-groups/domain";
import {
  brokenRules,
  conflictsFor,
  eligibilityProblem,
  unmetPreferences,
  unmetPreferenceText,
  hasAgeLimit,
  hasEligibility,
  type AttendeeFacts,
  type PairRule,
  type RuleKind,
} from "@/modules/attendee-groups/constraints";
import { stationAttendeeTypeLabel } from "@/modules/checkin-stations/domain";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { eventStartDate, minorStatusAt, personAgeFromAnswers } from "@/modules/guardian-authority/domain";
import { resolveCanonicalPersonIds } from "@/modules/people/person-merge-repository";
import { compareByName } from "@/lib/list-sort";
import { formatPersonName } from "@/lib/person-name";

/**
 * Attendee groups (#89). Every change locks its group type row first, so two staff working in the same type take turns:
 * capacity is counted and "one group of a type per person", eligibility and keep-apart are checked while nobody else can
 * add to it. The partial unique index on current memberships backs the second rule. A rule change locks every type it
 * applies to. Audit entries hold ids and counts, never names or typed reasons.
 */

export class AttendeeGroupError extends Error {
  constructor(public readonly code: "MODULE_OFF" | "NOT_FOUND" | "NAME_TAKEN" | "GROUP_FULL" | "CAPACITY_TOO_LOW" | "NOT_ELIGIBLE" | "CHANGED"
    | "RULE_CONFLICT" | "KEEP_APART" | "RULE_EXISTS" | "SAME_PERSON" | "FORBIDDEN" | "INVALID_TYPES" | "INVALID_FILE" | "HAS_ROOM" | "ALREADY_THERE", message: string,
    /** For RULE_CONFLICT: the keys of what would be overridden. */
    public readonly details?: { ruleKeys: string[] }) {
    super(message);
    this.name = "AttendeeGroupError";
  }
}

export async function requireAttendeeGroupsOn(eventId: string) {
  if (!(await isModuleEnabled(eventId, ATTENDEE_GROUPS_MODULE_KEY))) {
    throw new AttendeeGroupError("MODULE_OFF", "Attendee groups are off for this event.");
  }
}

export type Tx = Prisma.TransactionClient;

/** How the history names a change made from the private registration page. */
const REGISTRANT = "The registrant";

/** Who counts: on a submitted or confirmed registration, and holding a seat of their own (#2080). */
export const liveAttendee = { countsForEvent: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } } satisfies Prisma.RegistrationAttendeeWhereInput;
export const attendeeSelect = {
  id: true, personId: true, registrationId: true, attendeeType: true, profileSnapshot: true,
  person: { select: { firstName: true, lastName: true, anonymizedAt: true } },
  attendeeTypeDefinition: { select: { label: true } },
  registration: { select: { confirmationCode: true, contactSnapshot: true, accountHolderPerson: { select: { firstName: true, lastName: true, anonymizedAt: true } } } },
} satisfies Prisma.RegistrationAttendeeSelect;

const jsonRecord = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;

/** The registration contact's name, as event emails address it. Not the email or phone. */
function contactNameOf(registration: Prisma.RegistrationAttendeeGetPayload<{ select: typeof attendeeSelect }>["registration"]) {
  const holder = registration.accountHolderPerson;
  const contact = holder.anonymizedAt ? {} : jsonRecord(registration.contactSnapshot);
  const text = (value: unknown) => (typeof value === "string" ? value : null);
  // A blank contact name falls back to the account holder.
  return formatPersonName({ firstName: text(contact.firstName), lastName: text(contact.lastName) }) || formatPersonName(holder);
}

export function attendeeView(row: Prisma.RegistrationAttendeeGetPayload<{ select: typeof attendeeSelect }>): AttendeeView {
  // Once a person is anonymized the registration's own copy of their name is not shown.
  const profile = (!row.person.anonymizedAt && row.profileSnapshot && typeof row.profileSnapshot === "object" && !Array.isArray(row.profileSnapshot) ? row.profileSnapshot : {}) as Record<string, unknown>;
  const firstName = typeof profile.firstName === "string" ? profile.firstName : row.person.firstName;
  const lastName = typeof profile.lastName === "string" ? profile.lastName : row.person.lastName;
  return {
    id: row.id, personId: row.personId, firstName, lastName,
    name: formatPersonName({ firstName, lastName }) || "Attendee",
    confirmationCode: row.registration.confirmationCode,
    attendeeType: row.attendeeTypeDefinition?.label.trim() || stationAttendeeTypeLabel(row.attendeeType),
    registrationId: row.registrationId,
    contactName: contactNameOf(row.registration),
  };
}

const currentLive = (where: Prisma.AttendeeGroupMembershipWhereInput) => ({ ...where, endedAt: null, attendee: { is: liveAttendee } }) satisfies Prisma.AttendeeGroupMembershipWhereInput;

/**
 * Whether an open membership still belongs to the person on its attendee row. A substitution or a replaced person record
 * gives the row to someone else; the old membership then counts for nothing until staff assign again.
 */
export const samePerson = (row: { personId: string; attendee: { personId: string } | null }) => row.attendee?.personId === row.personId;

/** The current memberships: open, on a live attendee row that still belongs to the same person. */
export async function currentMemberships(client: Tx, where: Prisma.AttendeeGroupMembershipWhereInput) {
  const rows = await client.attendeeGroupMembership.findMany({
    where: currentLive(where),
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    select: { id: true, groupTypeId: true, groupId: true, attendeeId: true, personId: true, startedAt: true, startedByUserId: true, overrideReason: true, overriddenRuleKeys: true, attendee: { select: attendeeSelect } },
  });
  return rows.filter(samePerson);
}

function countByGroup(rows: Array<{ groupId: string }>) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.groupId, (counts.get(row.groupId) ?? 0) + 1);
  return counts;
}

type GroupRow = { id: string; groupTypeId: string; name: string; capacity: number; locationText: string; leaderName: string };
const groupView = (row: GroupRow, memberCount: number): GroupView => ({
  id: row.id, groupTypeId: row.groupTypeId, name: row.name, capacity: row.capacity,
  locationText: row.locationText, leaderName: row.leaderName, memberCount,
});

type TypeRow = Prisma.AttendeeGroupTypeGetPayload<object>;
const typeView = (type: TypeRow) => ({
  id: type.id, name: type.name, defaultCapacity: type.defaultCapacity, capacityHardLimit: type.capacityHardLimit,
  eligibleAttendeeTypeIds: type.eligibleAttendeeTypeIds, minimumAge: type.minimumAge, maximumAge: type.maximumAge,
  keepRegistrationsTogether: type.keepRegistrationsTogether, isPrivate: type.isPrivate, selfChoice: type.selfChoice,
});

/**
 * Each attendee's stable type id and age on the event's first day, for eligibility. The answers and snapshot are read
 * here and never leave the server.
 */
export async function attendeeFacts(client: Tx, eventId: string, where: Prisma.RegistrationAttendeeWhereInput = {}) {
  const event = await client.event.findUniqueOrThrow({ where: { id: eventId }, select: { startsAt: true, timezone: true } });
  const startDate = eventStartDate(event.startsAt, event.timezone);
  const rows = await client.registrationAttendee.findMany({
    where: { eventId, ...liveAttendee, ...where },
    select: { id: true, attendeeTypeDefinitionId: true, formResponses: true, profileSnapshot: true },
  });
  const record = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  return new Map<string, AttendeeFacts>(rows.map((row) => [row.id, {
    attendeeTypeDefinitionId: row.attendeeTypeDefinitionId,
    age: minorStatusAt(personAgeFromAnswers(record(row.formResponses), record(row.profileSnapshot)), startDate).age,
  }]));
}

/** The current rules, and the one id that stands for each person named by them or by `personIds` (merged records). */
export async function liveRules(client: Tx, eventId: string, personIds: readonly string[]) {
  const rows = await client.attendeeGroupRule.findMany({ where: { eventId, removedAt: null }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const canonical = await resolveCanonicalPersonIds([...personIds, ...rows.flatMap((row) => [row.personAId, row.personBId])], client);
  const idOf = (personId: string) => canonical.get(personId) ?? personId;
  const pairs = rows.map((row) => ({ id: row.id, kind: row.kind as RuleKind, a: idOf(row.personAId), b: idOf(row.personBId), groupTypeId: row.groupTypeId, personAId: row.personAId, personBId: row.personBId }));
  // Rules that have a copy under a newer record of the same person (a corrected name).
  const copied = new Set(rows.flatMap((row) => (row.copiedFromRuleId ? [row.copiedFromRuleId] : [])));
  return { pairs, idOf, copied };
}

export const rulesFor = <T extends PairRule & { groupTypeId: string | null }>(pairs: readonly T[], groupTypeId: string) =>
  pairs.filter((rule) => rule.groupTypeId === null || rule.groupTypeId === groupTypeId);

type CurrentRow = Awaited<ReturnType<typeof currentMemberships>>[number];

/** Everything currently broken in these group types. Nothing is removed automatically: staff see it and decide. */
function findViolations(input: {
  types: TypeRow[];
  groups: Array<{ id: string; groupTypeId: string; name: string; capacity: number }>;
  memberships: CurrentRow[];
  facts: Map<string, AttendeeFacts>;
  rules: Awaited<ReturnType<typeof liveRules>>;
}) {
  const groupName = new Map(input.groups.map((group) => [group.id, group.name]));
  const named = (ids: string[]) => ids.map((id) => groupName.get(id) ?? "a group").sort().join(" and ");
  const found: ViolationView[] = [];
  for (const type of input.types) {
    const rows = input.memberships.filter((row) => row.groupTypeId === type.id);
    // The reason shown is the newest one given by someone involved for overriding this kind of rule.
    const add = (key: string, groupIds: string[], text: string, involved: CurrentRow[] = [], overrideKey?: string) => {
      const overridden = overrideKey ? [...involved].reverse().find((row) => row.overrideReason && row.overriddenRuleKeys.includes(overrideKey)) : undefined;
      found.push({ key: `${type.id}:${key}`, groupTypeId: type.id, groupIds, text, overrideReason: overridden?.overrideReason ?? null });
    };
    const members = rows.map((row) => ({ row, person: input.rules.idOf(row.personId), groupId: row.groupId }));
    for (const { rule, groupIds } of brokenRules(rulesFor(input.rules.pairs, type.id), members)) {
      // Members are in the order they were added.
      const involved = members.filter((member) => (member.person === rule.a || member.person === rule.b) && groupIds.includes(member.groupId));
      const who = [rule.a, rule.b].map((person) => attendeeView(involved.find((member) => member.person === person)!.row.attendee!).name).join(" and ");
      add(`rule:${rule.id}`, groupIds, rule.kind === "KEEP_APART"
        ? `${who} must be kept apart but are both in ${named(groupIds)}.`
        : `${who} should be kept together but are in ${named(groupIds)}.`, involved.map((member) => member.row), rule.id);
    }
    if (type.keepRegistrationsTogether) {
      const byRegistration = new Map<string, CurrentRow[]>();
      for (const row of rows) byRegistration.set(row.attendee!.registrationId, [...(byRegistration.get(row.attendee!.registrationId) ?? []), row]);
      for (const [registrationId, together] of byRegistration) {
        const groupIds = [...new Set(together.map((row) => row.groupId))];
        if (groupIds.length > 1) add(`registration:${registrationId}`, groupIds, `Registration ${together[0]!.attendee!.registration.confirmationCode} is split between ${named(groupIds)}.`, together, `registration:${registrationId}`);
      }
    }
    if (hasEligibility(type)) {
      for (const row of rows) {
        const facts = input.facts.get(row.attendeeId as string);
        const problem = facts && eligibilityProblem(type, facts);
        if (problem) add(`eligibility:${row.id}`, [row.groupId], `${attendeeView(row.attendee!).name} is in ${named([row.groupId])}. ${problem}`);
      }
    }
    if (type.capacityHardLimit) {
      for (const group of input.groups.filter((candidate) => candidate.groupTypeId === type.id)) {
        const count = rows.filter((row) => row.groupId === group.id).length;
        if (count > group.capacity) add(`capacity:${group.id}`, [group.id], `${group.name} has ${count} people and a limit of ${group.capacity}.`);
      }
    }
  }
  return found;
}

/** "Would like to be with" preferences not met in these types. Soft: shown apart from what is broken. */
function findUnmetPreferences(input: {
  types: TypeRow[];
  groups: Array<{ id: string; name: string }>;
  memberships: CurrentRow[];
  attendees: Array<{ personId: string; name: string }>;
  rules: Awaited<ReturnType<typeof liveRules>>;
}): ViolationView[] {
  const groupName = new Map(input.groups.map((group) => [group.id, group.name]));
  const nameOf = new Map(input.attendees.map((attendee) => [input.rules.idOf(attendee.personId), attendee.name]));
  const registered = new Set(nameOf.keys());
  return input.types.flatMap((type) => {
    const members = input.memberships.filter((row) => row.groupTypeId === type.id).map((row) => ({ person: input.rules.idOf(row.personId), groupId: row.groupId }));
    const named = (ids: string[]) => ids.map((id) => groupName.get(id) ?? "a group");
    return unmetPreferences(rulesFor(input.rules.pairs, type.id), members, registered).map(({ rule, first, second }) => ({
      key: `${type.id}:preference:${rule.id}`, groupTypeId: type.id, groupIds: [...first, ...second], overrideReason: null,
      text: unmetPreferenceText(nameOf.get(rule.a)!, nameOf.get(rule.b)!, named(first), named(second)),
    }));
  });
}

/** A keep-apart rule whose person isn't registered now protects nobody: they may be registered again under another record. */
function unmatchedKeepApart(types: TypeRow[], rules: Awaited<ReturnType<typeof liveRules>>, attendees: Array<{ personId: string }>, nameOf: Map<string, string>): ViolationView[] {
  const registered = new Set(attendees.map((attendee) => rules.idOf(attendee.personId)));
  return types.flatMap((type) => rulesFor(rules.pairs, type.id)
    // A copied rule's original protects nobody by design when the old record is only on a cancelled registration.
    .filter((rule) => rule.kind === "KEEP_APART" && !rules.copied.has(rule.id) && (!registered.has(rule.a) || !registered.has(rule.b)))
    .map((rule) => ({
      key: `${type.id}:unmatched:${rule.id}`, groupTypeId: type.id, groupIds: [], overrideReason: null,
      text: `The keep-apart rule for ${nameOf.get(rule.a)} and ${nameOf.get(rule.b)} is not protecting anyone now. If they are registered again under a new record, add the rule again.`,
    })));
}

/** Each club with anyone registered, once, with the registrations of all its teams. */
function clubsWithPeople(rows: Array<{ organizationId: string; registrationId: string; organization: { name: string } }>, attendees: AttendeeView[]) {
  const live = new Set(attendees.map((attendee) => attendee.registrationId));
  const clubs = new Map<string, { id: string; name: string; registrationIds: string[] }>();
  for (const row of rows) {
    if (!live.has(row.registrationId)) continue;
    const club = clubs.get(row.organizationId) ?? { id: row.organizationId, name: row.organization.name, registrationIds: [] };
    club.registrationIds.push(row.registrationId);
    clubs.set(row.organizationId, club);
  }
  return [...clubs.values()];
}

export async function loadGroupsState(eventId: string): Promise<GroupsState> {
  const prisma = getPrisma();
  const [types, groups, memberships, attendees, attendeeTypes, clubRows] = await Promise.all([
    prisma.attendeeGroupType.findMany({ where: { eventId, removedAt: null }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] }),
    prisma.attendeeGroup.findMany({ where: { eventId, removedAt: null }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] }),
    currentMemberships(prisma, { eventId }),
    prisma.registrationAttendee.findMany({
      where: { eventId, ...liveAttendee },
      orderBy: [{ registration: { confirmationCode: "asc" } }, { position: "asc" }, { id: "asc" }],
      select: attendeeSelect,
    }),
    prisma.eventAttendeeType.findMany({ where: { eventId }, orderBy: [{ sortOrder: "asc" }, { label: "asc" }, { id: "asc" }], select: { id: true, label: true } }),
    prisma.clubEventRegistration.findMany({
      where: { eventId, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } },
      orderBy: [{ organization: { name: "asc" } }, { organizationId: "asc" }, { id: "asc" }],
      select: { organizationId: true, registrationId: true, organization: { select: { name: true } } },
    }),
  ]);
  const facts = types.some(hasEligibility) ? await attendeeFacts(prisma, eventId) : new Map<string, AttendeeFacts>();
  const rules = await liveRules(prisma, eventId, attendees.map((row) => row.personId));
  const counts = countByGroup(memberships);
  const views = attendees.map(attendeeView);

  const ineligible: GroupsState["ineligible"] = {};
  for (const type of types.filter(hasEligibility)) {
    ineligible[type.id] = Object.fromEntries(views.flatMap((attendee) => {
      const known = facts.get(attendee.id);
      const problem = known && eligibilityProblem(type, known);
      return problem ? [[attendee.id, problem]] : [];
    }));
  }

  // A rule's people are named from the attendee list, or from their person record when they are not registered now.
  const nameOf = new Map(views.map((attendee) => [rules.idOf(attendee.personId), attendee.name]));
  const missing = rules.pairs.flatMap((rule) => [[rule.a, rule.personAId], [rule.b, rule.personBId]]).filter(([id]) => !nameOf.has(id!));
  const people = await prisma.person.findMany({ where: { id: { in: missing.map(([, personId]) => personId!) } }, select: { id: true, firstName: true, lastName: true } });
  for (const [id, personId] of missing) {
    const person = people.find((row) => row.id === personId);
    nameOf.set(id!, person ? `${formatPersonName(person) || "Attendee"} (not registered now)` : "Attendee");
  }
  const ruleViews: RuleView[] = rules.pairs.map((rule) => ({ id: rule.id, kind: rule.kind, groupTypeId: rule.groupTypeId, firstName: nameOf.get(rule.a)!, secondName: nameOf.get(rule.b)! }));

  return {
    types: types.map(typeView),
    groups: groups.map((group) => groupView(group, counts.get(group.id) ?? 0)),
    attendees: views,
    memberships: memberships.map((row) => ({ id: row.id, groupTypeId: row.groupTypeId, groupId: row.groupId, attendeeId: row.attendeeId as string, personId: row.personId })),
    attendeeTypes,
    clubs: clubsWithPeople(clubRows, views),
    rules: ruleViews,
    violations: [...findViolations({ types, groups, memberships, facts, rules }), ...unmatchedKeepApart(types, rules, views, nameOf)],
    preferences: findUnmetPreferences({ types, groups, memberships, attendees: views, rules }),
    ineligible,
  };
}

/** `extras` reads what other modules hold about these attendees; the caller decides what the viewer may see. */
export async function loadRoster(eventId: string, groupId: string, extras?: (attendeeIds: string[]) => Promise<RosterExtras>): Promise<RosterView> {
  const prisma = getPrisma();
  const group = await prisma.attendeeGroup.findFirst({ where: { id: groupId, eventId, removedAt: null }, include: { groupType: true } });
  if (!group) throw new AttendeeGroupError("NOT_FOUND", "That group no longer exists.");
  const [inType, history, siblings] = await Promise.all([
    currentMemberships(prisma, { eventId, groupTypeId: group.groupTypeId }),
    prisma.attendeeGroupMembership.findMany({
      where: { eventId, groupId },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      include: { attendee: { select: attendeeSelect } },
    }),
    prisma.attendeeGroup.findMany({ where: { eventId, groupTypeId: group.groupTypeId, removedAt: null, id: { not: groupId } }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] }),
  ]);
  const facts = hasEligibility(group.groupType) ? await attendeeFacts(prisma, eventId) : new Map<string, AttendeeFacts>();
  const [waits, attendees] = await Promise.all([
    prisma.attendeeGroupWaitlistEntry.findMany({
      where: { eventId, groupId },
      orderBy: [{ addedAt: "asc" }, { id: "asc" }],
      include: { attendee: { select: attendeeSelect } },
    }),
    prisma.registrationAttendee.findMany({
      where: { eventId, ...liveAttendee },
      orderBy: [{ registration: { confirmationCode: "asc" } }, { position: "asc" }, { id: "asc" }],
      select: attendeeSelect,
    }),
  ]);
  const rules = await liveRules(prisma, eventId, [...inType.map((row) => row.personId), ...attendees.map((row) => row.personId)]);
  const views = attendees.map(attendeeView);
  const preferences = findUnmetPreferences({ types: [group.groupType], groups: [group, ...siblings], memberships: inType, attendees: views, rules })
    .filter((preference) => preference.groupIds.includes(groupId));
  // Only people who still count and are still the person the entry was made for are in line.
  const liveIds = new Set(views.map((view) => view.id));
  const openWaits = waits.filter((row) => !row.endedAt);
  const inLine = openWaits.filter((row) => row.attendee && liveIds.has(row.attendee.id) && samePerson(row));
  const violations = findViolations({ types: [group.groupType], groups: [group, ...siblings], memberships: inType, facts, rules })
    .filter((violation) => violation.groupIds.includes(groupId));
  const current = inType.filter((row) => row.groupId === groupId);
  const currentIds = new Set(current.map((row) => row.id));
  const countOf = countByGroup(inType);
  const userIds = [...new Set([
    ...history.flatMap((row) => [row.startedByUserId, row.endedByUserId]),
    ...waits.flatMap((row) => [row.addedByUserId, row.endedByUserId]),
  ].filter((id): id is string => Boolean(id)))];
  // History names the person the row was made for, not whoever holds that attendee row now.
  const otherPersonIds = [...history, ...waits].filter((row) => !samePerson(row)).map((row) => row.personId);
  const [users, people] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true } }),
    prisma.person.findMany({ where: { id: { in: otherPersonIds } }, select: { id: true, firstName: true, lastName: true } }),
  ]);
  const userName = new Map(users.map((user) => [user.id, user.displayName]));
  const personName = new Map(people.map((person) => [person.id, formatPersonName(person) || "Attendee"]));
  const nameFor = (row: { personId: string; attendee: (typeof waits)[number]["attendee"] }) => (
    row.attendee && samePerson(row) ? attendeeView(row.attendee).name : personName.get(row.personId) ?? "Attendee");
  const groupNames = new Map([group, ...siblings].map((row) => [row.id, row.name]));
  const waitingIds = new Set(openWaits.map((row) => row.personId));
  const memberIds = new Set(current.map((row) => row.personId));
  const eligible = (attendeeId: string) => {
    const known = facts.get(attendeeId);
    return !known || !eligibilityProblem(group.groupType, known);
  };
  const candidates = current.length < group.capacity ? [] : views.filter((view) => !waitingIds.has(view.personId) && !memberIds.has(view.personId) && eligible(view.id));
  return {
    group: groupView(group, countOf.get(group.id) ?? 0),
    type: typeView(group.groupType),
    violations,
    preferences,
    waitlist: inLine.map((row) => ({
      id: row.id,
      attendee: attendeeView(row.attendee!),
      addedAt: row.addedAt.toISOString(),
      addedBy: userName.get(row.addedByUserId) ?? "Staff",
      currentGroupName: groupNames.get(inType.find((member) => member.personId === row.personId)?.groupId ?? "") ?? null,
    })),
    waitlistHistory: [...waits].reverse().map((row) => ({
      id: row.id,
      name: nameFor(row),
      addedAt: row.addedAt.toISOString(),
      addedBy: userName.get(row.addedByUserId) ?? "Staff",
      endedAt: row.endedAt?.toISOString() ?? null,
      endedBy: row.endedByUserId ? userName.get(row.endedByUserId) ?? "Staff" : null,
      joined: row.joined,
    })),
    waitCandidates: candidates,
    extras: extras ? await extras([...current, ...inLine].map((row) => row.attendeeId as string)) : NO_EXTRAS,
    otherGroups: siblings.map((row) => groupView(row, countOf.get(row.id) ?? 0)),
    members: current
      .map((row) => ({ membershipId: row.id, attendee: attendeeView(row.attendee!), since: row.startedAt.toISOString() })),
    history: history.map((row) => ({
      id: row.id,
      name: row.attendee && samePerson(row) ? attendeeView(row.attendee).name : personName.get(row.personId) ?? "Attendee",
      counted: currentIds.has(row.id),
      startedAt: row.startedAt.toISOString(),
      startedBy: row.startedByUserId ? userName.get(row.startedByUserId) ?? "Staff" : REGISTRANT,
      endedAt: row.endedAt?.toISOString() ?? null,
      endedBy: row.endedByUserId ? userName.get(row.endedByUserId) ?? "Staff" : row.endedByRegistrantChoice ? REGISTRANT : null,
      overrode: row.overriddenKinds as RuleKind[],
      overrideReason: row.overrideReason,
    })),
  };
}

export async function loadTypeRoster(eventId: string, groupTypeId: string): Promise<TypeRoster> {
  const roster = typeRoster(await loadGroupsState(eventId), groupTypeId);
  if (!roster) throw new AttendeeGroupError("NOT_FOUND", "That group type no longer exists.");
  return roster;
}

/** Who to print labels for: one group, or every group of a type, as each attendee id and its group name. */
export async function loadLabelScope(eventId: string, scope: { groupId: string } | { groupTypeId: string }) {
  const prisma = getPrisma();
  const type = await prisma.attendeeGroupType.findFirst({
    where: { eventId, removedAt: null, ...("groupId" in scope ? { groups: { some: { id: scope.groupId, removedAt: null } } } : { id: scope.groupTypeId }) },
    select: { id: true, name: true, groups: { where: { removedAt: null }, select: { id: true, name: true } } },
  });
  if (!type) throw new AttendeeGroupError("NOT_FOUND", "groupId" in scope ? "That group no longer exists." : "That group type no longer exists.");
  const names = new Map(type.groups.map((group) => [group.id, group.name]));
  const rows = await currentMemberships(prisma, { eventId, groupTypeId: type.id, ...("groupId" in scope ? { groupId: scope.groupId } : {}) });
  return {
    name: "groupId" in scope ? names.get(scope.groupId)! : type.name,
    groupByAttendee: new Map(rows.flatMap((row) => (names.has(row.groupId) ? [[row.attendeeId as string, names.get(row.groupId)!] as const] : []))),
  };
}

/** The registrations of a group's current members, once each, in roster order: who "Email this group" reaches right now. */
export async function loadGroupRegistrationIds(eventId: string, groupId: string) {
  const prisma = getPrisma();
  const group = await prisma.attendeeGroup.findFirst({ where: { id: groupId, eventId, removedAt: null }, select: { id: true } });
  if (!group) throw new AttendeeGroupError("NOT_FOUND", "That group no longer exists.");
  const members = (await currentMemberships(prisma, { eventId, groupId })).map((row) => attendeeView(row.attendee!)).sort(compareByName);
  return [...new Set(members.map((member) => member.registrationId))];
}

/**
 * The groups people are in now, by attendee id, for screens outside the groups pages: the check-in desk and the private
 * registration page. Never anyone else's membership when a registration is named. Private group types are left out unless
 * the caller says the viewer may already see them. Empty while the module is off.
 */
export async function loadCurrentGroups(eventId: string, options: { includePrivate?: boolean; registrationId?: string } = {}) {
  const found = new Map<string, { attendeeName: string; groups: CurrentGroup[] }>();
  if (!(await isModuleEnabled(eventId, ATTENDEE_GROUPS_MODULE_KEY))) return found;
  const prisma = getPrisma();
  const groups = await prisma.attendeeGroup.findMany({
    where: { eventId, removedAt: null, groupType: { removedAt: null, ...(options.includePrivate ? {} : { isPrivate: false }) } },
    orderBy: [{ groupType: { nameKey: "asc" } }, { nameKey: "asc" }, { id: "asc" }],
    select: { id: true, name: true, locationText: true, leaderName: true, groupType: { select: { name: true } } },
  });
  if (groups.length === 0) return found;
  const rows = await currentMemberships(prisma, {
    eventId,
    groupId: { in: groups.map((group) => group.id) },
    ...(options.registrationId ? { AND: [{ attendee: { is: { registrationId: options.registrationId } } }] } : {}),
  });
  const byGroup = new Map<string, typeof rows>();
  for (const row of rows) {
    const list = byGroup.get(row.groupId);
    if (list) list.push(row);
    else byGroup.set(row.groupId, [row]);
  }
  for (const group of groups) {
    for (const row of byGroup.get(group.id) ?? []) {
      const attendeeId = row.attendeeId as string;
      const entry = found.get(attendeeId) ?? { attendeeName: attendeeView(row.attendee!).name, groups: [] };
      entry.groups.push({ groupId: group.id, typeName: group.groupType.name, groupName: group.name, locationText: group.locationText, leaderName: group.leaderName });
      found.set(attendeeId, entry);
    }
  }
  return found;
}

export async function lockType(tx: Tx, eventId: string, groupTypeId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AttendeeGroupType" WHERE "id" = ${groupTypeId} AND "eventId" = ${eventId} AND "removedAt" IS NULL FOR UPDATE`;
  if (rows.length === 0) throw new AttendeeGroupError("NOT_FOUND", "That group type no longer exists.");
}

/** The live group, read again after its type is locked. */
export async function lockGroup(tx: Tx, eventId: string, groupId: string) {
  const found = await tx.attendeeGroup.findFirst({ where: { id: groupId, eventId }, select: { groupTypeId: true } });
  if (!found) throw new AttendeeGroupError("NOT_FOUND", "That group no longer exists.");
  await lockType(tx, eventId, found.groupTypeId);
  const group = await tx.attendeeGroup.findFirst({ where: { id: groupId, eventId, removedAt: null } });
  if (!group) throw new AttendeeGroupError("NOT_FOUND", "That group no longer exists.");
  return group;
}

function nameTaken(error: unknown, what: string): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new AttendeeGroupError("NAME_TAKEN", `There is already a ${what} with that name.`);
  }
  throw error;
}

export const audit = (tx: Tx, eventId: string, actorUserId: string | null, action: string, entityType: string, entityId: string, summary: string, metadata: Record<string, string | number> = {}) =>
  writeAuditLog({ eventId, actorUserId: actorUserId ?? undefined, action, entityType, entityId, summary, metadata }, tx);

const FORBIDDEN_PUBLISH = "Only an event administrator can mark a group type as not private.";
const FORBIDDEN_SELF_CHOICE = "Only an event administrator can let people choose their own group.";

/** Attendee type ids must be this event's own. Stored once each. */
async function typeData(tx: Tx, eventId: string, input: GroupTypeInput) {
  const eligibleAttendeeTypeIds = [...new Set(input.eligibleAttendeeTypeIds)];
  if (eligibleAttendeeTypeIds.length > 0) {
    const known = await tx.eventAttendeeType.count({ where: { eventId, id: { in: eligibleAttendeeTypeIds } } });
    if (known !== eligibleAttendeeTypeIds.length) throw new AttendeeGroupError("INVALID_TYPES", "One of those attendee types is not part of this event. Reload the page.");
  }
  return { ...input, eligibleAttendeeTypeIds, nameKey: nameKey(input.name) };
}

/** `canConfigure` (CONFIGURE_EVENT) is needed to take a group type out of private. */
export async function createGroupType(eventId: string, input: GroupTypeInput, actorUserId: string, canConfigure = false) {
  if (!input.isPrivate && !canConfigure) throw new AttendeeGroupError("FORBIDDEN", FORBIDDEN_PUBLISH);
  if (input.selfChoice && !canConfigure) throw new AttendeeGroupError("FORBIDDEN", FORBIDDEN_SELF_CHOICE);
  try {
    return await getPrisma().$transaction(async (tx) => {
      const row = await tx.attendeeGroupType.create({ data: { eventId, ...await typeData(tx, eventId, input) } });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_TYPE_CREATED", "AttendeeGroupType", row.id, "Added an attendee group type.", { isPrivate: String(input.isPrivate), selfChoice: String(input.selfChoice) });
      return { id: row.id };
    });
  } catch (error) {
    return nameTaken(error, "group type");
  }
}

export async function updateGroupType(eventId: string, groupTypeId: string, input: GroupTypeInput, actorUserId: string, canConfigure = false) {
  try {
    await getPrisma().$transaction(async (tx) => {
      await lockType(tx, eventId, groupTypeId);
      const before = await tx.attendeeGroupType.findUniqueOrThrow({ where: { id: groupTypeId }, select: { isPrivate: true, selfChoice: true } });
      if (before.isPrivate && !input.isPrivate && !canConfigure) throw new AttendeeGroupError("FORBIDDEN", FORBIDDEN_PUBLISH);
      if (!before.selfChoice && input.selfChoice && !canConfigure) throw new AttendeeGroupError("FORBIDDEN", FORBIDDEN_SELF_CHOICE);
      await tx.attendeeGroupType.update({ where: { id: groupTypeId }, data: await typeData(tx, eventId, input) });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_TYPE_UPDATED", "AttendeeGroupType", groupTypeId, "Changed an attendee group type.", { isPrivate: String(input.isPrivate), selfChoice: String(input.selfChoice) });
    });
  } catch (error) {
    nameTaken(error, "group type");
  }
}

/** Removes the type and its groups from view. Current memberships end, with who did it; history rows stay. */
export async function removeGroupType(eventId: string, groupTypeId: string, actorUserId: string, canRemoveKeepApart = false) {
  await getPrisma().$transaction(async (tx) => {
    await lockType(tx, eventId, groupTypeId);
    // Deleting the type would drop its keep-apart rules, so it needs what removing one needs.
    if (!canRemoveKeepApart && (await tx.attendeeGroupRule.count({ where: { eventId, groupTypeId, kind: "KEEP_APART", removedAt: null } })) > 0) {
      throw new AttendeeGroupError("FORBIDDEN", "This group type has keep-apart rules. Only an event administrator can delete it.");
    }
    const now = new Date();
    await tx.attendeeGroupRule.updateMany({ where: { eventId, groupTypeId, removedAt: null }, data: { removedAt: now, removedByUserId: actorUserId } });
    const ended = await tx.attendeeGroupMembership.updateMany({ where: { eventId, groupTypeId, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
    await tx.attendeeGroupWaitlistEntry.updateMany({ where: { eventId, groupTypeId, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
    await tx.attendeeGroup.updateMany({ where: { eventId, groupTypeId, removedAt: null }, data: { removedAt: now } });
    await tx.attendeeGroupType.update({ where: { id: groupTypeId }, data: { removedAt: now } });
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_TYPE_REMOVED", "AttendeeGroupType", groupTypeId, "Deleted an attendee group type.", { membershipsEnded: ended.count });
  });
}

export async function createGroup(eventId: string, groupTypeId: string, input: GroupInput, actorUserId: string) {
  try {
    return await getPrisma().$transaction(async (tx) => {
      await lockType(tx, eventId, groupTypeId);
      const row = await tx.attendeeGroup.create({ data: { eventId, groupTypeId, ...input, nameKey: nameKey(input.name) } });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_CREATED", "AttendeeGroup", row.id, "Added an attendee group.", { capacity: row.capacity });
      return { id: row.id };
    });
  } catch (error) {
    return nameTaken(error, "group of this type");
  }
}

export async function updateGroup(eventId: string, groupId: string, input: GroupInput, actorUserId: string) {
  try {
    await getPrisma().$transaction(async (tx) => {
      const group = await lockGroup(tx, eventId, groupId);
      const { capacityHardLimit } = await tx.attendeeGroupType.findUniqueOrThrow({ where: { id: group.groupTypeId }, select: { capacityHardLimit: true } });
      const members = (await currentMemberships(tx, { eventId, groupId })).length;
      if (capacityHardLimit && input.capacity < members) {
        throw new AttendeeGroupError("CAPACITY_TOO_LOW", `This group has ${members} members. Move or remove some first, or choose a capacity of ${members} or more.`);
      }
      await tx.attendeeGroup.update({ where: { id: groupId }, data: { ...input, nameKey: nameKey(input.name) } });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_UPDATED", "AttendeeGroup", groupId, "Changed an attendee group.", { capacity: input.capacity });
    });
  } catch (error) {
    nameTaken(error, "group of this type");
  }
}

export async function removeGroup(eventId: string, groupId: string, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockGroup(tx, eventId, groupId);
    const now = new Date();
    const ended = await tx.attendeeGroupMembership.updateMany({ where: { eventId, groupId, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
    await tx.attendeeGroupWaitlistEntry.updateMany({ where: { eventId, groupId, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
    await tx.attendeeGroup.update({ where: { id: groupId }, data: { removedAt: now } });
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_REMOVED", "AttendeeGroup", groupId, "Deleted an attendee group.", { membershipsEnded: ended.count });
  });
}

export type AssignOptions = {
  /** Why staff are going against a keep-together or keep-apart rule. */
  overrideReason?: string;
  /** The conflict keys that reason was given for. */
  overrideRuleKeys?: readonly string[];
  /** Whether this person may override keep-apart (CONFIGURE_EVENT). */
  canOverrideKeepApart?: boolean;
};

/** Ends the open rows being replaced, adds the new membership and records it. The caller has checked everything. */
export async function writeMembership(tx: Tx, input: {
  eventId: string; groupTypeId: string; groupId: string; attendeeId: string; personId: string;
  /** Null when the registrant chose it themselves. */
  actorUserId: string | null;
  open: ReadonlyArray<{ id: string; groupId: string; personId: string }>;
  override: { reason: string; kinds: RuleKind[]; ruleKeys: string[]; about: string[] } | null;
}) {
  const { eventId, groupTypeId, groupId, attendeeId, personId, actorUserId, open, override } = input;
  const now = new Date();
  if (open.length > 0) await tx.attendeeGroupMembership.updateMany({ where: { id: { in: open.map((row) => row.id) } }, data: { endedAt: now, endedByUserId: actorUserId, endedByRegistrantChoice: actorUserId === null } });
  const row = await tx.attendeeGroupMembership.create({
    data: {
      eventId, groupTypeId, groupId, personId, attendeeId, startedAt: now, startedByUserId: actorUserId,
      ...(override ? { overrideReason: override.reason, overriddenKinds: override.kinds, overriddenRuleKeys: override.ruleKeys, overrideAboutPersonIds: override.about } : {}),
    },
  });
  // Being put in the group takes them off its waiting list.
  const waited = await tx.attendeeGroupWaitlistEntry.updateMany({ where: { groupId, endedAt: null, personId }, data: { endedAt: now, endedByUserId: actorUserId, joined: true } });
  // Someone this attendee row belonged to before (a substitution) gives up the place without having joined.
  await tx.attendeeGroupWaitlistEntry.updateMany({ where: { groupId, endedAt: null, attendeeId, personId: { not: personId } }, data: { endedAt: now, endedByUserId: actorUserId } });
  if (waited.count > 0) await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_WAITLIST_JOINED", "AttendeeGroup", groupId, "An attendee left the waiting list by joining the group.", { attendeeId });
  const from = open.find((previous) => previous.personId === personId);
  await audit(tx, eventId, actorUserId, from ? "ATTENDEE_GROUP_MEMBER_MOVED" : "ATTENDEE_GROUP_MEMBER_ADDED", "AttendeeGroupMembership", row.id,
    from ? "Moved an attendee to another group." : "Added an attendee to a group.",
    { groupId, attendeeId, ...(from ? { fromGroupId: from.groupId } : {}), ...(override ? { overrode: override.kinds.join(","), overriddenRules: override.ruleKeys.join(",") } : {}) });
}

/**
 * Puts an attendee in a group, moving them out of their current group of the same type. Refused when they are not
 * eligible or a hard capacity is reached. Splitting a keep-together pair (or registration) needs a reason; joining a
 * keep-apart pair needs a reason and `canOverrideKeepApart`.
 */
export async function assignAttendee(eventId: string, groupId: string, attendeeId: string, actorUserId: string, options: AssignOptions = {}) {
  return getPrisma().$transaction(async (tx) => {
    const group = await lockGroup(tx, eventId, groupId);
    const attendee = await tx.registrationAttendee.findFirst({ where: { id: attendeeId, eventId, ...liveAttendee }, select: { personId: true, registrationId: true } });
    if (!attendee) throw new AttendeeGroupError("NOT_ELIGIBLE", "Only attendees on a submitted or confirmed registration for this event can be put in a group.");
    // Every open row of this type for this person or this attendee row, including ones that no longer count.
    const open = await tx.attendeeGroupMembership.findMany({
      where: { eventId, groupTypeId: group.groupTypeId, endedAt: null, OR: [{ personId: attendee.personId }, { attendeeId }] },
    });
    // A place the registrant chose becomes a staff place when staff add them to the same group, so it stays.
    if (open.length === 1 && open[0]!.groupId === groupId && open[0]!.attendeeId === attendeeId && open[0]!.personId === attendee.personId && open[0]!.startedByUserId !== null) return { changed: false };
    const type = await tx.attendeeGroupType.findUniqueOrThrow({ where: { id: group.groupTypeId } });
    if (hasEligibility(type)) {
      const facts = (await attendeeFacts(tx, eventId, { id: attendeeId })).get(attendeeId)!;
      const problem = eligibilityProblem(type, hasAgeLimit(type) ? facts : { ...facts, age: null });
      if (problem) throw new AttendeeGroupError("NOT_ELIGIBLE", problem);
    }
    const closing = new Set(open.map((row) => row.id));
    const staying = (await currentMemberships(tx, { eventId, groupTypeId: group.groupTypeId })).filter((row) => !closing.has(row.id));
    const others = staying.filter((row) => row.groupId === groupId).length;
    if (type.capacityHardLimit && others >= group.capacity) throw new AttendeeGroupError("GROUP_FULL", `That group is full (${others} of ${group.capacity}).`);

    // Keep-apart also counts places still held on registrations that are not live now (cancelled, or a seat counted on
    // another team): bringing one back must not put a kept-apart pair together unnoticed.
    const held = (await tx.attendeeGroupMembership.findMany({
      where: { eventId, groupTypeId: group.groupTypeId, endedAt: null, attendeeId: { not: null }, id: { notIn: [...closing, ...staying.map((row) => row.id)] } },
      select: { groupId: true, personId: true, attendee: { select: attendeeSelect } },
    })).filter(samePerson);
    const rules = await liveRules(tx, eventId, [attendee.personId, ...[...staying, ...held].map((row) => row.personId)]);
    const person = rules.idOf(attendee.personId);
    const placed = staying.map((row) => ({ person: rules.idOf(row.personId), groupId: row.groupId, row, live: true }));
    const inactive = held.map((row) => ({ person: rules.idOf(row.personId), groupId: row.groupId, row, live: false }));
    const typeRules = rulesFor(rules.pairs, group.groupTypeId);
    const conflicts = [
      ...conflictsFor(typeRules, placed, person, groupId),
      ...conflictsFor(typeRules.filter((rule) => rule.kind === "KEEP_APART"), inactive, person, groupId),
    ];
    const split = type.keepRegistrationsTogether
      ? staying.filter((row) => row.attendee!.registrationId === attendee.registrationId && row.groupId !== groupId)
      : [];
    const kinds = [...new Set<RuleKind>([...conflicts.map((conflict) => conflict.kind), ...(split.length > 0 ? ["KEEP_TOGETHER" as const] : [])])];
    const ruleKeys = [...new Set([...conflicts.map((conflict) => conflict.ruleId), ...(split.length > 0 ? [`registration:${attendee.registrationId}`] : [])])];
    if (kinds.length > 0) {
      const names = new Map((await tx.attendeeGroup.findMany({ where: { eventId, groupTypeId: group.groupTypeId }, select: { id: true, name: true } })).map((row) => [row.id, row.name]));
      const sentences = [
        ...conflicts.map((conflict) => {
          const there = [...placed, ...inactive].find((member) => member.person === conflict.partner && member.groupId === conflict.partnerGroupId)!;
          const partner = attendeeView(there.row.attendee!).name;
          return conflict.kind === "KEEP_APART"
            ? `They must be kept apart from ${partner}, who ${there.live ? "is in" : "is not counted now (for example a cancelled registration) but still has a place in"} ${names.get(conflict.partnerGroupId)}.`
            : `They should be kept with ${partner}, who is in ${names.get(conflict.partnerGroupId)}.`;
        }),
        ...(split.length > 0 ? [`Others on their registration are in ${[...new Set(split.map((row) => names.get(row.groupId)))].sort().join(" and ")}.`] : []),
      ].join(" ");
      if (kinds.includes("KEEP_APART") && !options.canOverrideKeepApart) {
        throw new AttendeeGroupError("KEEP_APART", `${sentences} Only an event administrator can override a keep-apart rule.`);
      }
      // A reason covers only what the person was shown; anything new since then is asked about again.
      if (!options.overrideReason || ruleKeys.some((key) => !options.overrideRuleKeys?.includes(key))) throw new AttendeeGroupError("RULE_CONFLICT", sentences, { ruleKeys });
    }

    // Who the reason may be about: the other half of each broken rule and, for a split registration, everyone on it.
    const onRegistration = split.length > 0 ? await tx.registrationAttendee.findMany({ where: { eventId, registrationId: attendee.registrationId }, select: { personId: true } }) : [];
    const about = [...new Set([
      attendee.personId,
      ...[...placed, ...inactive].filter((member) => conflicts.some((conflict) => conflict.partner === member.person)).map((member) => member.row.personId),
      ...onRegistration.map((row) => row.personId),
    ])];

    await writeMembership(tx, {
      eventId, groupTypeId: group.groupTypeId, groupId, attendeeId, personId: attendee.personId, open, actorUserId,
      // A reason is kept only when it overrode something.
      override: kinds.length > 0 ? { reason: options.overrideReason!, kinds, ruleKeys, about } : null,
    });
    return { changed: true };
  });
}

/**
 * Puts someone at the end of a full group's waiting list. Eligibility is checked now and every assignment rule again
 * when staff move them in; keep-apart and keep-together are not judged here, since nothing changes yet.
 */
export async function addToWaitlist(eventId: string, groupId: string, attendeeId: string, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    const group = await lockGroup(tx, eventId, groupId);
    const attendee = await tx.registrationAttendee.findFirst({ where: { id: attendeeId, eventId, ...liveAttendee }, select: { personId: true } });
    if (!attendee) throw new AttendeeGroupError("NOT_ELIGIBLE", "Only attendees on a submitted or confirmed registration for this event can wait for a group.");
    const members = await currentMemberships(tx, { eventId, groupId });
    if (members.some((row) => row.personId === attendee.personId)) throw new AttendeeGroupError("ALREADY_THERE", "They are already in this group.");
    if (members.length < group.capacity) throw new AttendeeGroupError("HAS_ROOM", "This group has room. Add them to the group instead.");
    const type = await tx.attendeeGroupType.findUniqueOrThrow({ where: { id: group.groupTypeId } });
    if (hasEligibility(type)) {
      const facts = (await attendeeFacts(tx, eventId, { id: attendeeId })).get(attendeeId)!;
      const problem = eligibilityProblem(type, hasAgeLimit(type) ? facts : { ...facts, age: null });
      if (problem) throw new AttendeeGroupError("NOT_ELIGIBLE", problem);
    }
    const open = await tx.attendeeGroupWaitlistEntry.findMany({
      where: { groupId, endedAt: null, OR: [{ personId: attendee.personId }, { attendeeId }] },
      select: { id: true, personId: true, attendeeId: true, attendee: { select: { personId: true } } },
    });
    if (open.some((row) => row.attendeeId === attendeeId && samePerson(row))) throw new AttendeeGroupError("ALREADY_THERE", "They are already on this waiting list.");
    // An older entry that counts for nothing now (the row changed hands) gives way.
    if (open.length > 0) await tx.attendeeGroupWaitlistEntry.updateMany({ where: { id: { in: open.map((row) => row.id) } }, data: { endedAt: new Date(), endedByUserId: actorUserId } });
    const row = await tx.attendeeGroupWaitlistEntry.create({ data: { eventId, groupTypeId: group.groupTypeId, groupId, personId: attendee.personId, attendeeId, addedByUserId: actorUserId } });
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_WAITLIST_ADDED", "AttendeeGroupWaitlistEntry", row.id, "Added an attendee to a group waiting list.", { groupId, attendeeId });
  });
}

export async function removeFromWaitlist(eventId: string, groupId: string, entryId: string, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockGroup(tx, eventId, groupId);
    const ended = await tx.attendeeGroupWaitlistEntry.updateMany({ where: { id: entryId, eventId, groupId, endedAt: null }, data: { endedAt: new Date(), endedByUserId: actorUserId } });
    if (ended.count === 0) throw new AttendeeGroupError("CHANGED", "That person is no longer on this waiting list. Reload the page.");
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_WAITLIST_REMOVED", "AttendeeGroupWaitlistEntry", entryId, "Removed an attendee from a group waiting list.", { groupId });
  });
}

/** Locks every group type a rule applies to, in one order, so it can't be added or removed during an assignment. */
async function lockRuleScope(tx: Tx, eventId: string, groupTypeId: string | null) {
  if (groupTypeId) return lockType(tx, eventId, groupTypeId);
  await tx.$queryRaw`SELECT "id" FROM "AttendeeGroupType" WHERE "eventId" = ${eventId} AND "removedAt" IS NULL ORDER BY "id" FOR UPDATE`;
}

/** The names of the group types where the memberships as they stand already break this rule. */
async function typesBreaking(tx: Tx, eventId: string, rule: { id: string; kind: RuleKind; groupTypeId: string | null; personAId: string; personBId: string }) {
  const memberships = await currentMemberships(tx, { eventId, ...(rule.groupTypeId ? { groupTypeId: rule.groupTypeId } : {}) });
  const ids = await resolveCanonicalPersonIds([rule.personAId, rule.personBId, ...memberships.map((row) => row.personId)], tx);
  const idOf = (personId: string) => ids.get(personId) ?? personId;
  const pair = [{ id: rule.id, kind: rule.kind, a: idOf(rule.personAId), b: idOf(rule.personBId) }];
  const broken = [...new Set(memberships.map((row) => row.groupTypeId))].filter((groupTypeId) => (
    brokenRules(pair, memberships.filter((row) => row.groupTypeId === groupTypeId).map((row) => ({ person: idOf(row.personId), groupId: row.groupId }))).length > 0
  ));
  const types = await tx.attendeeGroupType.findMany({ where: { eventId, id: { in: broken } }, orderBy: { nameKey: "asc" }, select: { name: true } });
  return types.map((type) => type.name);
}

export async function createRule(eventId: string, input: RuleInput, actorUserId: string) {
  const exists = () => new AttendeeGroupError("RULE_EXISTS", "There is already a rule for these two people there. Remove it first to change it.");
  try {
    return await getPrisma().$transaction(async (tx) => {
      await lockRuleScope(tx, eventId, input.groupTypeId);
      const attendees = await tx.registrationAttendee.findMany({
        where: { eventId, ...liveAttendee, id: { in: [input.attendeeId, input.otherAttendeeId] } },
        select: { id: true, personId: true },
      });
      const first = attendees.find((row) => row.id === input.attendeeId);
      const second = attendees.find((row) => row.id === input.otherAttendeeId);
      if (!first || !second) throw new AttendeeGroupError("NOT_FOUND", "One of those people is not registered for this event now. Reload the page.");
      const rules = await liveRules(tx, eventId, [first.personId, second.personId]);
      const pair = [rules.idOf(first.personId), rules.idOf(second.personId)].sort();
      if (pair[0] === pair[1]) throw new AttendeeGroupError("SAME_PERSON", "Choose two different people.");
      const there = rules.pairs.filter((rule) => rule.groupTypeId === input.groupTypeId && [rule.a, rule.b].sort().join() === pair.join());
      // A hard rule replaces a preference on the same pair; anything else has to be removed first.
      if (there.some((rule) => rule.kind !== "WOULD_LIKE") || (there.length > 0 && input.kind === "WOULD_LIKE")) throw exists();
      if (there.length > 0) {
        await tx.attendeeGroupRule.updateMany({ where: { id: { in: there.map((rule) => rule.id) } }, data: { removedAt: new Date(), removedByUserId: actorUserId } });
        for (const rule of there) await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_RULE_REMOVED", "AttendeeGroupRule", rule.id, "A hard rule replaced a would-like-to-be-with preference.", { kind: rule.kind });
      }
      const [personAId, personBId] = [first.personId, second.personId].sort() as [string, string];
      const row = await tx.attendeeGroupRule.create({ data: { eventId, groupTypeId: input.groupTypeId, kind: input.kind, personAId, personBId, createdByUserId: actorUserId } });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_RULE_CREATED", "AttendeeGroupRule", row.id, input.kind === "WOULD_LIKE" ? "Added a would-like-to-be-with preference." : "Added a keep-together or keep-apart rule.", { kind: input.kind });
      return { id: row.id, brokenIn: await typesBreaking(tx, eventId, { id: row.id, kind: input.kind, groupTypeId: input.groupTypeId, personAId, personBId }) };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw exists();
    throw error;
  }
}

export async function removeRule(eventId: string, ruleId: string, actorUserId: string, canRemoveKeepApart = false) {
  await getPrisma().$transaction(async (tx) => {
    const found = await tx.attendeeGroupRule.findFirst({ where: { id: ruleId, eventId, removedAt: null } });
    if (!found) throw new AttendeeGroupError("NOT_FOUND", "That rule no longer exists.");
    if (found.kind === "KEEP_APART" && !canRemoveKeepApart) throw new AttendeeGroupError("FORBIDDEN", "Only an event administrator can remove a keep-apart rule.");
    await lockRuleScope(tx, eventId, found.groupTypeId);
    const removed = await tx.attendeeGroupRule.updateMany({ where: { id: ruleId, removedAt: null }, data: { removedAt: new Date(), removedByUserId: actorUserId } });
    if (removed.count === 0) throw new AttendeeGroupError("NOT_FOUND", "That rule no longer exists.");
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_RULE_REMOVED", "AttendeeGroupRule", ruleId, found.kind === "WOULD_LIKE" ? "Removed a would-like-to-be-with preference." : "Removed a keep-together or keep-apart rule.", { kind: found.kind });
  });
}

/** Ends a membership. The row is named with its group, so a stale page can't remove someone who has since moved. */
export async function removeMember(eventId: string, groupId: string, membershipId: string, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockGroup(tx, eventId, groupId);
    const ended = await tx.attendeeGroupMembership.updateMany({ where: { id: membershipId, eventId, groupId, endedAt: null }, data: { endedAt: new Date(), endedByUserId: actorUserId } });
    if (ended.count === 0) throw new AttendeeGroupError("CHANGED", "That person is no longer in this group. Reload the page.");
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_MEMBER_REMOVED", "AttendeeGroupMembership", membershipId, "Removed an attendee from a group.", { groupId });
  });
}

export async function recordRosterExport(eventId: string, groupId: string, rows: number, actorUserId: string) {
  await writeAuditLog({ eventId, actorUserId, action: "ATTENDEE_GROUP_ROSTER_EXPORTED", entityType: "AttendeeGroup", entityId: groupId, summary: "Downloaded an attendee group list.", metadata: { rows } });
}

export async function recordTypeRosterExport(eventId: string, groupTypeId: string, rows: number, actorUserId: string) {
  await writeAuditLog({ eventId, actorUserId, action: "ATTENDEE_GROUP_TYPE_ROSTER_EXPORTED", entityType: "AttendeeGroupType", entityId: groupTypeId, summary: "Downloaded the lists for an attendee group type.", metadata: { rows } });
}
