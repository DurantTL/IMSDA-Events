import "server-only";

import { getPrisma } from "@/lib/prisma";
import { getClubCardProcessor, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";

/**
 * Ends the Stripe checkouts of a connection that is paused or disconnected (#2096), so a payer who still has the Stripe page
 * open cannot finish paying into an account the conference has switched off. Best effort and never throws: Stripe's own
 * `checkout.session.expired` event then closes the attempt the usual way, and a checkout that could not be ended still stops
 * by itself within its 31 minute window (`docs/CLUB-CARD-PAYMENTS.md`).
 */
export async function expireOpenStripeCheckouts(connectionId: string, deps: { processor?: ClubCardProcessor | null } = {}): Promise<number> {
  try {
    const processor = deps.processor === undefined ? getClubCardProcessor("STRIPE") : deps.processor;
    if (!processor?.expirePayment) return 0;
    const open = await getPrisma().clubCardPaymentAttempt.findMany({
      where: { connectionId, provider: "STRIPE", status: "PROCESSING", providerPaymentId: { startsWith: "cs_" } },
      select: { providerPaymentId: true, providerAccountId: true },
      take: 50,
    });
    let asked = 0;
    for (const attempt of open) {
      if (!attempt.providerPaymentId) continue;
      await processor.expirePayment({ paymentId: attempt.providerPaymentId, accountId: attempt.providerAccountId }).catch(() => undefined);
      asked += 1;
    }
    return asked;
  } catch {
    return 0;
  }
}
