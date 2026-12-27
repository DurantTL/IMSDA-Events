import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { holdRegistration, reconcileSessionFees, retrying } from "@/modules/event-sessions/fees";
import {
  EVENT_SESSIONS_MODULE_KEY,
  occurrenceTimeProblem,
  type OccurrenceInput,
  type OccurrenceUpdate,
  type ScheduleState,
  type SessionInput,
  type SessionUpdate,
} from "@/modules/event-sessions/domain";

/**
 * Session schedule (#207). Nothing is deleted: a session or a time is cancelled and can be restored. Every change locks
 * its session row first. Audit entries hold ids, times and counts, never titles or names; a changed time keeps the old
 * one there. Cancelling or restoring takes session fees off or puts them back (#2428).
 */

export class EventSessionError extends Error {
  constructor(public readonly code: "MODULE_OFF" | "NOT_FOUND" | "CANCELLED" | "STALE" | "INVALID_TIME" | "UNKNOWN_TYPE" | "FEE_NOT_ALLOWED" | "FEE_CHANGED"
    | "SIGNUP_CLOSED" | "ARCHIVED" | "REGISTRATION_INACTIVE" | "STARTED" | "ALREADY" | "NOT_ELIGIBLE" | "FULL" | "OVERLAP", message: string) {
    super(message);
    this.name = "EventSessionError";
  }
}

export async function requireEventSessionsOn(eventId: string) {
  if (!(await isModuleEnabled(eventId, EVENT_SESSIONS_MODULE_KEY))) {
    throw new EventSessionError("MODULE_OFF", "The session schedule is off for this event.");
  }
}

type Tx = Prisma.TransactionClient;

export async function loadSchedule(eventId: string): Promise<ScheduleState> {
  const prisma = getPrisma();
  const [event, attendeeTypes, sessions, occurrences, setting, signups] = await Promise.all([
    prisma.event.findUniqueOrThrow({ where: { id: eventId }, select: { timezone: true } }),
    prisma.eventAttendeeType.findMany({ where: { eventId }, orderBy: [{ sortOrder: "asc" }, { label: "asc" }, { id: "asc" }], select: { id: true, label: true, isActive: true } }),
    prisma.eventSession.findMany({ where: { eventId }, orderBy: [{ title: "asc" }, { id: "asc" }], include: { attendeeTypes: { select: { attendeeTypeId: true } } } }),
    prisma.eventSessionOccurrence.findMany({ where: { eventId }, orderBy: [{ startsAtLocal: "asc" }, { id: "asc" }] }),
    prisma.eventSessionSignupSetting.findUnique({ where: { eventId }, select: { isOpen: true } }),
    prisma.eventSessionSignup.groupBy({ by: ["occurrenceId"], where: { eventId }, _count: { _all: true } }),
  ]);
  return {
    timeZone: event.timezone,
    signupOpen: setting?.isOpen ?? false,
    signupCounts: Object.fromEntries(signups.map((row) => [row.occurrenceId, row._count._all])),
    attendeeTypes,
    sessions: sessions.map((row) => ({
      id: row.id, title: row.title, instructions: row.instructions, isVisible: row.isVisible, cancelled: row.cancelledAt !== null,
      attendeeTypeIds: row.attendeeTypes.map((type) => type.attendeeTypeId),
      feeCents: row.feeCents,
      updatedAt: row.updatedAt.toISOString(),
    })),
    occurrences: occurrences.map((row) => ({
      id: row.id, sessionId: row.sessionId, startsAt: row.startsAtLocal, endsAt: row.endsAtLocal,
      locationText: row.locationText, leaderName: row.leaderName, capacity: row.capacity, cancelled: row.cancelledAt !== null, updatedAt: row.updatedAt.toISOString(),
    })),
  };
}

export async function lockSession(tx: Tx, eventId: string, sessionId: string) {
  await tx.$queryRaw`SELECT "id" FROM "EventSession" WHERE "id" = ${sessionId} AND "eventId" = ${eventId} FOR UPDATE`;
  const session = await tx.eventSession.findFirst({ where: { id: sessionId, eventId } });
  if (!session) throw new EventSessionError("NOT_FOUND", "That session no longer exists.");
  return session;
}

function refuseCancelled(row: { cancelledAt: Date | null }, what: "session" | "time") {
  if (row.cancelledAt) throw new EventSessionError("CANCELLED", `That ${what} is cancelled. Restore it first.`);
}

/** Read after the lock, so two saves from the same version can't both pass. */
function refuseStale(row: { updatedAt: Date }, expected: string) {
  if (row.updatedAt.getTime() !== new Date(expected).getTime()) throw new EventSessionError("STALE", "This changed since you opened it. Reload and try again.");
}

/** The ids, once each, all of them attendee types of this event. */
async function eventTypeIds(tx: Tx, eventId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  const found = unique.length ? await tx.eventAttendeeType.count({ where: { eventId, id: { in: unique } } }) : 0;
  if (found !== unique.length) throw new EventSessionError("UNKNOWN_TYPE", "Choose attendee types that belong to this event.");
  return unique;
}

async function checkTimes(tx: Tx, eventId: string, input: OccurrenceInput) {
  const event = await tx.event.findUniqueOrThrow({ where: { id: eventId }, select: { timezone: true } });
  const problem = occurrenceTimeProblem(input.startsAt, input.endsAt, event.timezone);
  if (problem) throw new EventSessionError("INVALID_TIME", problem.message);
}

/** Setting a fee is setting a price, so it takes the permission that changes event prices as well. */
function refuseFeeChange(from: number, to: number, mayChangePrices: boolean) {
  if (from !== to && !mayChangePrices) throw new EventSessionError("FEE_NOT_ALLOWED", "Your event role can't change prices, so it can't set a session fee. Ask your event administrator.");
}

const occurrenceData = (input: OccurrenceInput) => ({
  startsAtLocal: input.startsAt, endsAtLocal: input.endsAt, locationText: input.locationText, leaderName: input.leaderName, capacity: input.capacity,
});

const audit = (tx: Tx, eventId: string, actorUserId: string, action: string, entityType: string, entityId: string, summary: string, metadata: Record<string, string | number | boolean | null | string[]> = {}) =>
  writeAuditLog({ eventId, actorUserId, action, entityType, entityId, summary, metadata }, tx);

export async function createSession(eventId: string, input: SessionInput, actorUserId: string, mayChangePrices = false) {
  const feeCents = input.feeCents ?? 0;
  refuseFeeChange(0, feeCents, mayChangePrices);
  return getPrisma().$transaction(async (tx) => {
    const typeIds = await eventTypeIds(tx, eventId, input.attendeeTypeIds);
    const row = await tx.eventSession.create({
      data: { eventId, title: input.title, instructions: input.instructions, isVisible: input.isVisible, feeCents, attendeeTypes: { create: typeIds.map((attendeeTypeId) => ({ attendeeTypeId })) } },
    });
    await audit(tx, eventId, actorUserId, "EVENT_SESSION_CREATED", "EventSession", row.id, "Added a session.", { isVisible: row.isVisible, feeCents, attendeeTypeIds: [...typeIds].sort() });
    return { id: row.id };
  });
}

export async function updateSession(eventId: string, sessionId: string, input: SessionUpdate, actorUserId: string, mayChangePrices = false) {
  await getPrisma().$transaction(async (tx) => {
    const session = await lockSession(tx, eventId, sessionId);
    refuseStale(session, input.updatedAt);
    refuseCancelled(session, "session");
    const feeCents = input.feeCents ?? session.feeCents;
    refuseFeeChange(session.feeCents, feeCents, mayChangePrices);
    const typeIds = await eventTypeIds(tx, eventId, input.attendeeTypeIds);
    const before = await tx.eventSessionAttendeeType.findMany({ where: { sessionId }, select: { attendeeTypeId: true } });
    await tx.eventSessionAttendeeType.deleteMany({ where: { sessionId } });
    await tx.eventSession.update({
      where: { id: sessionId },
      data: { title: input.title, instructions: input.instructions, isVisible: input.isVisible, feeCents, attendeeTypes: { create: typeIds.map((attendeeTypeId) => ({ attendeeTypeId })) } },
    });
    await audit(tx, eventId, actorUserId, "EVENT_SESSION_UPDATED", "EventSession", sessionId, "Changed a session.", {
      isVisible: input.isVisible, fromFeeCents: session.feeCents, feeCents, fromAttendeeTypeIds: before.map((row) => row.attendeeTypeId).sort(), attendeeTypeIds: [...typeIds].sort(),
    });
  });
}

type FeeSignups = Prisma.EventSessionSignupWhereInput;

/** The registrations with a charged sign-up among these, in one order so two changes can't lock them crosswise. */
async function chargedRegistrations(tx: Tx, eventId: string, where: FeeSignups) {
  const rows = await tx.eventSessionSignup.findMany({ where: { ...where, eventId, feeCents: { gt: 0 } }, select: { registrationId: true }, distinct: ["registrationId"], orderBy: { registrationId: "asc" } });
  return rows.map((row) => row.registrationId);
}

/**
 * Cancelling or restoring a session or a time changes what its sign-ups cost. Their registrations are locked before the
 * session, the order a sign-up takes, and brought up to date in the same transaction.
 */
async function changingFees(eventId: string, where: FeeSignups, actorUserId: string, change: (tx: Tx) => Promise<boolean>) {
  await retrying(async (tx) => {
    const held = new Set<string>();
    // Read until nothing new turns up: a sign-up may land, or a club transfer move one, before its registration is held.
    const holdAll = async () => {
      for (;;) {
        const found = (await chargedRegistrations(tx, eventId, where)).filter((id) => !held.has(id));
        if (found.length === 0) return;
        for (const id of found) {
          await holdRegistration(tx, eventId, id);
          held.add(id);
        }
      }
    };
    await holdAll();
    if (!(await change(tx))) return;
    await holdAll();
    for (const registrationId of held) await reconcileSessionFees(tx, { eventId, registrationId, actorUserId });
  }, { timeout: 60_000, maxWait: 10_000 });
}

/** Cancels or restores a session. Its times keep their own cancelled state. */
export async function setSessionCancelled(eventId: string, sessionId: string, cancelled: boolean, actorUserId: string) {
  await changingFees(eventId, { occurrence: { sessionId } }, actorUserId, async (tx) => {
    const session = await lockSession(tx, eventId, sessionId);
    if ((session.cancelledAt !== null) === cancelled) return false;
    await tx.eventSession.update({ where: { id: sessionId }, data: { cancelledAt: cancelled ? new Date() : null } });
    await audit(tx, eventId, actorUserId, cancelled ? "EVENT_SESSION_CANCELLED" : "EVENT_SESSION_RESTORED", "EventSession", sessionId, cancelled ? "Cancelled a session." : "Restored a session.");
    return true;
  });
}

export async function createOccurrence(eventId: string, sessionId: string, input: OccurrenceInput, actorUserId: string) {
  return getPrisma().$transaction(async (tx) => {
    refuseCancelled(await lockSession(tx, eventId, sessionId), "session");
    await checkTimes(tx, eventId, input);
    const row = await tx.eventSessionOccurrence.create({ data: { eventId, sessionId, ...occurrenceData(input) } });
    await audit(tx, eventId, actorUserId, "EVENT_SESSION_TIME_ADDED", "EventSessionOccurrence", row.id, "Added a session time.", { sessionId, startsAt: input.startsAt, endsAt: input.endsAt, capacity: input.capacity });
    return { id: row.id };
  });
}

async function lockOccurrence(tx: Tx, eventId: string, sessionId: string, occurrenceId: string) {
  const session = await lockSession(tx, eventId, sessionId);
  const occurrence = await tx.eventSessionOccurrence.findFirst({ where: { id: occurrenceId, sessionId, eventId } });
  if (!occurrence) throw new EventSessionError("NOT_FOUND", "That session time no longer exists.");
  return { session, occurrence };
}

export async function updateOccurrence(eventId: string, sessionId: string, occurrenceId: string, input: OccurrenceUpdate, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    const { session, occurrence } = await lockOccurrence(tx, eventId, sessionId, occurrenceId);
    refuseStale(occurrence, input.updatedAt);
    refuseCancelled(session, "session");
    refuseCancelled(occurrence, "time");
    await checkTimes(tx, eventId, input);
    await tx.eventSessionOccurrence.update({ where: { id: occurrenceId }, data: occurrenceData(input) });
    await audit(tx, eventId, actorUserId, "EVENT_SESSION_TIME_CHANGED", "EventSessionOccurrence", occurrenceId, "Changed a session time.", {
      sessionId,
      fromStartsAt: occurrence.startsAtLocal, fromEndsAt: occurrence.endsAtLocal, fromCapacity: occurrence.capacity,
      startsAt: input.startsAt, endsAt: input.endsAt, capacity: input.capacity,
      locationChanged: input.locationText !== occurrence.locationText, leaderChanged: input.leaderName !== occurrence.leaderName,
    });
  });
}

export async function setOccurrenceCancelled(eventId: string, sessionId: string, occurrenceId: string, cancelled: boolean, actorUserId: string) {
  await changingFees(eventId, { occurrenceId }, actorUserId, async (tx) => {
    const { occurrence } = await lockOccurrence(tx, eventId, sessionId, occurrenceId);
    if ((occurrence.cancelledAt !== null) === cancelled) return false;
    await tx.eventSessionOccurrence.update({ where: { id: occurrenceId }, data: { cancelledAt: cancelled ? new Date() : null } });
    await audit(tx, eventId, actorUserId, cancelled ? "EVENT_SESSION_TIME_CANCELLED" : "EVENT_SESSION_TIME_RESTORED", "EventSessionOccurrence", occurrenceId, cancelled ? "Cancelled a session time." : "Restored a session time.", { sessionId });
    return true;
  });
}

export async function recordScheduleExport(eventId: string, rows: number, actorUserId: string) {
  await writeAuditLog({ eventId, actorUserId, action: "EVENT_SESSION_SCHEDULE_EXPORTED", entityType: "Event", entityId: eventId, summary: "Downloaded the session schedule.", metadata: { rows } });
}
