import "server-only";

import { createPayPalClubCardProcessor } from "@/modules/club-payments/paypal-card-adapter";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";
import { createStripeClubCardProcessor } from "@/modules/club-payments/stripe-card-adapter";
import { providerError, record, SquareAdapterError, type Fetcher } from "@/modules/payments/square-http";

/**
 * The one place a club's card payment is created at the provider (#2094), behind an interface so tests stub it and no
 * HTTP happens. It is called with the CLUB's own access token and location, never the conference's: the conference's
 * Square settings are not read here. The token is used for one request and is never logged or placed in an error.
 *
 * Square's own error text is not returned: a rejection carries a fixed sentence and Square's error code, which is enough to
 * choose what the payer is told ("declined" and so on) and nothing more.
 */
export type ClubCardPaymentRequest = {
  accessToken: string;
  sourceId: string;
  idempotencyKey: string;
  amountCents: number;
  locationId: string;
  referenceId: string;
  note: string;
  buyerEmail: string | null;
  /** Stripe, PayPal: the church's account the payment is made on. Square uses the token and location instead. */
  accountId?: string;
  /** Stripe: the pay page's own path, where the payer is sent back to after the hosted checkout. (PayPal returns by the attempt's own address instead.) */
  returnPath?: string;
};

export type ClubCardPaymentResult = {
  id: string;
  status: string;
  amountCents: number;
  currency: string;
  locationId: string | null;
  /** The reference we sent when the payment was made (the attempt's own id), when the provider returns it. */
  referenceId: string | null;
  /** The payment itself once there is one, when the provider's first id is a checkout (Stripe: the payment intent; PayPal: the capture). */
  paymentIntentId?: string | null;
  /** Stripe, PayPal: where to send the payer to pay, while the hosted checkout is still open. */
  checkoutUrl?: string | null;
};

export interface ClubCardProcessor {
  createPayment(request: ClubCardPaymentRequest): Promise<ClubCardPaymentResult>;
  /** Asks the club's own account for one payment by its id. Used to settle a payment whose signed confirmation never came. */
  getPayment(request: { accessToken: string; paymentId: string; accountId?: string }): Promise<ClubCardPaymentResult>;
  /** Stripe: ends a hosted checkout that has not been paid, so a paused or disconnected club cannot be paid through it. Best effort: never throws. */
  expirePayment?(request: { paymentId: string; accountId: string }): Promise<void>;
  /** PayPal: takes the money for an order the payer approved. The same request id gives the same answer, so a repeat is safe. */
  capturePayment?(request: { paymentId: string; accountId: string; idempotencyKey: string }): Promise<ClubCardPaymentResult>;
  /**
   * PayPal: asks PayPal whether this payment capture belongs to the merchant, for an event that does not name its merchant.
   * Returns the merchant PayPal says owns it, or null when PayPal does not know it for that merchant.
   */
  confirmCaptureOwner?(request: { captureId: string; accountId: string }): Promise<string | null>;
}

export function createSquareClubCardProcessor(options: { fetcher?: Fetcher } = {}): ClubCardProcessor {
  const fetcher = options.fetcher ?? fetch;
  return {
    async createPayment(request) {
      const configuration = getSquareOAuthConfiguration();
      let response: Response;
      try {
        response = await fetcher(`${configuration.apiUrl}/v2/payments`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${request.accessToken}`,
            "Content-Type": "application/json",
            "Square-Version": configuration.apiVersion,
          },
          body: JSON.stringify({
            source_id: request.sourceId,
            idempotency_key: request.idempotencyKey,
            amount_money: { amount: request.amountCents, currency: "USD" },
            autocomplete: true,
            location_id: request.locationId,
            reference_id: request.referenceId,
            note: request.note,
            ...(request.buyerEmail ? { buyer_email_address: request.buyerEmail } : {}),
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(12_000),
        });
      } catch {
        throw new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "Square did not confirm the payment request. It is safe to retry.", true);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        const retryable = response.ok || response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500;
        throw new SquareAdapterError(
          response.ok ? "SQUARE_INVALID_RESPONSE" : retryable ? "SQUARE_REQUEST_UNCERTAIN" : "SQUARE_REQUEST_REJECTED",
          "Square returned an unreadable payment response.",
          retryable,
        );
      }
      if (!response.ok) {
        const error = providerError(body);
        const retryable = response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500;
        throw new SquareAdapterError(retryable ? "SQUARE_REQUEST_UNCERTAIN" : "SQUARE_REQUEST_REJECTED", "Square could not process this payment.", retryable, error.code);
      }
      const payment = record(record(body).payment);
      const money = record(payment.amount_money);
      const id = typeof payment.id === "string" ? payment.id : "";
      const status = typeof payment.status === "string" ? payment.status : "";
      const amountCents = typeof money.amount === "number" && Number.isSafeInteger(money.amount) ? money.amount : Number.NaN;
      const currency = typeof money.currency === "string" ? money.currency : "";
      if (!id || !status || !Number.isSafeInteger(amountCents) || !currency) {
        throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Square returned an incomplete payment response.", true);
      }
      return { id, status, amountCents, currency, locationId: typeof payment.location_id === "string" ? payment.location_id : null, referenceId: typeof payment.reference_id === "string" ? payment.reference_id : null };
    },
    async getPayment(request) {
      const configuration = getSquareOAuthConfiguration();
      let response: Response;
      try {
        response = await fetcher(`${configuration.apiUrl}/v2/payments/${encodeURIComponent(request.paymentId)}`, {
          method: "GET",
          headers: { Authorization: `Bearer ${request.accessToken}`, "Square-Version": configuration.apiVersion },
          cache: "no-store",
          signal: AbortSignal.timeout(12_000),
        });
      } catch {
        throw new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "Square did not answer the payment lookup.", true);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Square returned an unreadable payment response.", true);
      }
      if (!response.ok) {
        const retryable = response.status === 408 || response.status === 409 || response.status === 429 || response.status >= 500;
        throw new SquareAdapterError(retryable ? "SQUARE_REQUEST_UNCERTAIN" : "SQUARE_REQUEST_REJECTED", "Square could not return this payment.", retryable, providerError(body).code);
      }
      const payment = record(record(body).payment);
      const money = record(payment.amount_money);
      const id = typeof payment.id === "string" ? payment.id : "";
      const status = typeof payment.status === "string" ? payment.status : "";
      const amountCents = typeof money.amount === "number" && Number.isSafeInteger(money.amount) ? money.amount : Number.NaN;
      const currency = typeof money.currency === "string" ? money.currency : "";
      if (!id || !status || !Number.isSafeInteger(amountCents) || !currency) {
        throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "Square returned an incomplete payment response.", true);
      }
      return { id, status, amountCents, currency, locationId: typeof payment.location_id === "string" ? payment.location_id : null, referenceId: typeof payment.reference_id === "string" ? payment.reference_id : null };
    },
  };
}

let square: ClubCardProcessor | null = null;
let stripe: ClubCardProcessor | null = null;
let paypal: ClubCardProcessor | null = null;

/** Which processor serves which provider. */
export function getClubCardProcessor(provider: string): ClubCardProcessor | null {
  if (provider === "SQUARE") {
    square ??= createSquareClubCardProcessor();
    return square;
  }
  if (provider === "STRIPE") {
    stripe ??= createStripeClubCardProcessor();
    return stripe;
  }
  if (provider === "PAYPAL") {
    paypal ??= createPayPalClubCardProcessor();
    return paypal;
  }
  return null;
}
