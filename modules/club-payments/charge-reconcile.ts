import "server-only";

import { createHash } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { getClubCardProcessor, type ClubCardPaymentResult, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { alertClubPaymentNeedsReview } from "@/modules/club-payments/charge-alerts";
import { STALE_ATTEMPT_MS } from "@/modules/club-payments/charge-domain";
import { processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { openAccessToken } from "@/modules/club-payments/token-store";

/**
 * Settles a card payment whose signed confirmation never arrived (#2094). An attempt that Square accepted (it has a payment
 * id) but that is still waiting an hour later is looked up at Square by that id, with the club's own token, and the answer is
 * applied through the same code the webhook uses, so merchant, location, amount and currency are checked exactly the same
 * way and a payment is counted once. If Square cannot be reached, nothing changes and the next visit tries again.
 */
const BATCH = 5;

/**
 * Applies a payment the provider just told us about by lookup, through the same code the webhook uses. Returns whether it
 * settled the attempt (paid, or failed and the charge freed). The event id is made from the attempt and the status, so
 * asking twice is a no-op.
 */
export async function applyLookedUpPayment(
  attempt: { id: string; providerAccountId: string },
  payment: ClubCardPaymentResult,
  now: Date,
): Promise<boolean> {
  const eventId = `reconcile:${attempt.id}:${payment.status}`;
  const result = await processClubCardWebhook({
    eventId,
    eventType: "payment.reconciled",
    merchantId: attempt.providerAccountId,
    occurredAt: now,
    payment: {
      // Stripe: the payment intent is the payment's id once it exists, and the checkout session it was found by is its alias.
      id: payment.paymentIntentId ?? payment.id,
      status: payment.status,
      amountCents: payment.amountCents,
      currency: payment.currency,
      locationId: payment.locationId,
      referenceId: payment.referenceId,
      alsoKnownAs: [payment.id],
    },
    refund: null,
  }, createHash("sha256").update(eventId).digest("hex"), now);
  if (result.review) await alertClubPaymentNeedsReview(result.review);
  return result.outcome === "APPLIED" || result.outcome === "FAILED_PAYMENT";
}

export async function reconcileStaleClubAttempts(
  scope: { chargeId?: string; organizationId?: string },
  deps: { processor?: ClubCardProcessor | null; now?: Date } = {},
): Promise<number> {
  const now = deps.now ?? new Date();
  const prisma = getPrisma();
  let applied = 0;
  try {
    const stale = await prisma.clubCardPaymentAttempt.findMany({
      where: {
        ...(scope.chargeId ? { chargeId: scope.chargeId } : {}),
        ...(scope.organizationId ? { organizationId: scope.organizationId } : {}),
        status: "PROCESSING",
        activeChargeKey: { not: null },
        providerPaymentId: { not: null },
        createdAt: { lt: new Date(now.getTime() - STALE_ATTEMPT_MS) },
      },
      orderBy: { createdAt: "asc" },
      take: BATCH,
      select: { id: true, connectionId: true, providerAccountId: true, providerPaymentId: true },
    });
    for (const attempt of stale) {
      try {
        const connection = await prisma.clubPaymentConnection.findUnique({
          where: { id: attempt.connectionId },
          select: { provider: true, providerAccountId: true, sealedAccessToken: true },
        });
        if (!connection?.sealedAccessToken || !attempt.providerPaymentId || connection.providerAccountId !== attempt.providerAccountId) continue;
        const processor = deps.processor === undefined ? getClubCardProcessor(connection.provider) : deps.processor;
        if (!processor) continue;
        const payment = await processor.getPayment({ accessToken: openAccessToken(attempt.connectionId, connection.sealedAccessToken), paymentId: attempt.providerPaymentId, ...(connection.provider === "STRIPE" ? { accountId: attempt.providerAccountId } : {}) });
        if (payment.id !== attempt.providerPaymentId || payment.referenceId !== attempt.id) continue;
        if (await applyLookedUpPayment(attempt, payment, now)) applied += 1;
      } catch (error) {
        // Square unreachable or unsure: leave the attempt as it is.
        logWarn("A club card payment could not be settled by lookup", { attemptId: attempt.id, reason: error instanceof Error ? error.name : "UNKNOWN" });
      }
    }
  } catch (error) {
    logWarn("Looking for club card payments to settle failed", { reason: error instanceof Error ? error.name : "UNKNOWN" });
  }
  return applied;
}
