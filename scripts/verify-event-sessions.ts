import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import {
  EventSessionError, createOccurrence, createSession, loadSchedule, setOccurrenceCancelled, setSessionCancelled, updateOccurrence, updateSession,
} from "@/modules/event-sessions/repository";

/** Real-database check of the session schedule (#207): synthetic rows only, removed at the end. */
const prisma = new PrismaClient();
const run = `verify-sessions-${Date.now()}`;

async function refused(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (error: unknown) => error instanceof EventSessionError && error.code === code);
}

async function makeEvent(suffix: string) {
  const event = await prisma.event.create({
    data: { slug: `${run}-${suffix}`, name: "Synthetic session event", startsAt: new Date("2027-06-04T12:00:00Z"), endsAt: new Date("2027-06-06T12:00:00Z"), timezone: "America/Chicago" },
  });
  const type = await prisma.eventAttendeeType.create({ data: { eventId: event.id, code: "ADULT", label: "Adult" } });
  return { event, type };
}

async function main() {
  const actor = await prisma.user.create({ data: { email: `${run}@example.org`, displayName: "Synthetic Staff" } });
  const first = await makeEvent("a");
  const other = await makeEvent("b");
  const eventId = first.event.id;
  try {
    const session = { title: "Synthetic workshop", instructions: "Bring a pencil.", isVisible: false, attendeeTypeIds: [first.type.id] };
    await refused(createSession(eventId, { ...session, attendeeTypeIds: [other.type.id] }, actor.id), "UNKNOWN_TYPE");
    const { id: sessionId } = await createSession(eventId, session, actor.id);
    const time = { startsAt: "2027-03-14T09:00", endsAt: "2027-03-14T10:00", locationText: "Room A", leaderName: "Synthetic Leader", capacity: 20 };
    await refused(createOccurrence(eventId, sessionId, { ...time, startsAt: "2027-03-14T02:30", endsAt: "2027-03-14T03:30" }, actor.id), "INVALID_TIME");
    await refused(createOccurrence(eventId, sessionId, { ...time, endsAt: time.startsAt }, actor.id), "INVALID_TIME");
    await refused(createOccurrence(other.event.id, sessionId, time, actor.id), "NOT_FOUND");
    const sessionVersion = async () => (await loadSchedule(eventId)).sessions[0]!.updatedAt;
    const opened = await sessionVersion();
    await refused(updateSession(other.event.id, sessionId, { ...session, updatedAt: opened }, actor.id), "NOT_FOUND");
    await refused(setSessionCancelled(other.event.id, sessionId, true, actor.id), "NOT_FOUND");
    await updateSession(eventId, sessionId, { ...session, updatedAt: opened }, actor.id);
    await refused(updateSession(eventId, sessionId, { ...session, title: "Stale title", updatedAt: opened }, actor.id), "STALE");
    assert.equal((await loadSchedule(eventId)).sessions[0]!.title, session.title);
    const { id: occurrenceId } = await createOccurrence(eventId, sessionId, time, actor.id);
    await assert.rejects(prisma.eventSessionOccurrence.update({ where: { id: occurrenceId }, data: { capacity: 0 } }));
    await assert.rejects(prisma.eventSessionOccurrence.update({ where: { id: occurrenceId }, data: { endsAtLocal: "2027-03-14T08:00" } }));

    const timeVersion = async () => (await loadSchedule(eventId)).occurrences[0]!.updatedAt;
    const timeOpened = await timeVersion();
    const { id: otherSessionId } = await createSession(eventId, { ...session, title: "Synthetic second" }, actor.id);
    const edit = { ...time, startsAt: "2027-03-14T09:30", locationText: "Room B", capacity: null, updatedAt: timeOpened };
    await refused(updateOccurrence(other.event.id, sessionId, occurrenceId, edit, actor.id), "NOT_FOUND");
    await refused(updateOccurrence(eventId, otherSessionId, occurrenceId, edit, actor.id), "NOT_FOUND");
    await refused(setOccurrenceCancelled(other.event.id, sessionId, occurrenceId, true, actor.id), "NOT_FOUND");
    await refused(setOccurrenceCancelled(eventId, otherSessionId, occurrenceId, true, actor.id), "NOT_FOUND");
    await updateOccurrence(eventId, sessionId, occurrenceId, edit, actor.id);
    await refused(updateOccurrence(eventId, sessionId, occurrenceId, { ...edit, capacity: 5 }, actor.id), "STALE");
    await setOccurrenceCancelled(eventId, sessionId, occurrenceId, true, actor.id);
    await refused(updateOccurrence(eventId, sessionId, occurrenceId, { ...time, updatedAt: await timeVersion() }, actor.id), "CANCELLED");
    await setOccurrenceCancelled(eventId, sessionId, occurrenceId, false, actor.id);
    await setSessionCancelled(eventId, sessionId, true, actor.id);
    await refused(createOccurrence(eventId, sessionId, time, actor.id), "CANCELLED");

    const state = await loadSchedule(eventId);
    assert.equal(state.sessions.length, 2);
    assert.deepEqual(state.sessions.find((row) => row.id === sessionId)!.attendeeTypeIds, [first.type.id]);
    assert.equal(state.sessions.find((row) => row.id === sessionId)!.cancelled, true);
    assert.equal(state.occurrences.length, 1);
    assert.equal(state.occurrences[0]!.capacity, null);
    assert.equal((await loadSchedule(other.event.id)).sessions.length, 0);

    const audit = await prisma.auditLog.findMany({ where: { eventId } });
    const changed = audit.find((row) => row.action === "EVENT_SESSION_TIME_CHANGED");
    assert.equal((changed?.metadata as Record<string, unknown>).fromStartsAt, "2027-03-14T09:00");
    const details = changed!.metadata as Record<string, unknown>;
    assert.deepEqual([details.locationChanged, details.leaderChanged], [true, false]);
    assert.deepEqual((audit.find((row) => row.action === "EVENT_SESSION_UPDATED")!.metadata as Record<string, unknown>).attendeeTypeIds, [first.type.id]);
    assert.ok(!JSON.stringify(audit.map((row) => [row.summary, row.metadata])).match(/Synthetic (workshop|Leader|second)|Room [AB]|pencil/));

    await prisma.event.delete({ where: { id: other.event.id } });
    await prisma.auditLog.deleteMany({ where: { eventId } });
    await prisma.event.delete({ where: { id: eventId } });
    assert.equal(await prisma.eventSessionOccurrence.count({ where: { eventId } }), 0);
    assert.equal(await prisma.eventSessionAttendeeType.count({ where: { sessionId } }), 0);
    console.log("Session schedule verified.");
  } finally {
    await prisma.auditLog.deleteMany({ where: { eventId: { in: [eventId, other.event.id] } } });
    await prisma.event.deleteMany({ where: { id: { in: [eventId, other.event.id] } } });
    await prisma.user.delete({ where: { id: actor.id } }).catch(() => {});
  }
}

main().finally(() => prisma.$disconnect());
