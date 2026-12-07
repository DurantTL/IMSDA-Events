import "server-only";

import { createHash } from "node:crypto";
import type { ClubCardPaymentResult } from "@/modules/club-payments/card-adapter";
import { alertClubPaymentNeedsReview } from "@/modules/club-payments/charge-alerts";
import { processClubCardWebhook } from "@/modules/club-payments/charge-webhook";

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
      // A capture looked up on its own may not repeat the attempt's reference; the attempt was found by its stored payment id.
      referenceId: payment.referenceId ?? attempt.id,
      alsoKnownAs: [payment.id],
    },
    refund: null,
  }, createHash("sha256").update(eventId).digest("hex"), now);
  if (result.review) await alertClubPaymentNeedsReview(result.review);
  return result.outcome === "APPLIED" || result.outcome === "FAILED_PAYMENT";
}
