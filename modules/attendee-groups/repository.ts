import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  ATTENDEE_GROUPS_MODULE_KEY,
  nameKey,
  type AttendeeView,
  type GroupInput,
  type GroupTypeInput,
  type GroupsState,
  type GroupView,
  type RosterView,
} from "@/modules/attendee-groups/domain";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { formatPersonName } from "@/lib/person-name";

/**
 * Attendee groups (#89). Every change locks its group type row first, so two staff working in the same type take turns:
 * capacity is counted and "one group of a type per person" is checked while nobody else can add to it. The partial unique
 * index on current memberships backs the second rule. Audit entries hold ids and counts, never names.
 */

export class AttendeeGroupError extends Error {
  constructor(public readonly code: "MODULE_OFF" | "NOT_FOUND" | "NAME_TAKEN" | "GROUP_FULL" | "CAPACITY_TOO_LOW" | "NOT_ELIGIBLE" | "CHANGED", message: string) {
    super(message);
    this.name = "AttendeeGroupError";
  }
}

export async function requireAttendeeGroupsOn(eventId: string) {
  if (!(await isModuleEnabled(eventId, ATTENDEE_GROUPS_MODULE_KEY))) {
    throw new AttendeeGroupError("MODULE_OFF", "Attendee groups are off for this event.");
  }
}

type Tx = Prisma.TransactionClient;

/** Who counts: on a submitted or confirmed registration, and holding a seat of their own (#2080). */
const liveAttendee = { countsForEvent: true, registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } } } satisfies Prisma.RegistrationAttendeeWhereInput;
const attendeeSelect = {
  id: true, personId: true, attendeeType: true, profileSnapshot: true,
  person: { select: { firstName: true, lastName: true, anonymizedAt: true } },
  registration: { select: { confirmationCode: true } },
} satisfies Prisma.RegistrationAttendeeSelect;

function attendeeView(row: Prisma.RegistrationAttendeeGetPayload<{ select: typeof attendeeSelect }>): AttendeeView {
  // Once a person is anonymized the registration's own copy of their name is not shown.
  const profile = (!row.person.anonymizedAt && row.profileSnapshot && typeof row.profileSnapshot === "object" && !Array.isArray(row.profileSnapshot) ? row.profileSnapshot : {}) as Record<string, unknown>;
  const firstName = typeof profile.firstName === "string" ? profile.firstName : row.person.firstName;
  const lastName = typeof profile.lastName === "string" ? profile.lastName : row.person.lastName;
  return {
    id: row.id, personId: row.personId, firstName, lastName,
    name: formatPersonName({ firstName, lastName }) || "Attendee",
    confirmationCode: row.registration.confirmationCode,
    attendeeType: row.attendeeType,
  };
}

const currentLive = (where: Prisma.AttendeeGroupMembershipWhereInput) => ({ ...where, endedAt: null, attendee: { is: liveAttendee } }) satisfies Prisma.AttendeeGroupMembershipWhereInput;

/**
 * Whether an open membership still belongs to the person on its attendee row. A substitution or a replaced person record
 * gives the row to someone else; the old membership then counts for nothing until staff assign again.
 */
const samePerson = (row: { personId: string; attendee: { personId: string } | null }) => row.attendee?.personId === row.personId;

/** The current memberships: open, on a live attendee row that still belongs to the same person. */
async function currentMemberships(client: Tx, where: Prisma.AttendeeGroupMembershipWhereInput) {
  const rows = await client.attendeeGroupMembership.findMany({
    where: currentLive(where),
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
    select: { id: true, groupTypeId: true, groupId: true, attendeeId: true, personId: true, startedAt: true, attendee: { select: attendeeSelect } },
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

export async function loadGroupsState(eventId: string): Promise<GroupsState> {
  const prisma = getPrisma();
  const [types, groups, memberships, attendees] = await Promise.all([
    prisma.attendeeGroupType.findMany({ where: { eventId, removedAt: null }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] }),
    prisma.attendeeGroup.findMany({ where: { eventId, removedAt: null }, orderBy: [{ nameKey: "asc" }, { id: "asc" }] }),
    currentMemberships(prisma, { eventId }),
    prisma.registrationAttendee.findMany({
      where: { eventId, ...liveAttendee },
      orderBy: [{ registration: { confirmationCode: "asc" } }, { position: "asc" }, { id: "asc" }],
      select: attendeeSelect,
    }),
  ]);
  const counts = countByGroup(memberships);
  return {
    types: types.map((type) => ({ id: type.id, name: type.name, defaultCapacity: type.defaultCapacity })),
    groups: groups.map((group) => groupView(group, counts.get(group.id) ?? 0)),
    attendees: attendees.map(attendeeView),
    memberships: memberships.map((row) => ({ id: row.id, groupTypeId: row.groupTypeId, groupId: row.groupId, attendeeId: row.attendeeId as string, personId: row.personId })),
  };
}

export async function loadRoster(eventId: string, groupId: string): Promise<RosterView> {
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
  const current = inType.filter((row) => row.groupId === groupId);
  const currentIds = new Set(current.map((row) => row.id));
  const countOf = countByGroup(inType);
  const userIds = [...new Set(history.flatMap((row) => [row.startedByUserId, row.endedByUserId]).filter((id): id is string => Boolean(id)))];
  // History names the person the row was made for, not whoever holds that attendee row now.
  const otherPersonIds = history.filter((row) => !samePerson(row)).map((row) => row.personId);
  const [users, people] = await Promise.all([
    prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, displayName: true } }),
    prisma.person.findMany({ where: { id: { in: otherPersonIds } }, select: { id: true, firstName: true, lastName: true } }),
  ]);
  const userName = new Map(users.map((user) => [user.id, user.displayName]));
  const personName = new Map(people.map((person) => [person.id, formatPersonName(person) || "Attendee"]));
  return {
    group: groupView(group, countOf.get(group.id) ?? 0),
    type: { id: group.groupType.id, name: group.groupType.name, defaultCapacity: group.groupType.defaultCapacity },
    otherGroups: siblings.map((row) => groupView(row, countOf.get(row.id) ?? 0)),
    members: current
      .map((row) => ({ membershipId: row.id, attendee: attendeeView(row.attendee!), since: row.startedAt.toISOString() })),
    history: history.map((row) => ({
      id: row.id,
      name: row.attendee && samePerson(row) ? attendeeView(row.attendee).name : personName.get(row.personId) ?? "Attendee",
      counted: currentIds.has(row.id),
      startedAt: row.startedAt.toISOString(),
      startedBy: userName.get(row.startedByUserId) ?? "Staff",
      endedAt: row.endedAt?.toISOString() ?? null,
      endedBy: row.endedByUserId ? userName.get(row.endedByUserId) ?? "Staff" : null,
    })),
  };
}

async function lockType(tx: Tx, eventId: string, groupTypeId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "AttendeeGroupType" WHERE "id" = ${groupTypeId} AND "eventId" = ${eventId} AND "removedAt" IS NULL FOR UPDATE`;
  if (rows.length === 0) throw new AttendeeGroupError("NOT_FOUND", "That group type no longer exists.");
}

/** The live group, read again after its type is locked. */
async function lockGroup(tx: Tx, eventId: string, groupId: string) {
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

const audit = (tx: Tx, eventId: string, actorUserId: string, action: string, entityType: string, entityId: string, summary: string, metadata: Record<string, string | number> = {}) =>
  writeAuditLog({ eventId, actorUserId, action, entityType, entityId, summary, metadata }, tx);

export async function createGroupType(eventId: string, input: GroupTypeInput, actorUserId: string) {
  try {
    return await getPrisma().$transaction(async (tx) => {
      const row = await tx.attendeeGroupType.create({ data: { eventId, name: input.name, nameKey: nameKey(input.name), defaultCapacity: input.defaultCapacity } });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_TYPE_CREATED", "AttendeeGroupType", row.id, "Added an attendee group type.");
      return { id: row.id };
    });
  } catch (error) {
    return nameTaken(error, "group type");
  }
}

export async function updateGroupType(eventId: string, groupTypeId: string, input: GroupTypeInput, actorUserId: string) {
  try {
    await getPrisma().$transaction(async (tx) => {
      await lockType(tx, eventId, groupTypeId);
      await tx.attendeeGroupType.update({ where: { id: groupTypeId }, data: { name: input.name, nameKey: nameKey(input.name), defaultCapacity: input.defaultCapacity } });
      await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_TYPE_UPDATED", "AttendeeGroupType", groupTypeId, "Changed an attendee group type.");
    });
  } catch (error) {
    nameTaken(error, "group type");
  }
}

/** Removes the type and its groups from view. Current memberships end, with who did it; history rows stay. */
export async function removeGroupType(eventId: string, groupTypeId: string, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockType(tx, eventId, groupTypeId);
    const now = new Date();
    const ended = await tx.attendeeGroupMembership.updateMany({ where: { eventId, groupTypeId, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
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
      await lockGroup(tx, eventId, groupId);
      const members = (await currentMemberships(tx, { eventId, groupId })).length;
      if (input.capacity < members) {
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
    await tx.attendeeGroup.update({ where: { id: groupId }, data: { removedAt: now } });
    await audit(tx, eventId, actorUserId, "ATTENDEE_GROUP_REMOVED", "AttendeeGroup", groupId, "Deleted an attendee group.", { membershipsEnded: ended.count });
  });
}

/** Puts an attendee in a group, moving them out of their current group of the same type. */
export async function assignAttendee(eventId: string, groupId: string, attendeeId: string, actorUserId: string) {
  return getPrisma().$transaction(async (tx) => {
    const group = await lockGroup(tx, eventId, groupId);
    const attendee = await tx.registrationAttendee.findFirst({ where: { id: attendeeId, eventId, ...liveAttendee }, select: { personId: true } });
    if (!attendee) throw new AttendeeGroupError("NOT_ELIGIBLE", "Only attendees on a submitted or confirmed registration for this event can be put in a group.");
    // Every open row of this type for this person or this attendee row, including ones that no longer count.
    const open = await tx.attendeeGroupMembership.findMany({
      where: { eventId, groupTypeId: group.groupTypeId, endedAt: null, OR: [{ personId: attendee.personId }, { attendeeId }] },
    });
    if (open.length === 1 && open[0]!.groupId === groupId && open[0]!.attendeeId === attendeeId && open[0]!.personId === attendee.personId) return { changed: false };
    const closing = new Set(open.map((row) => row.id));
    const others = (await currentMemberships(tx, { eventId, groupId })).filter((row) => !closing.has(row.id)).length;
    if (others >= group.capacity) throw new AttendeeGroupError("GROUP_FULL", `That group is full (${others} of ${group.capacity}).`);
    const now = new Date();
    if (open.length > 0) await tx.attendeeGroupMembership.updateMany({ where: { id: { in: [...closing] } }, data: { endedAt: now, endedByUserId: actorUserId } });
    const row = await tx.attendeeGroupMembership.create({
      data: { eventId, groupTypeId: group.groupTypeId, groupId, personId: attendee.personId, attendeeId, startedAt: now, startedByUserId: actorUserId },
    });
    const from = open.find((previous) => previous.personId === attendee.personId);
    await audit(tx, eventId, actorUserId, from ? "ATTENDEE_GROUP_MEMBER_MOVED" : "ATTENDEE_GROUP_MEMBER_ADDED", "AttendeeGroupMembership", row.id,
      from ? "Moved an attendee to another group." : "Added an attendee to a group.",
      { groupId, attendeeId, ...(from ? { fromGroupId: from.groupId } : {}) });
    return { changed: true };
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
