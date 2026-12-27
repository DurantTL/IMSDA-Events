import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import { postSessionFeeAdjustment } from "@/modules/registrations/adjustments";

/**
 * Session fees (#2428). One rule: an active registration's SESSION_FEE lines add up to the fee snapshots of its live
 * sign-ups (their time and session not cancelled). Lines are never edited; the difference is posted. A registration that
 * is not submitted or confirmed is left alone, as its meal charges are; it is brought up to date when it is active again.
 */

type Tx = Prisma.TransactionClient;

/** A save that loses a deadlock wrote nothing, so it simply runs again. */
export async function retrying<T>(work: (tx: Tx) => Promise<T>, options?: { timeout: number; maxWait: number }) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await getPrisma().$transaction(work, options);
    } catch (error) {
      if (attempt >= 3 || !isSerializationFailure(error)) throw error;
      await pauseBeforeRetry(attempt);
    }
  }
}

/**
 * A write that changes nothing, not SELECT FOR UPDATE: a cancellation already running on an older snapshot then
 * conflicts and starts over, so it sees what this transaction did.
 */
export async function holdRegistration(tx: Tx, eventId: string, registrationId: string) {
  await tx.$executeRaw`UPDATE "Registration" SET "updatedAt" = "updatedAt" WHERE "id" = ${registrationId} AND "eventId" = ${eventId}`;
}

/** A sign-up that is charged: it has a fee and neither its time nor its session is cancelled. */
const chargeable = { feeCents: { gt: 0 }, occurrence: { cancelledAt: null, session: { cancelledAt: null } } } as const;

type ReconcileInput = {
  eventId: string;
  registrationId: string;
  /** Null for a registrant or an automatic change. */
  actorUserId: string | null;
};

/**
 * Posts whatever makes the registration's session fee lines match its sign-ups, and returns the cents posted. The
 * caller's transaction already holds the registration row (or is serializable and has written it). Lines carry the
 * person, so they move with a club transfer and can be netted per person.
 */
export async function reconcileSessionFees(tx: Tx, { eventId, registrationId, actorUserId }: ReconcileInput) {
  const lines = await tx.registrationAdjustment.findMany({
    where: { eventId, registrationId, kind: "SESSION_FEE" },
    select: { registrationAttendeeId: true, amountCents: true },
  });
  const signups = await tx.eventSessionSignup.findMany({
    where: { eventId, registrationId, ...chargeable },
    select: { attendeeId: true, feeCents: true },
  });
  if (lines.length === 0 && signups.length === 0) return 0;
  const registration = await tx.registration.findFirst({ where: { id: registrationId, eventId }, select: { status: true } });
  if (!registration || !(activeRegistrationStatuses as readonly string[]).includes(registration.status)) return 0;
  const owing = new Map<string | null, number>();
  for (const signup of signups) owing.set(signup.attendeeId, (owing.get(signup.attendeeId) ?? 0) + signup.feeCents);
  // A removed person's lines have no person any more: they count against nobody's sign-ups and are credited back.
  for (const line of lines) owing.set(line.registrationAttendeeId, (owing.get(line.registrationAttendeeId) ?? 0) - line.amountCents);
  let posted = 0;
  // Charges first, so a credit never stops at $0 while a charge is still to come.
  for (const [attendeeId, amountCents] of [...owing].sort((left, right) => right[1] - left[1])) {
    if (amountCents !== 0) posted += await postSessionFeeAdjustment(tx, { eventId, registrationId, actorUserId, attendeeId, amountCents });
  }
  return posted;
}

/** Marks a line that puts back part of a credit, so it isn't counted as absorbed twice. */
const heldBackReason = "Session fee credit held back";

/**
 * A session fee credit that stopped at $0 is later absorbed by a charge. Call this before taking that charge off again
 * (a meal credit or lower quantity, an asset waiver): if the reduction would go below $0, the shortfall is put back as
 * a session fee line, no more than the credit absorbed, so it waits again. The reconcile can't post it straight back,
 * since the total it leaves is $0. Returns the cents posted (zero or more).
 */
export async function holdBackSessionCredit(tx: Tx, input: ReconcileInput & { reductionCents: number }) {
  const { eventId, registrationId, actorUserId } = input;
  const lines = await tx.registrationAdjustment.findMany({ where: { eventId, registrationId, kind: "SESSION_FEE" }, select: { amountCents: true, reason: true } });
  const absorbed = -lines.filter((line) => line.amountCents < 0 || line.reason === heldBackReason).reduce((total, line) => total + line.amountCents, 0);
  if (absorbed <= 0) return 0;
  const registration = await tx.registration.findFirst({ where: { id: registrationId, eventId }, select: { totalAmount: true } });
  const shortfall = input.reductionCents - Math.round(Number(registration?.totalAmount ?? 0) * 100);
  if (shortfall <= 0 || shortfall > absorbed) return 0;
  return postSessionFeeAdjustment(tx, { eventId, registrationId, actorUserId, amountCents: shortfall, attendeeId: null, reason: heldBackReason });
}

/**
 * What an amendment's reconcile will post (zero or negative), for its quote: the fees of the people being removed, and
 * any credit that stopped at $0 earlier and fits now.
 */
export async function plannedSessionFeeCredit(tx: Tx, input: { eventId: string; registrationId: string; removedAttendeeIds: readonly string[]; registrationStatus: string }) {
  if (!(activeRegistrationStatuses as readonly string[]).includes(input.registrationStatus)) return 0;
  const { eventId, registrationId } = input;
  const lines = await tx.registrationAdjustment.findMany({ where: { eventId, registrationId, kind: "SESSION_FEE" }, select: { amountCents: true } });
  const signups = await tx.eventSessionSignup.findMany({
    where: { eventId, registrationId, attendeeId: { notIn: [...input.removedAttendeeIds] }, ...chargeable },
    select: { feeCents: true },
  });
  const owed = signups.reduce((total, signup) => total + signup.feeCents, 0);
  return Math.min(owed - lines.reduce((total, line) => total + line.amountCents, 0), 0);
}

/**
 * Before an amendment's attendee rows go: their sign-ups are removed. The fees are credited by the reconcile the
 * amendment runs once it has written its final total.
 */
export async function dropSessionSignupsForAttendees(tx: Tx, input: { eventId: string; attendeeIds: readonly string[] }) {
  await tx.eventSessionSignup.deleteMany({ where: { eventId: input.eventId, attendeeId: { in: [...input.attendeeIds] } } });
}
