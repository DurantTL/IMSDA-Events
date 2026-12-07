import "server-only";

import type { ClubCardPaymentResult, ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { isUncertainStatus, STRIPE_API_URL, stripeRecord, stripeRequest, type StripeFetcher, type StripeResponse } from "@/modules/club-payments/stripe-api";
import { getStripeConnectConfiguration, type StripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import { parseStripeCheckoutSession, stripeSessionPayment } from "@/modules/club-payments/stripe-club-webhook";
import { SquareAdapterError } from "@/modules/payments/square-http";

/**
 * The one place a club's Stripe payment is created (#2096), behind the same interface as Square's so the pay route and the
 * settle-by-lookup code do not care which company it is. The payment is a Stripe Checkout Session, a page Stripe hosts, so
 * a card number never touches this site. It is a DIRECT charge on the church's own account (`Stripe-Account`, made with
 * the platform's key) and takes no platform fee: the church pays Stripe's fees itself and the conference takes no cut.
 *
 * Creating the session is not paying: the payer is sent to `checkoutUrl`, and only the signed webhook marks a charge paid.
 * The payer's address is not sent to Stripe (so a reopened checkout is never pre-filled with someone else's address); it is
 * kept on our side for the receipt. The session id is the payment's id until the payment intent exists. Stripe's own error text is not returned.
 *
 * It reuses `SquareAdapterError` only for its retry flag, which the pay route reads: retryable means "may have gone
 * through, repeat the same request".
 */
const SESSION_MINUTES = 31;
const CHECKOUT_HOST = "https://checkout.stripe.com/";

function uncertain(message: string) {
  return new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", message, true);
}

function failureFor(response: StripeResponse, message: string) {
  const retryable = isUncertainStatus(response.status);
  return new SquareAdapterError(retryable ? "SQUARE_REQUEST_UNCERTAIN" : "SQUARE_REQUEST_REJECTED", message, retryable, response.errorCode);
}

function resultFrom(body: Record<string, unknown>, accountId: string): ClubCardPaymentResult {
  let session;
  try {
    session = parseStripeCheckoutSession(body);
  } catch {
    throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Stripe returned an incomplete checkout response.", true);
  }
  const payment = stripeSessionPayment(session, accountId);
  const url = typeof session.url === "string" && session.url.startsWith(CHECKOUT_HOST) ? session.url : null;
  return {
    id: session.id,
    status: payment.status,
    amountCents: payment.amountCents,
    currency: payment.currency,
    locationId: accountId,
    referenceId: payment.referenceId,
    paymentIntentId: payment.id === session.id ? null : payment.id,
    checkoutUrl: payment.status === "OPEN" ? url : null,
  };
}

export function createStripeClubCardProcessor(options: { fetcher?: StripeFetcher; configuration?: StripeConnectConfiguration; now?: () => Date } = {}): ClubCardProcessor {
  const fetcher = options.fetcher ?? fetch;
  const config = () => options.configuration ?? getStripeConnectConfiguration();
  const clock = options.now ?? (() => new Date());
  return {
    async createPayment(request) {
      const configuration = config();
      if (!configuration.configured || !request.accountId || !request.returnPath) {
        throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "Stripe payments are not set up.", false);
      }
      const returnUrl = new URL(request.returnPath, configuration.appBaseUrl).toString();
      let response: StripeResponse;
      try {
        response = await stripeRequest(fetcher, {
          url: `${STRIPE_API_URL}/v1/checkout/sessions`,
          method: "POST",
          secretKey: configuration.secretKey,
          stripeAccount: request.accountId,
          idempotencyKey: request.idempotencyKey,
          form: {
            mode: "payment",
            payment_method_types: ["card"],
            client_reference_id: request.referenceId,
            line_items: [{
              quantity: 1,
              price_data: { currency: "usd", unit_amount: request.amountCents, product_data: { name: request.note.slice(0, 250) } },
            }],
            payment_intent_data: { description: request.note.slice(0, 500), metadata: { attempt_id: request.referenceId } },
            metadata: { attempt_id: request.referenceId },
            success_url: `${returnUrl}?stripe=paid`,
            cancel_url: `${returnUrl}?stripe=canceled`,
            expires_at: Math.floor(clock().getTime() / 1000) + SESSION_MINUTES * 60,
          },
        });
      } catch {
        throw uncertain("Stripe did not confirm the checkout request. It is safe to retry.");
      }
      if (!response.ok) throw failureFor(response, "Stripe could not start this payment.");
      const result = resultFrom(response.body, request.accountId);
      if (!result.checkoutUrl) throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Stripe returned no checkout address.", true);
      return result;
    },

    async getPayment(request) {
      const configuration = config();
      if (!configuration.configured || !request.accountId) {
        throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "Stripe payments are not set up.", false);
      }
      let response: StripeResponse;
      try {
        response = await stripeRequest(fetcher, {
          url: `${STRIPE_API_URL}/v1/checkout/sessions/${encodeURIComponent(request.paymentId)}`,
          method: "GET",
          secretKey: configuration.secretKey,
          stripeAccount: request.accountId,
        });
      } catch {
        throw uncertain("Stripe did not answer the checkout lookup.");
      }
      if (!response.ok) throw failureFor(response, "Stripe could not return this checkout.");
      return resultFrom(stripeRecord(response.body), request.accountId);
    },

    async expirePayment(request) {
      const configuration = config();
      if (!configuration.configured || !request.accountId || !request.paymentId.startsWith("cs_")) return;
      try {
        await stripeRequest(fetcher, {
          url: `${STRIPE_API_URL}/v1/checkout/sessions/${encodeURIComponent(request.paymentId)}/expire`,
          method: "POST",
          secretKey: configuration.secretKey,
          stripeAccount: request.accountId,
        });
      } catch {
        // Best effort: the session ends by itself within its short window.
      }
    },
  };
}
