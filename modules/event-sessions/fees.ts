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
    where: { eventId, registrationId, feeCents: { gt: 0 }, occurrence: { cancelledAt: null, session: { cancelledAt: null } } },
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

/** The credit an amendment removing these people will post (zero or negative), for its quote. */
export async function plannedSessionFeeCredit(tx: Tx, input: { registrationId: string; attendeeIds: readonly string[]; registrationStatus: string }) {
  if (input.attendeeIds.length === 0 || !(activeRegistrationStatuses as readonly string[]).includes(input.registrationStatus)) return 0;
  const lines = await tx.registrationAdjustment.findMany({
    where: { registrationId: input.registrationId, kind: "SESSION_FEE", registrationAttendeeId: { in: [...input.attendeeIds] } },
    select: { amountCents: true },
  });
  return 0 - lines.reduce((total, line) => total + line.amountCents, 0);
}

/**
 * Inside an amendment, before the attendee rows go: their sign-ups are removed and their fees credited, so the lines
 * still name them. Returns the cents posted.
 */
export async function removeSessionSignupsForAttendees(tx: Tx, input: ReconcileInput & { attendeeIds: readonly string[] }) {
  await tx.eventSessionSignup.deleteMany({ where: { eventId: input.eventId, attendeeId: { in: [...input.attendeeIds] } } });
  return reconcileSessionFees(tx, input);
}
