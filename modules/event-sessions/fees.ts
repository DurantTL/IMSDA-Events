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
 *
 * One exception: on a cancelled registration, money that was refunded comes off the session fees first, up to the fees
 * (owner decision), except a refund that only paid back money already credited. No refund, no change. Reinstating it puts the registration back under the rule above.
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
  /** Who the line names when there is no staff member. */
  systemActorName?: string;
};

/**
 * Posts whatever makes the registration's session fee lines match its sign-ups, and returns the cents posted. The
 * caller's transaction already holds the registration row (or is serializable and has written it). Lines carry the
 * person, so they move with a club transfer and can be netted per person.
 */
export async function reconcileSessionFees(tx: Tx, { eventId, registrationId, actorUserId, systemActorName }: ReconcileInput) {
  const lines = await tx.registrationAdjustment.findMany({
    where: { eventId, registrationId, kind: "SESSION_FEE" },
    select: { registrationAttendeeId: true, amountCents: true, reason: true, createdAt: true },
  });
  const signups = await tx.eventSessionSignup.findMany({
    where: { eventId, registrationId, ...chargeable },
    select: { attendeeId: true, feeCents: true },
  });
  if (lines.length === 0 && signups.length === 0) return 0;
  const registration = await tx.registration.findFirst({ where: { id: registrationId, eventId }, select: { status: true } });
  if (registration?.status === "CANCELLED") return reconcileRefundedFees(tx, { eventId, registrationId, actorUserId, systemActorName }, lines);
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

/** The two lines a refund posts on a cancelled registration. Their reasons are how they are told from other lines. */
const refundedReason = "Session fee taken off after a refund";
const refundUndoneReason = "Session fee put back: refunds no longer cover it";
const isRefundLine = (reason: string) => reason === refundedReason || reason === refundUndoneReason;

/**
 * Makes a cancelled registration's refund lines add up to the smallest of: the session fees, the money refunded, and
 * what is left unpaid of the total before these lines (so a refund that paid back an earlier credit takes nothing off).
 * Only succeeded refunds of succeeded payments count, so a refund that fails later puts the fee back. Refunds (and
 * their lines) from before the last reinstatement settled the fees of that time, so they are not counted again.
 */
async function reconcileRefundedFees(
  tx: Tx,
  { eventId, registrationId, actorUserId, systemActorName }: ReconcileInput,
  lines: ReadonlyArray<{ registrationAttendeeId: string | null; amountCents: number; reason: string; createdAt: Date }>,
) {
  if (lines.length === 0) return 0;
  const reinstated = await tx.auditLog.findFirst({
    where: { eventId, entityType: "Registration", entityId: registrationId, action: "REGISTRATION_REACTIVATED" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  const since = reinstated ? { createdAt: { gt: reinstated.createdAt } } : {};
  const counted = { eventId, status: "SUCCEEDED", payment: { registrationId, status: "SUCCEEDED" } } as const;
  const sumCents = (row: { _sum: { amount: unknown } }) => Math.round(Number(row._sum.amount ?? 0) * 100);
  const refunded = sumCents(await tx.refund.aggregate({ where: { ...counted, ...since }, _sum: { amount: true } }));
  const netPaid = sumCents(await tx.payment.aggregate({ where: { eventId, registrationId, status: "SUCCEEDED" }, _sum: { amount: true } }))
    - sumCents(await tx.refund.aggregate({ where: counted, _sum: { amount: true } }));
  const registration = await tx.registration.findFirst({ where: { id: registrationId, eventId }, select: { totalAmount: true } });
  // Per person: the fee kept at cancellation, and how much of it a refund has already taken off.
  const people = new Map<string | null, { kept: number; off: number }>();
  for (const line of lines) {
    const person = people.get(line.registrationAttendeeId) ?? { kept: 0, off: 0 };
    people.set(line.registrationAttendeeId, person);
    if (!isRefundLine(line.reason)) person.kept += line.amountCents;
    else if (reinstated && line.createdAt <= reinstated.createdAt) person.kept += line.amountCents;
    else person.off -= line.amountCents;
  }
  const totalBefore = Math.round(Number(registration?.totalAmount ?? 0) * 100) + [...people.values()].reduce((sum, person) => sum + person.off, 0);
  let left = Math.max(Math.min(refunded, totalBefore - netPaid), 0);
  const changes: Array<[string | null, number]> = [];
  for (const [attendeeId, { kept, off }] of [...people].sort(([a], [b]) => String(a).localeCompare(String(b)))) {
    const wanted = Math.min(left, Math.max(kept, 0));
    left -= wanted;
    if (wanted !== off) changes.push([attendeeId, off - wanted]);
  }
  let posted = 0;
  for (const [attendeeId, amountCents] of changes.sort((a, b) => b[1] - a[1])) {
    const reason = amountCents < 0 ? refundedReason : refundUndoneReason;
    posted += await postSessionFeeAdjustment(tx, { eventId, registrationId, actorUserId, attendeeId, amountCents, reason, systemActorName, allowCancelled: true });
  }
  return posted;
}

/**
 * For a transaction that records or settles a refund: takes it off a cancelled registration's session fees. It holds the
 * registration first, so two refunds, or a refund and the cancellation, can't both post or both miss.
 */
export async function applyRefundToSessionFees(tx: Tx, input: ReconcileInput) {
  const { eventId, registrationId } = input;
  if (await tx.registrationAdjustment.count({ where: { eventId, registrationId, kind: "SESSION_FEE" } }) === 0) return;
  await holdRegistration(tx, eventId, registrationId);
  const registration = await tx.registration.findFirst({ where: { id: registrationId, eventId }, select: { status: true } });
  // An active registration is not touched by a refund.
  if (registration?.status === "CANCELLED") await reconcileSessionFees(tx, input);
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
  const absorbed = -lines.filter((line) => !isRefundLine(line.reason) && (line.amountCents < 0 || line.reason === heldBackReason)).reduce((total, line) => total + line.amountCents, 0);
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
