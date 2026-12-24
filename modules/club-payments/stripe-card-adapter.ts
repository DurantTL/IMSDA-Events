import "server-only";

import { cardLabel } from "@/modules/club-payments/autopay-domain";
import type { ClubCardPaymentResult, ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { isUncertainStatus, STRIPE_API_URL, stripeRecord, stripeRequest, stripeText, type StripeFetcher, type StripeResponse } from "@/modules/club-payments/stripe-api";
import { getStripeConnectConfiguration, type StripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import { parseStripeCheckoutSession, stripeIntentStatus, stripeSessionPayment } from "@/modules/club-payments/stripe-club-webhook";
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

/** A payment intent made off session (#2366) as the shared payment shape. */
function intentResult(body: Record<string, unknown>, accountId: string): ClubCardPaymentResult {
  const id = stripeText(body.id);
  const amount = body.amount;
  const currency = stripeText(body.currency);
  if (!id || typeof amount !== "number" || !currency) throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Stripe returned an incomplete payment.", true);
  return {
    id,
    status: stripeIntentStatus(stripeText(body.status)),
    amountCents: amount,
    currency: currency.toUpperCase(),
    locationId: accountId,
    referenceId: stripeText(stripeRecord(body.metadata).attempt_id),
    paymentIntentId: id,
    checkoutUrl: null,
  };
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
    async saveCard(request) {
      const configuration = config();
      if (!configuration.configured) throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "Stripe payments are not set up.", true);
      let response: StripeResponse;
      try {
        response = await stripeRequest(fetcher, {
          url: `${STRIPE_API_URL}/v1/payment_intents/${encodeURIComponent(request.paymentId)}?expand[]=payment_method`,
          method: "GET",
          secretKey: configuration.secretKey,
          stripeAccount: request.accountId,
        });
      } catch {
        throw uncertain("Stripe did not answer the payment lookup.");
      }
      if (!response.ok) throw failureFor(response, "Stripe could not return this payment.");
      const method = stripeRecord(response.body.payment_method);
      const card = stripeRecord(method.card);
      const customerId = stripeText(response.body.customer);
      const cardId = stripeText(method.id);
      if (!customerId || !cardId) throw new SquareAdapterError("SQUARE_REQUEST_REJECTED", "Stripe kept no card for this payment.", false);
      return { customerId, cardId, label: cardLabel(stripeText(card.brand), stripeText(card.last4)) };
    },

    async chargeSaved(request) {
      const configuration = config();
      if (!configuration.configured) return { kind: "UNKNOWN" };
      let response: StripeResponse;
      try {
        response = await stripeRequest(fetcher, {
          url: `${STRIPE_API_URL}/v1/payment_intents`,
          method: "POST",
          secretKey: configuration.secretKey,
          stripeAccount: request.accountId,
          idempotencyKey: request.idempotencyKey,
          form: {
            amount: request.amountCents,
            currency: "usd",
            customer: request.customerId,
            payment_method: request.cardId,
            payment_method_types: ["card"],
            off_session: true,
            confirm: true,
            description: request.note.slice(0, 500),
            metadata: { attempt_id: request.referenceId, autopay: "1" },
          },
        });
      } catch {
        return { kind: "UNKNOWN" };
      }
      // Only a card error is the card's refusal (including a card that wants the payer present). On a repeat, any other
      // error can be about the repeat itself, so it stays unanswered. On a first send, another 4xx did not charge.
      if (!response.ok) {
        const code = response.errorCode ?? "REJECTED";
        if (response.status === 402 && response.errorType === "card_error") {
          const paymentId = stripeText(stripeRecord(stripeRecord(response.body.error).payment_intent).id);
          return { kind: "REFUSED", code: response.errorCode ?? "card_declined", ...(paymentId ? { paymentId } : {}) };
        }
        if (request.repeat || isUncertainStatus(response.status) || response.errorType === "idempotency_error" || code.startsWith("idempotency")) return { kind: "UNKNOWN" };
        return response.status >= 400 && response.status < 500 ? { kind: "NOT_SENT", code } : { kind: "UNKNOWN" };
      }
      const paymentId = stripeText(response.body.id);
      const status = stripeText(response.body.status);
      if (!paymentId || !status) return { kind: "UNKNOWN" };
      const word = stripeIntentStatus(status);
      return !request.repeat && (word === "FAILED" || word === "CANCELED") ? { kind: "REFUSED", code: status, paymentId } : { kind: "SENT", paymentId, status: word };
    },

    async removeCard(request) {
      const configuration = config();
      if (!configuration.configured) throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "Stripe payments are not set up.", true);
      const response = await stripeRequest(fetcher, {
        url: `${STRIPE_API_URL}/v1/payment_methods/${encodeURIComponent(request.cardId)}/detach`,
        method: "POST",
        secretKey: configuration.secretKey,
        stripeAccount: request.accountId,
      });
      if (!response.ok) throw failureFor(response, "Stripe could not remove the saved card.");
    },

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
            payment_intent_data: {
              description: request.note.slice(0, 500),
              metadata: { attempt_id: request.referenceId },
              ...(request.saveCard ? { setup_future_usage: "off_session" } : {}),
            },
            ...(request.saveCard ? { customer_creation: "always" } : {}),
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
      // An automatic charge (#2366) is a payment intent with no checkout.
      const intent = request.paymentId.startsWith("pi_");
      let response: StripeResponse;
      try {
        response = await stripeRequest(fetcher, {
          url: `${STRIPE_API_URL}/v1/${intent ? "payment_intents" : "checkout/sessions"}/${encodeURIComponent(request.paymentId)}`,
          method: "GET",
          secretKey: configuration.secretKey,
          stripeAccount: request.accountId,
        });
      } catch {
        throw uncertain("Stripe did not answer the checkout lookup.");
      }
      if (!response.ok) throw failureFor(response, "Stripe could not return this checkout.");
      return intent ? intentResult(stripeRecord(response.body), request.accountId) : resultFrom(stripeRecord(response.body), request.accountId);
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
