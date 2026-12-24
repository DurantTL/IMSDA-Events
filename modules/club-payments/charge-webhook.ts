import "server-only";

import { randomUUID } from "node:crypto";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { autopayReceiptLines } from "@/modules/club-payments/autopay-email";
import { autopayStopUrl } from "@/modules/club-payments/autopay-link";
import { applyClubRefund } from "@/modules/club-payments/charge-refund";
import { addCardLedgerLine, cardPaymentLedgerKey } from "@/modules/club-payments/charge-ledger";
import { CLUB_CHARGE_RECEIPT_TEMPLATE_KEY, clubChargeReceiptEmail } from "@/modules/club-payments/charge-email";
import type { ClubWebhookOutcome, ParsedClubWebhook } from "@/modules/club-payments/charge-domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { internalPaymentState, internalRefundStatus } from "@/modules/payments/square-domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * The signed club-account webhook (#2094). The route has already checked the signature; this decides what the event means.
 *
 * - **The account decides the club.** The payment is matched to an attempt by the reference we sent Square (the attempt's
 *   own id), and it counts only if the account the event came from (`merchant_id`) is the account the attempt was made
 *   against AND the account of the connection that attempt used, with the same location, amount and currency. A payment that
 *   landed in club A's account can therefore never mark club B's charge paid.
 * - **Each Square event is handled once.** The event id is recorded in the same transaction as its effect, so a repeat is a
 *   no-op, and a failed transaction records nothing, so Square's retry is handled in full.
 * - **Nothing counts twice.** Status moves only forward and the attempt row is locked while it moves. A second payment
 *   for a charge that is already paid, or for a cancelled one, is kept as evidence and raised to staff, never applied.
 * - Refunds made in the club's own Square dashboard (#2095) are applied by `charge-refund`, in this same transaction with the
 *   same event record. A payment counted here also becomes a money-in line in the club's ledger when it has one (`charge-ledger`).
 */

export type ClubWebhookResult = {
  outcome: ClubWebhookOutcome;
  receiptMessageId: string | null;
  review: { attemptId: string; reason: string } | null;
  /** The attempt a payment was just counted for, so a card the payer asked to keep can be saved (#2366). */
  paidAttemptId?: string;
};

/**
 * Thrown (Stripe and PayPal only) when a refund names a payment that no attempt knows yet while a checkout or order of the same account is still
 * waiting for its paid event. The transaction is rolled back, so the event is not recorded, and the route answers with a
 * retryable error: the provider sends the refund again after the payment has been applied.
 */
const REFUND_CANDIDATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const REFUND_HOLD_BACK_MS = 72 * 60 * 60 * 1000;

export class ClubRefundAwaitingPaymentError extends Error {
  constructor(public readonly refundId: string, public readonly completed: boolean, public readonly occurredAt: Date) {
    super("A refund arrived before its payment was applied.");
    this.name = "ClubRefundAwaitingPaymentError";
  }
}

export async function processClubCardWebhook(
  event: ParsedClubWebhook,
  payloadHash: string,
  now = new Date(),
  options: { retryRefundBeforePayment?: boolean | "STRIPE" | "PAYPAL" } = {},
): Promise<ClubWebhookResult> {
  const prisma = getPrisma();
  const branding = await loadBranding();
  return prisma.$transaction(async (tx) => {
    const payment = event.payment;
    const claimed = await tx.clubCardWebhookEvent.createMany({
      data: [{
        providerEventId: event.eventId,
        eventType: event.eventType,
        merchantId: event.merchantId,
        objectId: payment?.id ?? event.refund?.id ?? null,
        outcome: "PENDING",
        payloadHash,
        occurredAt: event.occurredAt,
      }],
      skipDuplicates: true,
    });
    if (claimed.count === 0) return { outcome: "ALREADY_APPLIED" as const, receiptMessageId: null, review: null };

    const finish = async (outcome: ClubWebhookOutcome, attemptId: string | null, receiptMessageId: string | null = null, review: string | null = null): Promise<ClubWebhookResult> => {
      await tx.clubCardWebhookEvent.update({ where: { providerEventId: event.eventId }, data: { outcome, attemptId }, select: { id: true } });
      return { outcome, receiptMessageId, review: review && attemptId ? { attemptId, reason: review } : null, ...(outcome === "APPLIED" && attemptId ? { paidAttemptId: attemptId } : {}) };
    };

    if (event.refund) {
      const refunded = await applyClubRefund(tx, event, event.refund, now);
      if (options.retryRefundBeforePayment && refunded.outcome === "UNMATCHED" && refunded.attemptId === null && event.merchantId) {
        // The payment id is not known yet: Stripe knows an attempt only by its checkout session, and PayPal only by its order,
        // until the paid event arrives. The refund is held back only when an attempt could actually be the payment it came out of: one on this connected
        // account (still connected), of the same currency and at least the refunded amount, started within a day before the
        // refund and not after it. Any other refund is a payment that was never ours and stays a quiet ignore.
        const completed = internalRefundStatus(event.refund.status) === "SUCCEEDED";
        const holdBackProvider = options.retryRefundBeforePayment === "PAYPAL" ? "PAYPAL" : "STRIPE";
        const waiting = await tx.clubCardPaymentAttempt.findFirst({
          where: {
            provider: holdBackProvider,
            providerAccountId: event.merchantId,
            status: "PROCESSING",
            providerPaymentId: holdBackProvider === "PAYPAL" ? { not: null } : { startsWith: "cs_" },
            currency: event.refund.currency,
            amountCents: { gte: event.refund.amountCents },
            createdAt: { gte: new Date(event.occurredAt.getTime() - REFUND_CANDIDATE_WINDOW_MS), lte: event.occurredAt },
            connection: { status: { not: "DISCONNECTED" }, providerAccountId: event.merchantId },
          },
          select: { id: true },
        });
        if (waiting) {
          // The provider retries for days. Past three days the refund is recorded as unmatched, and a completed one goes to staff.
          if (now.getTime() - event.occurredAt.getTime() > REFUND_HOLD_BACK_MS) {
            await tx.clubCardWebhookEvent.update({ where: { providerEventId: event.eventId }, data: { outcome: "UNMATCHED", attemptId: null }, select: { id: true } });
            return { outcome: "UNMATCHED" as const, receiptMessageId: null, review: completed ? { attemptId: waiting.id, reason: "REFUND_BEFORE_PAYMENT" } : null };
          }
          throw new ClubRefundAwaitingPaymentError(event.refund.id, completed, event.occurredAt);
        }
      }
      return finish(refunded.outcome, refunded.attemptId, null, refunded.review);
    }
    if (!payment) return finish("IGNORED", null);
    if (!payment.referenceId || !event.merchantId) return finish("UNMATCHED", null);

    await tx.$queryRaw`SELECT "id" FROM "ClubCardPaymentAttempt" WHERE "id" = ${payment.referenceId} FOR UPDATE`;
    const attempt = await tx.clubCardPaymentAttempt.findUnique({
      where: { id: payment.referenceId },
      select: {
        id: true,
        organizationId: true,
        chargeId: true,
        status: true,
        amountCents: true,
        surchargeCents: true,
        currency: true,
        payerEmail: true,
        providerAccountId: true,
        providerLocationId: true,
        providerPaymentId: true,
        autopayId: true,
        connection: { select: { providerAccountId: true } },
      },
    });
    if (!attempt) return finish("UNMATCHED", null);
    // The account the money landed in must be the one this attempt was made against, and the connection's own.
    if (event.merchantId !== attempt.providerAccountId || event.merchantId !== attempt.connection.providerAccountId) {
      return finish("MERCHANT_MISMATCH", attempt.id);
    }
    // The attempt may know the payment by an alias (Stripe: the checkout session, until the payment intent exists).
    if (attempt.providerPaymentId && attempt.providerPaymentId !== payment.id && !payment.alsoKnownAs?.includes(attempt.providerPaymentId)) return finish("UNMATCHED", attempt.id);
    if ((payment.locationId && payment.locationId !== attempt.providerLocationId) || payment.currency !== attempt.currency || payment.amountCents !== attempt.amountCents) {
      return finish("AMOUNT_MISMATCH", attempt.id, null, payment.status === "COMPLETED" ? "AMOUNT_MISMATCH" : null);
    }

    const state = internalPaymentState(payment.status);
    if (attempt.status === "SUCCEEDED") {
      // Already paid and counted. A late or repeated update never changes it.
      return finish("ALREADY_APPLIED", attempt.id);
    }

    if (state.attemptStatus !== "SUCCEEDED") {
      if (!state.terminal) {
        await tx.clubCardPaymentAttempt.updateMany({
          where: { id: attempt.id, status: "PROCESSING" },
          data: { providerPaymentId: payment.id, providerStatus: payment.status, providerStatusAt: now },
        });
        return finish("PROGRESS", attempt.id);
      }
      // A failed or cancelled payment frees the charge for a new try. It never undoes a payment that was counted.
      await tx.clubCardPaymentAttempt.updateMany({
        where: { id: attempt.id, status: "PROCESSING" },
        data: { status: state.attemptStatus === "FAILED" ? ("FAILED" as const) : ("CANCELED" as const), activeChargeKey: null, providerPaymentId: payment.id, providerStatus: payment.status, providerStatusAt: now, failureCode: payment.status, failureMessage: "The provider did not complete the payment.", completedAt: now, payerEmail: null },
      });
      return finish("FAILED_PAYMENT", attempt.id);
    }

    // COMPLETED: the money is in the club's account. Lock the charge and count it once.
    await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${attempt.chargeId} FOR UPDATE`;
    const charge = await tx.clubCharge.findUnique({
      where: { id: attempt.chargeId },
      select: { id: true, organizationId: true, status: true, description: true, amountCents: true, organization: { select: { name: true } }, plan: { select: { autopayOffered: true } } },
    });
    if (!charge || charge.organizationId !== attempt.organizationId) return finish("UNMATCHED", attempt.id);
    // Money was taken whatever happens next, so the attempt is recorded as succeeded and no longer blocks the charge.
    const succeeded = {
      status: "SUCCEEDED" as const,
      activeChargeKey: null,
      providerPaymentId: payment.id,
      providerStatus: payment.status,
      providerStatusAt: now,
      completedAt: now,
    };
    if (charge.status !== "OPEN") {
      const reason = charge.status === "PAID" ? "DUPLICATE_PAYMENT" : "CHARGE_CANCELLED";
      await tx.clubCardPaymentAttempt.update({ where: { id: attempt.id }, data: { ...succeeded, failureCode: `NEEDS_REVIEW_${reason}`, failureMessage: "Money was taken for a charge that could not accept it. Staff must look at it in the club's payment account.", payerEmail: null }, select: { id: true } });
      return finish(reason, attempt.id, null, reason);
    }
    // A permission to charge is only ever turned on for the person who paid with it (#2366).
    if (charge.plan?.autopayOffered) {
      const consent = await tx.clubAutopay.findUnique({ where: { setupAttemptId: attempt.id }, select: { id: true, payerEmail: true } });
      if (consent?.payerEmail && consent.payerEmail.toLowerCase() !== attempt.payerEmail?.toLowerCase()) {
        await tx.clubAutopay.updateMany({ where: { id: consent.id, status: "PENDING" }, data: { status: "FAILED", livePlanKey: null, payerEmail: null, stopReason: "PAYMENT_FAILED" } });
      }
    }
    // The stop lines are an extra: nothing about them may undo recording the payment.
    let stopLines = "";
    if (attempt.autopayId) {
      try {
        const autopay = await tx.clubAutopay.findUnique({ where: { id: attempt.autopayId }, select: { id: true, linkVersion: true } });
        if (autopay) stopLines = `\n\n${autopayReceiptLines(autopayStopUrl(autopay)).join("\n")}`;
      } catch (error) {
        logError("The stop link for an automatic charge receipt could not be made", error, { attemptId: attempt.id });
      }
    }
    let receiptMessageId: string | null = null;
    if (attempt.payerEmail && isAccountEmailConfigured()) {
      const sender = getAccountEmailSender(branding);
      const content = clubChargeReceiptEmail({
        clubName: charge.organization.name,
        description: charge.description,
        amountCents: attempt.amountCents - attempt.surchargeCents,
        surchargeCents: attempt.surchargeCents,
        paidOn: formatInConferenceTime(now, { month: "long", day: "numeric", year: "numeric" }),
        productName: branding.productName,
      });
      const message = await tx.messageOutbox.create({
        data: {
          eventId: null,
          templateKey: CLUB_CHARGE_RECEIPT_TEMPLATE_KEY,
          recipientKind: "ACCOUNT",
          recipientEmail: attempt.payerEmail,
          recipientName: null,
          senderNameSnapshot: charge.organization.name.slice(0, 120),
          senderEmailSnapshot: sender.address,
          replyToEmailSnapshot: sender.replyTo,
          subjectSnapshot: content.subject,
          // An automatic charge's receipt carries the link that stops the later ones (#2366).
          bodyTextSnapshot: `${content.bodyText}${stopLines}`,
          metadata: { trigger: CLUB_CHARGE_RECEIPT_TEMPLATE_KEY, accountEmail: true, realDelivery: true, organizationId: charge.organizationId, clubChargeId: charge.id },
          idempotencyKey: `club-charge-receipt:${attempt.id}`,
          correlationId: randomUUID(),
          status: "PENDING",
        },
        select: { id: true },
      });
      receiptMessageId = message.id;
    }
    await tx.clubCardPaymentAttempt.update({ where: { id: attempt.id }, data: { ...succeeded, failureCode: null, failureMessage: null, receiptMessageId, payerEmail: null }, select: { id: true } });
    await tx.clubCharge.update({ where: { id: charge.id }, data: { status: "PAID", paidAt: now, paidCents: attempt.amountCents, paidByAttemptId: attempt.id }, select: { id: true } });
    await addCardLedgerLine(tx, {
      kind: "INCOME",
      key: cardPaymentLedgerKey(attempt.id),
      organizationId: charge.organizationId,
      amountCents: attempt.amountCents,
      description: `Card payment: ${charge.description}`,
      at: now,
    });
    await writeAuditLog({
      action: "CLUB_CARD_PAYMENT_SUCCEEDED",
      entityType: "ClubCharge",
      entityId: charge.id,
      summary: "A club charge was paid by card.",
      // Ids and amounts only: no payer address, no description.
      metadata: { organizationId: charge.organizationId, chargeId: charge.id, attemptId: attempt.id, amountCents: attempt.amountCents - attempt.surchargeCents, surchargeCents: attempt.surchargeCents },
    }, tx);
    return finish("APPLIED", attempt.id, receiptMessageId);
  }, { timeout: 30_000, maxWait: 10_000 });
}
