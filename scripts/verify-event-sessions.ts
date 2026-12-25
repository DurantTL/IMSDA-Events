import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import {
  EventSessionError, createOccurrence, createSession, loadSchedule, setOccurrenceCancelled, setSessionCancelled, updateOccurrence, updateSession,
} from "@/modules/event-sessions/repository";
import {
  getRegistrantSessionView, loadRoster, registrantRemoveSignup, registrantSignUp, setSignupOpen, staffRemoveSignup, staffSignUp,
} from "@/modules/event-sessions/signups";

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

/** Sign-up (#207): every rule, the races, and what cancellation, substitution and transfer leave behind. */
async function verifySignups(actorId: string) {
  const { event, type } = await makeEvent("signups");
  const eventId = event.id;
  const people: string[] = [];
  const registration = async (label: string, attendees: number, status: "SUBMITTED" | "WAITLISTED" = "SUBMITTED") => {
    const holder = await prisma.person.create({ data: { firstName: `Holder${label}`, lastName: "Synthetic" } });
    people.push(holder.id);
    const row = await prisma.registration.create({ data: { eventId, accountHolderPersonId: holder.id, confirmationCode: `${run}-${label}`, status, totalAmount: 0 } });
    const ids: string[] = [];
    for (let index = 0; index < attendees; index += 1) {
      const person = await prisma.person.create({ data: { firstName: `Person${label}${index}`, lastName: "Synthetic" } });
      people.push(person.id);
      ids.push((await prisma.registrationAttendee.create({ data: { eventId, registrationId: row.id, personId: person.id, attendeeType: "Adult", attendeeTypeDefinitionId: type.id, position: index, profileSnapshot: {} } })).id);
    }
    return { access: { registrationId: row.id, eventId }, ids };
  };
  try {
    await prisma.event.update({ where: { id: eventId }, data: { isPublished: true } });
    await prisma.eventModule.create({ data: { eventId, moduleKey: "event-sessions" } });
    const one = await registration("one", 2);
    const two = await registration("two", 2);
    const waiting = await registration("waiting", 1, "WAITLISTED");
    const base = { instructions: "", isVisible: true, attendeeTypeIds: [] as string[] };
    const { id: sessionId } = await createSession(eventId, { ...base, title: "Synthetic open" }, actorId);
    const { id: hiddenId } = await createSession(eventId, { ...base, title: "Synthetic hidden", isVisible: false }, actorId);
    const youth = await prisma.eventAttendeeType.create({ data: { eventId, code: "YOUTH", label: "Youth" } });
    const { id: youthId } = await createSession(eventId, { ...base, title: "Synthetic youth", attendeeTypeIds: [youth.id] }, actorId);
    const at = (hour: number, capacity: number | null = null) => ({ startsAt: `2027-06-05T${String(hour).padStart(2, "0")}:00`, endsAt: `2027-06-05T${String(hour + 1).padStart(2, "0")}:00`, locationText: "", leaderName: "", capacity });
    const single = (await createOccurrence(eventId, sessionId, at(9, 1), actorId)).id;
    const sameHour = (await createOccurrence(eventId, sessionId, at(9), actorId)).id;
    const next = (await createOccurrence(eventId, sessionId, at(10), actorId)).id;
    const later = (await createOccurrence(eventId, sessionId, at(11), actorId)).id;
    const hidden = (await createOccurrence(eventId, hiddenId, at(13), actorId)).id;
    const youthTime = (await createOccurrence(eventId, youthId, at(14), actorId)).id;
    const count = (where: { occurrenceId?: string; attendeeId?: string; registrationId?: string }) => prisma.eventSessionSignup.count({ where: { eventId, ...where } });
    const [a, b] = one.ids as [string, string];
    const [c, d] = two.ids as [string, string];

    // The module alone opens nothing.
    assert.equal(await getRegistrantSessionView(one.access), null);
    await refused(registrantSignUp(one.access, { attendeeId: a, occurrenceId: next }), "SIGNUP_CLOSED");
    await setSignupOpen(eventId, true, actorId);
    const view = (await getRegistrantSessionView(one.access))!;
    assert.ok(!view.times.some((time) => time.id === hidden));
    assert.equal(view.people[0]!.unavailable[youthTime], "not open to their attendee type");
    assert.equal(await getRegistrantSessionView(waiting.access), null);
    await refused(registrantSignUp(waiting.access, { attendeeId: waiting.ids[0]!, occurrenceId: next }), "SIGNUP_CLOSED");
    await refused(staffSignUp(eventId, next, waiting.ids[0]!, actorId), "REGISTRATION_INACTIVE");
    await refused(registrantSignUp(one.access, { attendeeId: c, occurrenceId: next }), "NOT_FOUND");
    await refused(registrantSignUp(one.access, { attendeeId: a, occurrenceId: hidden }), "NOT_FOUND");
    await refused(registrantSignUp(one.access, { attendeeId: a, occurrenceId: youthTime }), "NOT_ELIGIBLE");
    await refused(registrantSignUp(one.access, { attendeeId: a, occurrenceId: next }, new Date("2027-07-01T00:00:00Z")), "STARTED");

    // One seat, two people at once: exactly one gets it.
    const race = await Promise.allSettled([registrantSignUp(one.access, { attendeeId: a, occurrenceId: single }), registrantSignUp(two.access, { attendeeId: c, occurrenceId: single })]);
    assert.equal(race.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(await count({ occurrenceId: single }), 1);
    // Two overlapping or touching times for one person at once.
    const clash = await Promise.allSettled([registrantSignUp(one.access, { attendeeId: b, occurrenceId: sameHour }), staffSignUp(eventId, sameHour, b, actorId)]);
    assert.equal(clash.filter((result) => result.status === "fulfilled").length, 1);
    await refused(registrantSignUp(one.access, { attendeeId: b, occurrenceId: single }), "OVERLAP");
    await registrantSignUp(one.access, { attendeeId: b, occurrenceId: next });
    await refused(registrantSignUp(one.access, { attendeeId: b, occurrenceId: next }), "ALREADY");
    await setOccurrenceCancelled(eventId, sessionId, later, true, actorId);
    await refused(registrantSignUp(one.access, { attendeeId: b, occurrenceId: later }), "CANCELLED");
    await refused(staffSignUp(eventId, later, b, actorId), "CANCELLED");
    await registrantRemoveSignup(one.access, { attendeeId: b, occurrenceId: next });
    assert.equal(await count({ occurrenceId: next }), 0);
    // Another registration's sign-up can't be removed through this link.
    await staffSignUp(eventId, next, d, actorId);
    await registrantRemoveSignup(one.access, { attendeeId: d, occurrenceId: next });
    assert.equal(await count({ occurrenceId: next }), 1);

    const roster = await loadRoster(eventId, sameHour);
    assert.equal(roster.entries.length, 1);
    assert.ok(!roster.eligible.some((row) => row.attendeeId === b));
    await staffRemoveSignup(eventId, sameHour, roster.entries[0]!.signupId, actorId);
    assert.equal(await count({ occurrenceId: sameHour }), 0);

    // Substitution: another person in the row loses the sign-ups.
    const substitute = await prisma.person.create({ data: { firstName: "Substitute", lastName: "Synthetic" } });
    people.push(substitute.id);
    await prisma.registrationAttendee.update({ where: { id: d }, data: { personId: substitute.id } });
    assert.equal(await count({ attendeeId: d }), 0);
    // Transfer: the same person moved to another registration keeps them there.
    await staffSignUp(eventId, next, d, actorId);
    await prisma.registrationAttendee.update({ where: { id: d }, data: { registrationId: one.access.registrationId, position: 5 } });
    assert.equal(await count({ attendeeId: d, registrationId: one.access.registrationId }), 1);
    // Cancelling or waitlisting the registration gives up every place.
    assert.ok(await count({ registrationId: one.access.registrationId }) > 0);
    await prisma.registration.update({ where: { id: one.access.registrationId }, data: { status: "CANCELLED" } });
    assert.equal(await count({ registrationId: one.access.registrationId }), 0);
    await refused(staffSignUp(eventId, next, b, actorId), "REGISTRATION_INACTIVE");
    // Removing the person removes their sign-ups.
    await staffSignUp(eventId, next, c, actorId);
    await prisma.registrationAttendee.delete({ where: { id: c } });
    assert.equal(await count({ attendeeId: c }), 0);
    // An archived event is view-only.
    await prisma.event.update({ where: { id: eventId }, data: { archivedAt: new Date() } });
    const remaining = await registration("three", 1);
    await refused(registrantSignUp(remaining.access, { attendeeId: remaining.ids[0]!, occurrenceId: next }), "ARCHIVED");
    await refused(staffSignUp(eventId, next, remaining.ids[0]!, actorId), "ARCHIVED");

    const audit = await prisma.auditLog.findMany({ where: { eventId, action: { startsWith: "EVENT_SESSION_SIGNUP" } } });
    assert.ok(audit.length > 0);
    assert.ok(!JSON.stringify(audit.map((row) => [row.summary, row.metadata])).match(/Synthetic|Person/));
  } finally {
    await prisma.auditLog.deleteMany({ where: { eventId } });
    await prisma.registrationAttendee.deleteMany({ where: { eventId } });
    await prisma.registration.deleteMany({ where: { eventId } });
    await prisma.event.deleteMany({ where: { id: eventId } });
    await prisma.person.deleteMany({ where: { id: { in: people } } });
  }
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
    await verifySignups(actor.id);
    console.log("Session schedule verified.");
  } finally {
    await prisma.auditLog.deleteMany({ where: { eventId: { in: [eventId, other.event.id] } } });
    await prisma.event.deleteMany({ where: { id: { in: [eventId, other.event.id] } } });
    await prisma.user.delete({ where: { id: actor.id } }).catch(() => {});
  }
}

main().finally(() => prisma.$disconnect());
