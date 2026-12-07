import "server-only";

import { createHash } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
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
        const payment = await processor.getPayment({ accessToken: openAccessToken(attempt.connectionId, connection.sealedAccessToken), paymentId: attempt.providerPaymentId });
        if (payment.id !== attempt.providerPaymentId || payment.referenceId !== attempt.id) continue;
        const eventId = `reconcile:${attempt.id}:${payment.status}`;
        const result = await processClubCardWebhook({
          eventId,
          eventType: "payment.reconciled",
          merchantId: attempt.providerAccountId,
          occurredAt: now,
          payment: { id: payment.id, status: payment.status, amountCents: payment.amountCents, currency: payment.currency, locationId: payment.locationId, referenceId: payment.referenceId },
          refund: null,
        }, createHash("sha256").update(eventId).digest("hex"), now);
        if (result.outcome === "APPLIED" || result.outcome === "FAILED_PAYMENT") applied += 1;
        if (result.review) await alertClubPaymentNeedsReview(result.review);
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
