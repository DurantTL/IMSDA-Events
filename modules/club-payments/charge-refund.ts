import "server-only";

import { writeAuditLog } from "@/modules/audit/audit-service";
import type { ClubWebhookOutcome, ClubWebhookRefund } from "@/modules/club-payments/charge-domain";
import { addCardLedgerLine, cardRefundLedgerKey } from "@/modules/club-payments/charge-ledger";
import { internalRefundStatus } from "@/modules/payments/square-domain";
import type { getPrisma } from "@/lib/prisma";

/**
 * A refund the club made in its own Square dashboard (#2095), applied inside the club webhook's transaction.
 *
 * - **Matched through the payment, in the same account.** The refund names the payment it came out of. That payment must be
 *   the one a SUCCEEDED attempt of a club charge recorded, and the account the event came from must be the account that
 *   attempt was made against and the connection's own, with the same location and currency. A refund in club A's account
 *   can therefore never reach club B's charge.
 * - **Only completed refunds count**, once each: the provider's refund id is unique, so the created and updated events of one
 *   refund (and a repeat of either) add it once. The charge row is locked while the total moves.
 * - **Never more than was paid.** A refund that would take the total past what the payer paid is kept out of the total and
 *   raised to staff.
 * - The refund is a money-out line in the club's ledger when the club has the ledger on.
 */

type Tx = Parameters<Parameters<ReturnType<typeof getPrisma>["$transaction"]>[0]>[0];

export type ClubRefundResult = { outcome: ClubWebhookOutcome; attemptId: string | null; review: string | null };

export async function applyClubRefund(
  tx: Tx,
  event: { merchantId: string | null; occurredAt: Date },
  refund: ClubWebhookRefund,
  now: Date,
): Promise<ClubRefundResult> {
  if (!event.merchantId) return { outcome: "UNMATCHED", attemptId: null, review: null };
  const attempt = await tx.clubCardPaymentAttempt.findUnique({
    where: { providerPaymentId: refund.paymentId },
    select: {
      id: true,
      organizationId: true,
      chargeId: true,
      status: true,
      amountCents: true,
      currency: true,
      providerAccountId: true,
      providerLocationId: true,
      connection: { select: { providerAccountId: true } },
    },
  });
  if (!attempt || attempt.status !== "SUCCEEDED") return { outcome: "UNMATCHED", attemptId: attempt?.id ?? null, review: null };
  if (event.merchantId !== attempt.providerAccountId || event.merchantId !== attempt.connection.providerAccountId) {
    return { outcome: "MERCHANT_MISMATCH", attemptId: attempt.id, review: null };
  }
  const completed = internalRefundStatus(refund.status) === "SUCCEEDED";
  if ((refund.locationId && refund.locationId !== attempt.providerLocationId) || refund.currency !== attempt.currency) {
    return { outcome: "AMOUNT_MISMATCH", attemptId: attempt.id, review: completed ? "REFUND_MISMATCH" : null };
  }
  if (!completed) return { outcome: "REFUND_NOT_COMPLETED", attemptId: attempt.id, review: null };
  if (refund.amountCents <= 0) return { outcome: "AMOUNT_MISMATCH", attemptId: attempt.id, review: "REFUND_MISMATCH" };

  await tx.$queryRaw`SELECT "id" FROM "ClubCharge" WHERE "id" = ${attempt.chargeId} FOR UPDATE`;
  const charge = await tx.clubCharge.findUnique({
    where: { id: attempt.chargeId },
    select: { id: true, organizationId: true, description: true, paidCents: true, refundedCents: true },
  });
  if (!charge || charge.organizationId !== attempt.organizationId) return { outcome: "UNMATCHED", attemptId: attempt.id, review: null };

  // The same refund seen again, from its other event or a repeat, is already in the total.
  const known = await tx.clubChargeRefund.findUnique({ where: { providerRefundId: refund.id }, select: { id: true } });
  if (known) return { outcome: "ALREADY_APPLIED", attemptId: attempt.id, review: null };

  const paidCents = charge.paidCents ?? attempt.amountCents;
  if (charge.refundedCents + refund.amountCents > paidCents) {
    return { outcome: "REFUND_EXCEEDS_PAYMENT", attemptId: attempt.id, review: "REFUND_EXCEEDS_PAYMENT" };
  }

  const refundedAt = refund.updatedAt ?? event.occurredAt ?? now;
  const row = await tx.clubChargeRefund.create({
    data: {
      organizationId: charge.organizationId,
      chargeId: charge.id,
      attemptId: attempt.id,
      providerRefundId: refund.id,
      providerPaymentId: refund.paymentId,
      amountCents: refund.amountCents,
      currency: refund.currency,
      refundedAt,
    },
    select: { id: true },
  });
  await tx.clubCharge.update({
    where: { id: charge.id },
    data: { refundedCents: charge.refundedCents + refund.amountCents, lastRefundedAt: refundedAt, paidCents },
    select: { id: true },
  });
  await addCardLedgerLine(tx, {
    kind: "EXPENSE",
    key: cardRefundLedgerKey(row.id),
    organizationId: charge.organizationId,
    amountCents: refund.amountCents,
    description: `Card refund: ${charge.description}`,
    at: refundedAt,
  });
  await writeAuditLog({
    action: "CLUB_CARD_REFUND_RECORDED",
    entityType: "ClubCharge",
    entityId: charge.id,
    summary: "A club charge was refunded by card.",
    // Ids and amounts only: no payer address, no description.
    metadata: { organizationId: charge.organizationId, chargeId: charge.id, attemptId: attempt.id, refundId: row.id, amountCents: refund.amountCents, refundedTotalCents: charge.refundedCents + refund.amountCents },
  }, tx);
  return { outcome: "REFUND_APPLIED", attemptId: attempt.id, review: null };
}
