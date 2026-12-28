import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { loadEnvConfig } from "@next/env";
import { PrismaClient } from "@prisma/client";
import { approveRegistrationMove } from "@/modules/club-transfers/repository";
import { commitImportRun } from "@/modules/imports/repository";
import {
  EventSessionError, createOccurrence, createSession, loadSchedule, setOccurrenceCancelled, setSessionCancelled, updateOccurrence, updateSession,
} from "@/modules/event-sessions/repository";
import { dropSessionSignupsForAttendees, plannedSessionFeeCredit, reconcileSessionFees } from "@/modules/event-sessions/fees";
import { dropSessionSignups, keepSessionSignups } from "@/modules/event-sessions/same-person";
import {
  getRegistrantSessionView, loadRoster, registrantRemoveSignup, registrantSignUp, setSignupOpen, staffRemoveSignup, staffSignUp,
} from "@/modules/event-sessions/signups";
import { recordRefund } from "@/modules/payments/repository";
import type { SquareRuntimeConfiguration } from "@/modules/payments/square-config";
import { parseSquareWebhookEvent, squareWebhookPayloadHash } from "@/modules/payments/square-domain";
import { processSquareWebhook } from "@/modules/payments/square-repository";
import { createRegistrationAdjustment, reverseRegistrationAdjustment } from "@/modules/registrations/adjustments";
import { cancelRegistration, reactivateRegistration } from "@/modules/registrations/lifecycle-repository";
import { substituteRegistrationAttendee } from "@/modules/registrations/operations-repository";

/** Real-database check of the session schedule (#207): synthetic rows only, removed at the end. */
loadEnvConfig(process.cwd());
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

const pause = () => new Promise((resolve) => setTimeout(resolve, 700));

/**
 * A staff sign-up held open after it has read the registration and the person (by locking the session row it needs
 * next), with a real change started meanwhile. Both must go through, and the change must see the new sign-up.
 */
async function interleaved(sessionId: string, add: () => Promise<unknown>, change: () => Promise<unknown>) {
  let release!: () => void;
  let locked!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  const holding = new Promise<void>((resolve) => { locked = resolve; });
  const blocker = prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "EventSession" WHERE "id" = ${sessionId} FOR UPDATE`;
    locked();
    await released;
  }, { timeout: 30_000 });
  await holding;
  const adding = add();
  await pause();
  const changing = change();
  await pause();
  release();
  await Promise.all([blocker, adding, changing]);
}

/** Cancellation, substitution and club transfer running at the same moment as a sign-up. */
async function verifyInterleaved(actorId: string) {
  const { event, type } = await makeEvent("interleaved");
  const eventId = event.id;
  const people: string[] = [];
  const organizations: string[] = [];
  const person = async (firstName: string) => {
    const row = await prisma.person.create({ data: { firstName, lastName: "Synthetic" } });
    people.push(row.id);
    return row;
  };
  const registration = async (label: string) => {
    const holder = await person(`Holder${label}`);
    const row = await prisma.registration.create({ data: { eventId, accountHolderPersonId: holder.id, confirmationCode: `${run}-i-${label}`, status: "SUBMITTED", totalAmount: 100, submittedAt: new Date() } });
    const member = await person(`Member${label}`);
    const attendee = await prisma.registrationAttendee.create({ data: { eventId, registrationId: row.id, personId: member.id, attendeeType: "Adult", attendeeTypeDefinitionId: type.id, position: 0, profileSnapshot: { firstName: member.firstName, lastName: member.lastName } } });
    return { id: row.id, attendeeId: attendee.id, personId: member.id };
  };
  try {
    await prisma.event.update({ where: { id: eventId }, data: { isPublished: true } });
    await prisma.eventModule.create({ data: { eventId, moduleKey: "event-sessions" } });
    const { id: sessionId } = await createSession(eventId, { title: "Synthetic open", instructions: "", isVisible: true, attendeeTypeIds: [], feeCents: 500 }, actorId, true);
    const time = (await createOccurrence(eventId, sessionId, { startsAt: "2027-06-05T09:00", endsAt: "2027-06-05T10:00", locationText: "", leaderName: "", capacity: null }, actorId)).id;
    const held = (attendeeId: string) => prisma.eventSessionSignup.findMany({ where: { eventId, attendeeId }, select: { registrationId: true } });
    const removals = () => prisma.auditLog.count({ where: { eventId, action: "EVENT_SESSION_SIGNUP_REMOVED" } });

    const cancelled = await registration("cancel");
    await interleaved(sessionId, () => staffSignUp(eventId, time, cancelled.attendeeId, actorId), () => cancelRegistration(eventId, cancelled.id, actorId, "Synthetic"));
    assert.deepEqual(await held(cancelled.attendeeId), []);
    assert.equal(await removals(), 1);

    const substituted = await registration("substitute");
    await interleaved(sessionId, () => staffSignUp(eventId, time, substituted.attendeeId, actorId), () => substituteRegistrationAttendee(
      eventId, substituted.id, substituted.attendeeId,
      { clientRequestId: randomUUID(), firstName: "Replacement", lastName: "Synthetic", email: "", phone: "", reason: "" },
      { id: actorId, displayName: "Synthetic Staff" },
    ));
    people.push((await prisma.registrationAttendee.findUniqueOrThrow({ where: { id: substituted.attendeeId } })).personId);
    assert.deepEqual(await held(substituted.attendeeId), []);
    assert.equal(await removals(), 2);

    const source = await registration("from");
    const destination = await registration("to");
    for (const [label, registrationId] of [["from", source.id], ["to", destination.id]] as const) {
      const organization = await prisma.organization.create({ data: { type: "CLUB", name: `${run} ${label}`, normalizedName: `${run} ${label}` } });
      organizations.push(organization.id);
      await prisma.clubEventRegistration.create({ data: { eventId, organizationId: organization.id, registrationId } });
    }
    const rosterMember = await prisma.clubRosterMember.create({ data: { organizationId: organizations[1]!, clubYear: "2026-27", personId: source.personId, attendeeType: "ADULT", source: "DIRECTOR" } });
    const transfer = await prisma.memberTransfer.create({
      data: {
        personId: source.personId, clubYear: "2026-27", fromOrganizationId: organizations[0]!, toOrganizationId: organizations[1]!, toRosterMemberId: rosterMember.id,
        requestedFirstName: "Memberfrom", requestedLastName: "Synthetic", reason: "Synthetic", status: "COMPLETED", acknowledgeDueAt: new Date(),
      },
    });
    const move = await prisma.memberTransferRegistrationMove.create({ data: { transferId: transfer.id, eventId, registrationAttendeeId: source.attendeeId, fromRegistrationId: source.id } });
    await interleaved(sessionId, () => staffSignUp(eventId, time, source.attendeeId, actorId), () => approveRegistrationMove(move.id, "", { userId: actorId }));
    assert.deepEqual(await held(source.attendeeId), [{ registrationId: destination.id }]);
    // The fee goes with the person: the line moves with them and both totals follow.
    for (const [registrationId, feeCents] of [[source.id, 0], [destination.id, 500]] as const) {
      const sum = await prisma.registrationAdjustment.aggregate({ where: { registrationId, kind: "SESSION_FEE" }, _sum: { amountCents: true } });
      assert.equal(sum._sum.amountCents ?? 0, feeCents);
      assert.equal(Math.round(Number((await prisma.registration.findUniqueOrThrow({ where: { id: registrationId } })).totalAmount) * 100), 10_000 + feeCents);
    }

    // A sheet re-import at the same moment keeps the fee on top of the sheet's total.
    const imported = await registration("import");
    const importedRow = await prisma.registration.findUniqueOrThrow({ where: { id: imported.id }, include: { accountHolderPerson: true } });
    const importRun = await prisma.importRun.create({
      data: {
        eventId, startedByUserId: actorId, sourceSystem: "SYNTHETIC_SHEET", sourceRunKey: `${run}-import`,
        records: {
          create: {
            sourceRow: 1, sourceRecordKey: `${run}-row`, confirmationCode: importedRow.confirmationCode, status: "READY", proposedAction: "UPDATE",
            matchedPersonId: importedRow.accountHolderPersonId, matchedRegistrationId: imported.id, rawSnapshot: {},
            normalizedData: {
              sourceId: `${run}-row`, confirmationCode: importedRow.confirmationCode, firstName: importedRow.accountHolderPerson.firstName, lastName: importedRow.accountHolderPerson.lastName,
              email: "", phone: "", attendeeType: "ATTENDEE", status: "SUBMITTED", totalAmountCents: 10_000, submittedAt: null,
            },
          },
        },
      },
    });
    await interleaved(sessionId, () => staffSignUp(eventId, time, imported.attendeeId, actorId), () => commitImportRun(eventId, importRun.id, actorId));
    assert.equal(Math.round(Number((await prisma.registration.findUniqueOrThrow({ where: { id: imported.id } })).totalAmount) * 100), 10_500);

    // A corrected name can give the same person a new record: the sign-up stays, and no removal is written.
    const corrected = await person("Corrected");
    await prisma.$transaction((tx) => keepSessionSignups(tx, source.attendeeId, () => tx.registrationAttendee.update({ where: { id: source.attendeeId }, data: { personId: corrected.id } })));
    assert.equal((await held(source.attendeeId)).length, 1);
    assert.equal(await removals(), 2);
    // A re-import naming a substituted row back drops the replacement's sign-up.
    await prisma.$transaction((tx) => dropSessionSignups(tx, source.attendeeId));
    assert.deepEqual(await held(source.attendeeId), []);
    assert.equal(await removals(), 3);

    // After sign-up closes and staff hide the session, its holder still sees that the time is taken, and nothing else.
    await setSignupOpen(eventId, true, actorId);
    const holder = await registration("holder");
    await staffSignUp(eventId, time, holder.attendeeId, actorId);
    await setSignupOpen(eventId, false, actorId);
    const access = { registrationId: holder.id, eventId };
    const closed = (await getRegistrantSessionView(access))!;
    assert.ok(closed.readOnly);
    assert.deepEqual(closed.people[0]!.signedUp, [time]);
    const version = (await loadSchedule(eventId)).sessions[0]!.updatedAt;
    await updateSession(eventId, sessionId, { title: "Synthetic open", instructions: "Staff only", isVisible: false, attendeeTypeIds: [], updatedAt: version }, actorId);
    const hidden = (await getRegistrantSessionView(access))!;
    assert.deepEqual(hidden.times.map((row) => [row.hidden, row.title, row.instructions, row.spotsLeft]), [[true, "Reserved time", "", null]]);
  } finally {
    await prisma.memberTransfer.deleteMany({ where: { fromOrganizationId: { in: organizations } } });
    await prisma.messageOutbox.deleteMany({ where: { eventId } });
    await prisma.auditLog.deleteMany({ where: { OR: [{ eventId }, { actorUserId: actorId }] } });
    // Substitution records are append-only: they go only as the event deletion service removes them.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('imsda.event_deletion', 'on', true)`;
      await tx.registrationOperation.deleteMany({ where: { eventId } });
    });
    // Session fees wrote ledger rows, which are append-only, so this event stays in the throwaway database.
    await prisma.event.update({ where: { id: eventId }, data: { isPublished: false } });
  }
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

const squareConfiguration: SquareRuntimeConfiguration = {
  environment: "sandbox",
  applicationId: "sandbox-sq0idb-synthetic",
  locationId: "SYNTHETIC_LOCATION",
  accessToken: "synthetic-access-token",
  apiUrl: "https://connect.squareupsandbox.com",
  apiVersion: "2026-07-15",
  scriptUrl: "https://sandbox.web.squarecdn.com/v1/square.js",
  webhookSignatureKey: "synthetic-signature-key",
  webhookNotificationUrl: "https://events.example.test/api/webhooks/square",
  paymentConfigured: true,
  webhookConfigured: true,
  issue: null,
};

/** Fees (#2428): the charge is always the fees of the live sign-ups, whatever removed or restored them. */
async function verifyFees(actorId: string) {
  const { event, type } = await makeEvent("fees");
  const eventId = event.id;
  const person = (firstName: string) => prisma.person.create({ data: { firstName, lastName: "Synthetic" } });
  const registration = async (label: string, attendees: number) => {
    const holder = await person(`Holder${label}`);
    const row = await prisma.registration.create({ data: { eventId, accountHolderPersonId: holder.id, confirmationCode: `${run}-f-${label}`, status: "SUBMITTED", totalAmount: 100, submittedAt: new Date() } });
    const ids: string[] = [];
    for (let index = 0; index < attendees; index += 1) {
      const member = await person(`Member${label}${index}`);
      ids.push((await prisma.registrationAttendee.create({ data: { eventId, registrationId: row.id, personId: member.id, attendeeType: "Adult", attendeeTypeDefinitionId: type.id, position: index, profileSnapshot: { firstName: member.firstName, lastName: member.lastName } } })).id);
    }
    return { id: row.id, ids, access: { registrationId: row.id, eventId } };
  };
  const total = async (id: string) => Math.round(Number((await prisma.registration.findUniqueOrThrow({ where: { id } })).totalAmount) * 100);
  const lines = (registrationId: string) => prisma.registrationAdjustment.findMany({ where: { registrationId, kind: "SESSION_FEE" }, orderBy: { createdAt: "asc" } });
  const charged = async (registrationId: string) => (await lines(registrationId)).reduce((sum, line) => sum + line.amountCents, 0);
  /** The total and the lines agree, and both are what is expected. */
  const owes = async (id: string, feeCents: number, message: string) => {
    assert.equal(await charged(id), feeCents, message);
    assert.equal(await total(id), 10_000 + feeCents, message);
  };
  try {
    await prisma.event.update({ where: { id: eventId }, data: { isPublished: true } });
    await prisma.eventModule.create({ data: { eventId, moduleKey: "event-sessions" } });
    await setSignupOpen(eventId, true, actorId);
    const base = { instructions: "", isVisible: true, attendeeTypeIds: [] as string[] };
    await refused(createSession(eventId, { ...base, title: "Synthetic paid", feeCents: 1000 }, actorId), "FEE_NOT_ALLOWED");
    const { id: sessionId } = await createSession(eventId, { ...base, title: "Synthetic paid", feeCents: 1000 }, actorId, true);
    const at = (hour: number) => ({ startsAt: `2027-06-05T${String(hour).padStart(2, "0")}:00`, endsAt: `2027-06-05T${String(hour + 1).padStart(2, "0")}:00`, locationText: "", leaderName: "", capacity: null });
    const times: string[] = [];
    for (const hour of [9, 10, 11]) times.push((await createOccurrence(eventId, sessionId, at(hour), actorId)).id);
    const [nine, ten, eleven] = times as [string, string, string];

    // Signing up charges the fee; a staff change to the fee needs the price permission and leaves sign-ups alone.
    const one = await registration("one", 2);
    const [a, b] = one.ids as [string, string];
    assert.equal((await getRegistrantSessionView(one.access))!.times[0]!.feeCents, 1000);
    await refused(registrantSignUp(one.access, { attendeeId: a, occurrenceId: nine, expectedFeeCents: 0 }), "FEE_CHANGED");
    await refused(registrantSignUp(one.access, { attendeeId: a, occurrenceId: nine }), "FEE_CHANGED");
    await registrantSignUp(one.access, { attendeeId: a, occurrenceId: nine, expectedFeeCents: 1000 });
    await owes(one.id, 1000, "a sign-up charges the fee");
    const version = async () => (await loadSchedule(eventId)).sessions[0]!.updatedAt;
    await refused(updateSession(eventId, sessionId, { ...base, title: "Synthetic paid", feeCents: 1500, updatedAt: await version() }, actorId), "FEE_NOT_ALLOWED");
    await updateSession(eventId, sessionId, { ...base, title: "Synthetic paid", updatedAt: await version() }, actorId);
    await updateSession(eventId, sessionId, { ...base, title: "Synthetic paid", feeCents: 1500, updatedAt: await version() }, actorId, true);
    await owes(one.id, 1000, "a later fee change leaves a sign-up alone");
    // Several sign-ups for one registration at once post each fee once.
    await Promise.all([staffSignUp(eventId, ten, a, actorId), staffSignUp(eventId, nine, b, actorId), registrantSignUp(one.access, { attendeeId: b, occurrenceId: ten, expectedFeeCents: 1500 })]);
    await owes(one.id, 5500, "concurrent sign-ups are each charged once");
    assert.equal((await lines(one.id)).length, 4);
    const [first] = await lines(one.id);
    await assert.rejects(reverseRegistrationAdjustment(eventId, one.id, first!.id, actorId, "Synthetic"), (error: unknown) => (error as { code?: string }).code === "SESSION_FEE_ADJUSTMENT_NOT_REVERSIBLE");

    // Cancelling a time or the session takes the fee off; restoring it puts it back, once.
    await setOccurrenceCancelled(eventId, sessionId, nine, true, actorId);
    await setOccurrenceCancelled(eventId, sessionId, nine, true, actorId);
    await owes(one.id, 3000, "a cancelled time is credited");
    await setSessionCancelled(eventId, sessionId, true, actorId);
    await owes(one.id, 0, "a cancelled session is credited");
    await setSessionCancelled(eventId, sessionId, false, actorId);
    await owes(one.id, 3000, "a restored session is charged again, a cancelled time is not");
    await setOccurrenceCancelled(eventId, sessionId, nine, false, actorId);
    await owes(one.id, 5500, "a restored time is charged again");

    // A paid registration can still leave: the difference stays as credit and nothing is refunded.
    await prisma.payment.create({ data: { eventId, registrationId: one.id, amount: 155, status: "SUCCEEDED", method: "CASH", receivedAt: new Date() } });
    await registrantRemoveSignup(one.access, { attendeeId: a, occurrenceId: nine });
    await owes(one.id, 4500, "a paid registration is credited when a sign-up is removed");
    assert.equal(await prisma.refund.count({ where: { payment: { registrationId: one.id } } }), 0);

    // Removing a person in an amendment credits their fees while the lines still name them.
    await prisma.$transaction(async (tx) => {
      assert.equal(await plannedSessionFeeCredit(tx, { eventId, registrationId: one.id, removedAttendeeIds: [b], registrationStatus: "SUBMITTED" }), -3000);
      await dropSessionSignupsForAttendees(tx, { eventId, attendeeIds: [b] });
      await tx.registrationAttendee.delete({ where: { id: b } });
      assert.equal(await reconcileSessionFees(tx, { eventId, registrationId: one.id, actorUserId: actorId }), -3000);
    });
    await owes(one.id, 1500, "a removed person's fees are credited");

    // A replacement starts with nothing to pay.
    await substituteRegistrationAttendee(eventId, one.id, a, { clientRequestId: randomUUID(), firstName: "Replacement", lastName: "Synthetic", email: "", phone: "", reason: "" }, { id: actorId, displayName: "Synthetic Staff" });
    await owes(one.id, 0, "a substitution takes the replaced person's fees off");

    // Cancellation keeps the charge, as it does a meal charge; reinstating takes it off, since the sign-ups are gone.
    const two = await registration("two", 1);
    await staffSignUp(eventId, eleven, two.ids[0]!, actorId);
    await cancelRegistration(eventId, two.id, actorId, "Synthetic");
    await owes(two.id, 1500, "a cancelled registration keeps its charges");
    await setOccurrenceCancelled(eventId, sessionId, eleven, true, actorId);
    await owes(two.id, 1500, "a cancelled registration is left alone by a session change");
    await setOccurrenceCancelled(eventId, sessionId, eleven, false, actorId);
    await reactivateRegistration(eventId, two.id, actorId, "Synthetic");
    await owes(two.id, 0, "reinstating credits sign-ups that no longer exist");

    // On a cancelled registration, refunded money comes off the session fees first; with no refund the fee stays.
    const pay = async (id: string, dollars: number) => (await prisma.payment.create({ data: { eventId, registrationId: id, amount: dollars, status: "SUCCEEDED", method: "CASH", receivedAt: new Date() } })).id;
    const refund = (paymentId: string, amountCents: number, idempotencyKey: string = randomUUID()) => recordRefund(eventId, paymentId, actorId, { amountCents, reason: "Synthetic", idempotencyKey });
    const reconcile = (registrationId: string) => prisma.$transaction((tx) => reconcileSessionFees(tx, { eventId, registrationId, actorUserId: actorId }));
    const paid = await registration("refund", 1);
    await staffSignUp(eventId, eleven, paid.ids[0]!, actorId);
    const [p1, p2] = [await pay(paid.id, 60), await pay(paid.id, 55)];
    await cancelRegistration(eventId, paid.id, actorId, "Synthetic");
    await owes(paid.id, 1500, "no refund keeps the fee");
    const key = randomUUID();
    await refund(p1, 300, key);
    await owes(paid.id, 1200, "a partial refund takes that much off");
    await refund(p1, 300, key);
    await reconcile(paid.id);
    await owes(paid.id, 1200, "a retry posts nothing");
    await Promise.all([refund(p1, 400), refund(p2, 200)]);
    await owes(paid.id, 600, "refunds of two payments at once are both counted once");
    await refund(p2, 5000);
    await owes(paid.id, 0, "no more than the fee comes off");
    await prisma.refund.create({ data: { eventId, paymentId: p2, amount: 1, status: "PENDING" } });
    await prisma.refund.updateMany({ where: { paymentId: p2, status: "SUCCEEDED" }, data: { status: "FAILED" } });
    await reconcile(paid.id);
    await owes(paid.id, 800, "a refund that fails puts its part of the fee back, and a pending one does not count");
    await reconcile(paid.id);
    await owes(paid.id, 800, "putting it back happens once");
    await reactivateRegistration(eventId, paid.id, actorId, "Synthetic");
    await owes(paid.id, 0, "reinstating matches the sign-ups again");
    await staffSignUp(eventId, eleven, paid.ids[0]!, actorId);
    await cancelRegistration(eventId, paid.id, actorId, "Synthetic");
    await owes(paid.id, 1500, "a refund from before the reinstatement is not counted again");
    await refund(p1, 200);
    await owes(paid.id, 1300, "a new refund is");

    // Refunded first and cancelled afterwards: the fee comes off at cancellation, not before.
    const early = await registration("early", 1);
    await staffSignUp(eventId, eleven, early.ids[0]!, actorId);
    await refund(await pay(early.id, 115), 700);
    await owes(early.id, 1500, "a refund leaves an active registration alone");
    await cancelRegistration(eventId, early.id, actorId, "Synthetic");
    await owes(early.id, 800, "cancelling takes off what was already refunded");

    // A refund that only pays back a credit takes nothing off the fee that is left.
    const left = await registration("left", 1);
    await staffSignUp(eventId, ten, left.ids[0]!, actorId);
    await staffSignUp(eventId, eleven, left.ids[0]!, actorId);
    const leftPayment = await pay(left.id, 130);
    await registrantRemoveSignup(left.access, { attendeeId: left.ids[0]!, occurrenceId: ten });
    await refund(leftPayment, 1500);
    await cancelRegistration(eventId, left.id, actorId, "Synthetic");
    await owes(left.id, 1500, "a refund of a removed session's fee keeps the other fee");

    // The same for a removed person's fee.
    const gone = await registration("gone", 2);
    const [stays, leaves] = gone.ids as [string, string];
    await staffSignUp(eventId, eleven, stays, actorId);
    await staffSignUp(eventId, eleven, leaves, actorId);
    const gonePayment = await pay(gone.id, 130);
    await prisma.$transaction(async (tx) => {
      await dropSessionSignupsForAttendees(tx, { eventId, attendeeIds: [leaves] });
      await tx.registrationAttendee.delete({ where: { id: leaves } });
      await reconcileSessionFees(tx, { eventId, registrationId: gone.id, actorUserId: actorId });
    });
    await refund(gonePayment, 1500);
    await cancelRegistration(eventId, gone.id, actorId, "Synthetic");
    await owes(gone.id, 1500, "a refund of a removed person's fee keeps the other fee");

    // A Square refund notice takes it off too, once, and the line says it was a card refund.
    const card = await registration("card", 1);
    await staffSignUp(eventId, eleven, card.ids[0]!, actorId);
    const squarePaymentId = `${run}-sq-payment`;
    await prisma.payment.create({ data: { eventId, registrationId: card.id, amount: 115, status: "SUCCEEDED", method: "CARD_REFERENCE", externalReference: squarePaymentId, receivedAt: new Date() } });
    await cancelRegistration(eventId, card.id, actorId, "Synthetic");
    const sentAt = new Date().toISOString();
    const notice = JSON.stringify({
      event_id: `${run}-sq-event`, type: "refund.updated", created_at: sentAt,
      data: { type: "refund", id: `${run}-sq-refund`, object: { refund: { id: `${run}-sq-refund`, status: "COMPLETED", payment_id: squarePaymentId, location_id: squareConfiguration.locationId, amount_money: { amount: 400, currency: "USD" }, created_at: sentAt, updated_at: sentAt } } },
    });
    const deliver = () => processSquareWebhook(parseSquareWebhookEvent(JSON.parse(notice)), squareWebhookPayloadHash(notice), { configuration: squareConfiguration, recordedLater: true });
    await deliver();
    await deliver();
    await owes(card.id, 1100, "a Square refund takes that much off, once");
    assert.equal((await lines(card.id)).at(-1)!.createdByNameSnapshot, "Card refund");

    // A credit that can't go below $0 waits, and is posted as soon as the total allows it.
    const four = await registration("four", 1);
    await staffSignUp(eventId, ten, four.ids[0]!, actorId);
    await createRegistrationAdjustment(eventId, four.id, actorId, { kind: "CORRECTION", amountCents: -11_500, reason: "Synthetic waiver" });
    const signup = await prisma.eventSessionSignup.findFirstOrThrow({ where: { eventId, attendeeId: four.ids[0]! } });
    await staffRemoveSignup(eventId, ten, signup.id, actorId);
    assert.equal(await total(four.id), 0);
    const correction = await prisma.registrationAdjustment.findFirstOrThrow({ where: { registrationId: four.id, kind: "CORRECTION" } });
    await reverseRegistrationAdjustment(eventId, four.id, correction.id, actorId, "Synthetic");
    await owes(four.id, 0, "the credit that stopped at $0 is posted after the reversal");

    // Overpaid after leaving a paid session: a charge is still allowed, a further reduction is not.
    const five = await registration("five", 1);
    await staffSignUp(eventId, ten, five.ids[0]!, actorId);
    await prisma.payment.create({ data: { eventId, registrationId: five.id, amount: 115, status: "SUCCEEDED", method: "CASH", receivedAt: new Date() } });
    const held = await prisma.eventSessionSignup.findFirstOrThrow({ where: { eventId, attendeeId: five.ids[0]! } });
    await staffRemoveSignup(eventId, ten, held.id, actorId);
    await createRegistrationAdjustment(eventId, five.id, actorId, { kind: "CORRECTION", amountCents: 500, reason: "Synthetic charge" });
    assert.equal(await total(five.id), 10_500);
    await assert.rejects(createRegistrationAdjustment(eventId, five.id, actorId, { kind: "CORRECTION", amountCents: -100, reason: "Synthetic credit" }), (error: unknown) => (error as { code?: string }).code === "TOTAL_BELOW_PAID");

    // A sign-up and a session cancellation at the same moment end consistent either way.
    const three = await registration("three", 1);
    await Promise.allSettled([staffSignUp(eventId, ten, three.ids[0]!, actorId), setSessionCancelled(eventId, sessionId, true, actorId)]);
    await owes(three.id, 0, "no charge survives a concurrent cancellation");
  } finally {
    // Ledger rows are append-only, so this event stays in the throwaway database, unpublished so nothing lists it.
    await prisma.event.update({ where: { id: eventId }, data: { isPublished: false } });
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
    await verifyInterleaved(actor.id);
    await verifyFees(actor.id);
    console.log("Session schedule verified.");
  } finally {
    await prisma.auditLog.deleteMany({ where: { eventId: { in: [eventId, other.event.id] } } });
    await prisma.event.deleteMany({ where: { id: { in: [eventId, other.event.id] } } });
    await prisma.user.delete({ where: { id: actor.id } }).catch(() => {});
  }
}

main().finally(() => prisma.$disconnect());
