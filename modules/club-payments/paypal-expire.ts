import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * Ends the open PayPal orders of a connection that is paused or disconnected (#2102). PayPal has no call that cancels an
 * order, but an order only moves money when this site captures it, and `capturePayPalOrder` refuses a connection that is no
 * longer approved. So the attempts that are still waiting for the payer (or for the capture) are closed here, which frees
 * their charges and means a payer who still has PayPal's page open cannot finish paying into an account the conference
 * has switched off. A capture already in flight can still complete: the paid webhook then counts it as it counts any
 * payment (it is never lost). Best effort and never throws.
 */
export async function closeOpenPayPalOrders(connectionId: string, now = new Date()): Promise<number> {
  try {
    const closed = await getPrisma().clubCardPaymentAttempt.updateMany({
      where: { connectionId, provider: "PAYPAL", status: "PROCESSING", providerStatus: { in: ["OPEN", "APPROVED"] } },
      data: { status: "CANCELED", activeChargeKey: null, failureCode: "CONNECTION_UNAVAILABLE", failureMessage: "The club's PayPal connection was switched off before the payment was taken.", completedAt: now, payerEmail: null },
    });
    return closed.count;
  } catch {
    return 0;
  }
}
