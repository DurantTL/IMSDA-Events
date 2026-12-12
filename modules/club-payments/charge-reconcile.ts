import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { STALE_ATTEMPT_MS } from "@/modules/club-payments/charge-domain";
import { capturePayPalOrder } from "@/modules/club-payments/paypal-capture";
import { applyLookedUpPayment } from "@/modules/club-payments/charge-lookup-apply";
import { openAccessToken } from "@/modules/club-payments/token-store";

export { applyLookedUpPayment };

/**
 * Settles a card payment whose signed confirmation never arrived (#2094). An attempt that Square accepted (it has a payment
 * id) but that is still waiting an hour later is looked up at Square by that id, with the club's own token, and the answer is
 * applied through the same code the webhook uses, so merchant, location, amount and currency are checked exactly the same
 * way and a payment is counted once. If Square cannot be reached, nothing changes and the next visit tries again.
 */
const BATCH = 5;
/** A PayPal order that nobody approved can no longer be approved after a few hours (PayPal's own window is three), so it is closed after four. */
const PAYPAL_ORDER_LIFETIME_MS = 4 * 60 * 60 * 1000;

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
      select: { id: true, connectionId: true, providerAccountId: true, providerPaymentId: true, createdAt: true },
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
        const payment = await processor.getPayment({ accessToken: openAccessToken(attempt.connectionId, connection.sealedAccessToken), paymentId: attempt.providerPaymentId, ...(connection.provider !== "SQUARE" ? { accountId: attempt.providerAccountId } : {}) });
        if (payment.id !== attempt.providerPaymentId || payment.referenceId !== attempt.id) continue;
        if (connection.provider === "PAYPAL") {
          // An approved order that was never captured is captured now. An order nobody approved ends with PayPal's own window.
          if (payment.status === "APPROVED") {
            if ((await capturePayPalOrder({ attemptId: attempt.id, orderId: attempt.providerPaymentId }, { processor: deps.processor, now })) === "PAID") applied += 1;
            continue;
          }
          if (payment.status === "OPEN") {
            if (now.getTime() - attempt.createdAt.getTime() > PAYPAL_ORDER_LIFETIME_MS && await applyLookedUpPayment(attempt, { ...payment, status: "CANCELED" }, now)) applied += 1;
            continue;
          }
        }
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
