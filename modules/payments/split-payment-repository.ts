import { Prisma, type PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { logError } from "@/lib/logger";
import { assertEventOpenForMoney } from "@/modules/events/money-lock";
import { runSerializableTransaction } from "@/modules/payments/serializable";
import {
  flushHostedDeletionsAfterResponse,
  invalidateHostedCheckoutsInTransaction,
} from "@/modules/payments/square-hosted-invalidation";
import { unallocatedCents, type SplitPaymentInput } from "@/modules/payments/split-payment-domain";

/**
 * One check or cash received for several registrations of one event (#118). Each share is written as an ordinary
 * `Payment`, so balances, receipts, exports, refunds and cancellations need no special case; `SplitPayment` holds what
 * was received, who recorded it and why. What the shares do not cover stays unallocated and is reported, never added to
 * a registration. The database refuses shares above the amount received.
 */

export class SplitPaymentError extends Error {
  constructor(
    public readonly code: "SPLIT_PAYMENTS_OFF" | "REGISTRATION_NOT_FOUND" | "REGISTRATION_NOT_PAYABLE" | "PAYMENT_EXCEEDS_BALANCE" | "PAYMENT_CONFLICT" | "PAYMENT_IDEMPOTENCY_KEY_REUSED",
    confirmationCode?: string,
  ) {
    super(
      code === "SPLIT_PAYMENTS_OFF"
        ? "Recording one payment for several registrations is turned off. A system administrator can turn it on under Platform settings."
        : code === "REGISTRATION_NOT_FOUND"
        ? "One of the registrations was not found in this event."
        : code === "REGISTRATION_NOT_PAYABLE"
        ? `Payments can only be recorded for submitted or confirmed registrations. Check ${confirmationCode}.`
        : code === "PAYMENT_EXCEEDS_BALANCE"
        ? `The share for ${confirmationCode} exceeds its current balance. Lower it; what is left over stays unallocated.`
        : code === "PAYMENT_IDEMPOTENCY_KEY_REUSED"
        ? "This payment key was already used for a different payment. Start the payment again."
        : "Another payment changed one of these registrations at the same time. Review them and try again.",
    );
    this.name = "SplitPaymentError";
  }
}

const cents = (value: { toString(): string } | number) => Math.round(Number(value) * 100);

const shareKey = (shares: ReadonlyArray<{ registrationId: string; amountCents: number }>) =>
  shares.map((share) => `${share.registrationId}:${share.amountCents}`).sort().join("|");

/** When this key already saved this same payment, the time it did; else null. Throws when the saved one differs in any way. */
async function isReplay(client: Pick<Prisma.TransactionClient, "splitPayment">, eventId: string, input: SplitPaymentInput) {
  const existing = await client.splitPayment.findUnique({
    where: { eventId_idempotencyKey: { eventId, idempotencyKey: input.idempotencyKey } },
    include: { payments: { select: { registrationId: true, amount: true } } },
  });
  if (!existing) return null;
  if (
    existing.amountCents !== input.amountCents
    || existing.method !== input.method
    || (existing.reference ?? "") !== input.reference
    || existing.reason !== input.reason
    || shareKey(existing.payments.map((payment) => ({ registrationId: payment.registrationId, amountCents: cents(payment.amount) }))) !== shareKey(input.portions)
  ) {
    throw new SplitPaymentError("PAYMENT_IDEMPOTENCY_KEY_REUSED");
  }
  return existing.receivedAt;
}

export async function recordSplitPayment(
  eventId: string,
  actor: { id: string; displayName: string },
  input: SplitPaymentInput,
) {
  // Sorted, so two entries naming the same registrations take the row locks in the same order.
  const portions = [...input.portions].sort((a, b) => a.registrationId.localeCompare(b.registrationId));

  const replayedAt = await runSerializableTransaction(async (tx) => {
    const settings = await tx.platformSettings.findUnique({ where: { id: "platform" }, select: { splitPaymentsEnabled: true } });
    if (settings?.splitPaymentsEnabled !== true) throw new SplitPaymentError("SPLIT_PAYMENTS_OFF");
    // A retry of a saved payment writes nothing and is not checked against balances again; the answer says so.
    const savedAt = await isReplay(tx, eventId, input);
    if (savedAt) return savedAt;
    await assertEventOpenForMoney(tx, eventId, "staff");

    // Locked and read in one go each, so fifty registrations do not take a hundred round trips.
    const ids = portions.map((portion) => portion.registrationId);
    await tx.$queryRaw`
      SELECT "id" FROM "Registration"
      WHERE "id" IN (${Prisma.join(ids)}) AND "eventId" = ${eventId}
      ORDER BY "id"
      FOR NO KEY UPDATE
    `;
    const found = new Map((await tx.registration.findMany({
      where: { id: { in: ids }, eventId },
      select: {
        id: true,
        status: true,
        confirmationCode: true,
        totalAmount: true,
        payments: { where: { status: "SUCCEEDED" }, select: { amount: true, refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } } } },
      },
    })).map((registration) => [registration.id, registration]));
    const registrations = portions.map((portion) => {
      const registration = found.get(portion.registrationId);
      if (!registration) throw new SplitPaymentError("REGISTRATION_NOT_FOUND");
      if (registration.status !== "SUBMITTED" && registration.status !== "CONFIRMED") {
        throw new SplitPaymentError("REGISTRATION_NOT_PAYABLE", registration.confirmationCode);
      }
      const netPaidCents = registration.payments.reduce((total, payment) => (
        total + cents(payment.amount) - payment.refunds.reduce((sum, refund) => sum + cents(refund.amount), 0)
      ), 0);
      const balanceCents = Math.max(cents(registration.totalAmount) - netPaidCents, 0);
      if (portion.amountCents > balanceCents) throw new SplitPaymentError("PAYMENT_EXCEEDS_BALANCE", registration.confirmationCode);
      return { id: registration.id, confirmationCode: registration.confirmationCode, amountCents: portion.amountCents };
    });

    const receivedAt = new Date();
    const split = await tx.splitPayment.create({
      data: {
        eventId,
        amountCents: input.amountCents,
        method: input.method,
        reference: input.reference || null,
        reason: input.reason,
        actorUserId: actor.id,
        actorNameSnapshot: actor.displayName,
        idempotencyKey: input.idempotencyKey,
        receivedAt,
      },
    });
    const correlationId = crypto.randomUUID();
    const method = input.method.toLowerCase();
    for (const registration of registrations) {
      const payment = await tx.payment.create({
        data: {
          eventId,
          registrationId: registration.id,
          splitPaymentId: split.id,
          amount: registration.amountCents / 100,
          status: "SUCCEEDED",
          method: input.method,
          externalReference: input.reference || null,
          receivedAt,
        },
      });
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId: actor.id,
          action: "MANUAL_PAYMENT_RECORDED",
          entityType: "Payment",
          entityId: payment.id,
          correlationId,
          summary: `Recorded a ${method} payment on registration ${registration.confirmationCode}, part of one shared by ${registrations.length} registrations.`,
          metadata: { amountCents: registration.amountCents, splitPaymentId: split.id },
        },
      });
      // The balance moved, so a Pay on Square link quoted against the old one must not stay payable (#327).
      await invalidateHostedCheckoutsInTransaction(tx, { registrationId: registration.id, reason: "ANOTHER_PAYMENT_RECORDED", now: receivedAt });
    }
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId: actor.id,
        action: "SPLIT_PAYMENT_RECORDED",
        entityType: "SplitPayment",
        entityId: split.id,
        correlationId,
        summary: `Recorded one ${method} payment for ${registrations.length} registrations.`,
        metadata: {
          amountCents: input.amountCents,
          unallocatedCents: unallocatedCents(input.amountCents, registrations.map((registration) => registration.amountCents)),
          reason: input.reason,
          shares: registrations.map((registration) => ({ registrationId: registration.id, amountCents: registration.amountCents })),
        },
      },
    });
    return null;
  }, () => new SplitPaymentError("PAYMENT_CONFLICT"), undefined, { timeout: 30_000, maxWait: 10_000 });

  // The money is saved by now: nothing below may turn the answer into a failure.
  let splitPayments: SplitPaymentRecord[] | null = null;
  try {
    for (const portion of portions) await flushHostedDeletionsAfterResponse({ registrationId: portion.registrationId });
    splitPayments = await listSplitPayments(eventId);
  } catch (error) {
    logError("A shared payment was saved, but the follow-up failed", error);
  }
  return { splitPayments, replayedAt: replayedAt?.toISOString() ?? null };
}

export type SplitPaymentRecord = {
  id: string;
  amountCents: number;
  unallocatedCents: number;
  method: "CASH" | "CHECK";
  reference: string;
  reason: string;
  recordedBy: string;
  receivedAt: string;
  shares: Array<{ registrationId: string; confirmationCode: string; accountHolderName: string; amountCents: number }>;
};

/** Newest first. Read whether or not the switch is on: what was received stays visible. The caller checked MANAGE_FINANCE. */
export async function listSplitPayments(eventId: string, client: Prisma.TransactionClient | PrismaClient = getPrisma()): Promise<SplitPaymentRecord[]> {
  const splits = await client.splitPayment.findMany({
    where: { eventId },
    orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
    include: {
      payments: {
        select: {
          amount: true,
          registrationId: true,
          registration: { select: { confirmationCode: true, accountHolderPerson: { select: { firstName: true, lastName: true } } } },
        },
      },
    },
  });
  return splits.map((split) => {
    const shares = split.payments.map((payment) => ({
      registrationId: payment.registrationId,
      confirmationCode: payment.registration.confirmationCode,
      accountHolderName: formatPersonName(payment.registration.accountHolderPerson),
      amountCents: cents(payment.amount),
    })).sort((a, b) => a.confirmationCode.localeCompare(b.confirmationCode));
    return {
      id: split.id,
      amountCents: split.amountCents,
      unallocatedCents: unallocatedCents(split.amountCents, shares.map((share) => share.amountCents)),
      method: split.method as "CASH" | "CHECK",
      reference: split.reference ?? "",
      reason: split.reason,
      recordedBy: split.actorNameSnapshot,
      receivedAt: split.receivedAt.toISOString(),
      shares,
    };
  });
}

/** Money received for these events that is on no registration, one row per payment that has any. For the money reports. */
export async function listUnallocatedSplitRemainders(eventIds: string[], client: Prisma.TransactionClient | PrismaClient = getPrisma()) {
  const splits = await client.splitPayment.findMany({
    where: { eventId: { in: eventIds } },
    select: { eventId: true, amountCents: true, method: true, reference: true, receivedAt: true, payments: { select: { amount: true } } },
  });
  return splits.flatMap((split) => {
    const left = unallocatedCents(split.amountCents, split.payments.map((payment) => cents(payment.amount)));
    return left > 0 ? [{ eventId: split.eventId, cents: left, method: split.method, reference: split.reference, receivedAt: split.receivedAt }] : [];
  });
}
