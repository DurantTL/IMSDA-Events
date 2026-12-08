import "server-only";

import type { ClubCardPaymentResult, ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { centsToPayPalValue, createPayPalClient, isUncertainPayPalStatus, payPalRecord, payPalText, payPalValueToCents, type PayPalFetcher, type PayPalResponse } from "@/modules/club-payments/paypal-api";
import { getPayPalPartnerConfiguration, payPalReturnUrl, type PayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";
import { SquareAdapterError } from "@/modules/payments/square-http";

/**
 * The one place a club's PayPal payment is created and captured (#2102), behind the same interface as Square's and Stripe's so
 * the pay route and the settle-by-lookup code do not care which company it is. The payment is a PayPal Orders v2 order that the
 * payer approves on PayPal's own page, so no card or wallet detail ever touches this site. The church's PayPal account is the
 * seller: the order names it as the payee and the call is made as that merchant (`PayPal-Auth-Assertion`), with the platform's
 * own credentials. No platform fee is added: the church pays PayPal's fees itself and the conference takes no cut.
 *
 * Creating the order is not paying: the payer is sent to `checkoutUrl`, comes back to this site, and the order is captured
 * on the server (`paypal-capture`). Only a completed capture, which the signed webhook also reports, marks a charge paid.
 * The payer's address is not sent to PayPal; it stays on our side for the receipt. PayPal's own error text is never returned.
 *
 * The result reuses the shared shape: `id` is the order, `paymentIntentId` the capture once there is one. Statuses are the
 * shared words, plus APPROVED (the payer said yes, the capture is still to do).
 *
 * It reuses `SquareAdapterError` only for its retry flag, which the pay route reads: retryable means "may have gone through,
 * repeat the same request".
 */
const CAPTURE_STATUS_FAILED = new Set(["DECLINED", "FAILED"]);

function uncertain(message: string) {
  return new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", message, true);
}

function failureFor(response: PayPalResponse, message: string) {
  const retryable = isUncertainPayPalStatus(response.status);
  return new SquareAdapterError(retryable ? "SQUARE_REQUEST_UNCERTAIN" : "SQUARE_REQUEST_REJECTED", message, retryable, response.errorCode);
}

function firstRecord(value: unknown): Record<string, unknown> {
  return Array.isArray(value) ? payPalRecord(value[0]) : {};
}

/** An order (as PayPal returns it from create, get or capture) as the shared payment shape. */
export function payPalOrderResult(body: Record<string, unknown>, accountId: string, configuration: Pick<PayPalPartnerConfiguration, "webUrl">): ClubCardPaymentResult {
  const unit = firstRecord(body.purchase_units);
  const capture = firstRecord(payPalRecord(unit.payments).captures);
  const hasCapture = typeof capture.id === "string" && capture.id !== "";
  const amount = payPalRecord(hasCapture ? capture.amount : unit.amount);
  const id = payPalText(body.id);
  const cents = payPalValueToCents(amount.value);
  const currency = payPalText(amount.currency_code);
  if (!id || cents === null || !currency) throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "PayPal returned an incomplete order response.", true);

  let status: string;
  if (hasCapture) {
    const captureStatus = String(capture.status ?? "");
    status = captureStatus === "COMPLETED" || captureStatus === "REFUNDED" || captureStatus === "PARTIALLY_REFUNDED" ? "COMPLETED"
      : CAPTURE_STATUS_FAILED.has(captureStatus) ? "FAILED" : "PENDING";
  } else {
    const orderStatus = String(body.status ?? "");
    status = orderStatus === "VOIDED" ? "CANCELED"
      : orderStatus === "APPROVED" ? "APPROVED"
        : orderStatus === "CREATED" || orderStatus === "SAVED" || orderStatus === "PAYER_ACTION_REQUIRED" ? "OPEN" : "PENDING";
  }

  let checkoutUrl: string | null = null;
  if (status === "OPEN") {
    const links = Array.isArray(body.links) ? body.links.map(payPalRecord) : [];
    const href = payPalText(links.find((link) => link.rel === "payer-action" || link.rel === "approve")?.href);
    try {
      const target = href ? new URL(href) : null;
      // The payer is only ever sent to PayPal's own website.
      if (target && target.protocol === "https:" && target.origin === new URL(configuration.webUrl).origin) checkoutUrl = target.toString();
    } catch {
      checkoutUrl = null;
    }
  }
  return {
    id,
    status,
    amountCents: cents,
    currency: currency.toUpperCase(),
    locationId: payPalText(payPalRecord(capture.payee).merchant_id) ?? payPalText(payPalRecord(unit.payee).merchant_id) ?? accountId,
    referenceId: payPalText(capture.custom_id) ?? payPalText(unit.custom_id),
    paymentIntentId: hasCapture ? String(capture.id) : null,
    checkoutUrl,
  };
}

/**
 * A capture on its own (as PayPal returns it from the captures lookup), as the shared payment shape. A pending capture is
 * stored by its capture id, so a later lookup arrives here with that id rather than the order's.
 */
export function payPalCaptureResult(body: Record<string, unknown>, accountId: string): ClubCardPaymentResult {
  const id = payPalText(body.id);
  const amount = payPalRecord(body.amount);
  const cents = payPalValueToCents(amount.value);
  const currency = payPalText(amount.currency_code);
  if (!id || cents === null || !currency) throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "PayPal returned an incomplete capture response.", true);
  const captureStatus = String(body.status ?? "");
  const status = captureStatus === "COMPLETED" || captureStatus === "REFUNDED" || captureStatus === "PARTIALLY_REFUNDED" ? "COMPLETED"
    : CAPTURE_STATUS_FAILED.has(captureStatus) ? "FAILED" : "PENDING";
  return {
    id,
    status,
    amountCents: cents,
    currency: currency.toUpperCase(),
    locationId: payPalText(payPalRecord(body.payee).merchant_id) ?? accountId,
    referenceId: payPalText(body.custom_id),
    paymentIntentId: id,
    checkoutUrl: null,
  };
}

export function createPayPalClubCardProcessor(options: { fetcher?: PayPalFetcher; configuration?: PayPalPartnerConfiguration; now?: () => Date } = {}): ClubCardProcessor {
  const fetcher = options.fetcher ?? fetch;
  const config = () => options.configuration ?? getPayPalPartnerConfiguration();
  const client = createPayPalClient(fetcher, config, options.now);

  return {
    async createPayment(request) {
      const configuration = config();
      if (!configuration.configured || !request.accountId) {
        throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "PayPal payments are not set up.", false);
      }
      let response: PayPalResponse;
      try {
        response = await client.request({
          path: "/v2/checkout/orders",
          method: "POST",
          requestId: request.idempotencyKey,
          asMerchant: request.accountId,
          json: {
            intent: "CAPTURE",
            purchase_units: [{
              reference_id: "club-charge",
              custom_id: request.referenceId,
              description: request.note.slice(0, 127),
              amount: { currency_code: "USD", value: centsToPayPalValue(request.amountCents) },
              // The church's own PayPal account is the seller. There is no platform fee in this order.
              payee: { merchant_id: request.accountId },
            }],
            payment_source: {
              paypal: {
                experience_context: {
                  user_action: "PAY_NOW",
                  shipping_preference: "NO_SHIPPING",
                  payment_method_preference: "IMMEDIATE_PAYMENT_REQUIRED",
                  return_url: payPalReturnUrl(configuration, request.referenceId),
                  cancel_url: payPalReturnUrl(configuration, request.referenceId, true),
                },
              },
            },
          },
        });
      } catch {
        throw uncertain("PayPal did not confirm the order request. It is safe to retry.");
      }
      if (!response.ok) throw failureFor(response, "PayPal could not start this payment.");
      const result = payPalOrderResult(response.body, request.accountId, configuration);
      if (!result.checkoutUrl) throw new SquareAdapterError("SQUARE_INVALID_RESPONSE", "PayPal returned no approval address.", true);
      return result;
    },

    async getPayment(request) {
      const configuration = config();
      if (!configuration.configured || !request.accountId) {
        throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "PayPal payments are not set up.", false);
      }
      let response: PayPalResponse;
      try {
        response = await client.request({ path: `/v2/checkout/orders/${encodeURIComponent(request.paymentId)}`, method: "GET", asMerchant: request.accountId });
      } catch {
        throw uncertain("PayPal did not answer the order lookup.");
      }
      if (response.status === 404) {
        // The stored id may be a capture (kept after a pending capture) rather than an order: ask for it as a capture.
        let captureResponse: PayPalResponse;
        try {
          captureResponse = await client.request({ path: `/v2/payments/captures/${encodeURIComponent(request.paymentId)}`, method: "GET", asMerchant: request.accountId });
        } catch {
          throw uncertain("PayPal did not answer the capture lookup.");
        }
        if (!captureResponse.ok) throw failureFor(captureResponse, "PayPal could not return this payment.");
        return payPalCaptureResult(captureResponse.body, request.accountId);
      }
      if (!response.ok) throw failureFor(response, "PayPal could not return this order.");
      return payPalOrderResult(response.body, request.accountId, configuration);
    },

    async capturePayment(request) {
      const configuration = config();
      if (!configuration.configured) throw new SquareAdapterError("SQUARE_NOT_CONFIGURED", "PayPal payments are not set up.", false);
      let response: PayPalResponse;
      try {
        response = await client.request({
          path: `/v2/checkout/orders/${encodeURIComponent(request.paymentId)}/capture`,
          method: "POST",
          json: {},
          requestId: request.idempotencyKey,
          asMerchant: request.accountId,
        });
      } catch {
        throw uncertain("PayPal did not confirm the capture. It is safe to retry.");
      }
      if (!response.ok) throw failureFor(response, "PayPal could not take this payment.");
      return payPalOrderResult(response.body, request.accountId, configuration);
    },

    async confirmCaptureOwner(request) {
      if (!config().configured) return null;
      try {
        const response = await client.request({ path: `/v2/payments/captures/${encodeURIComponent(request.captureId)}`, method: "GET", asMerchant: request.accountId });
        if (!response.ok) return null;
        // PayPal answered for this merchant, so the capture is theirs. If it names a payee, that is the merchant that counts.
        return payPalText(payPalRecord(response.body.payee).merchant_id) ?? request.accountId;
      } catch {
        return null;
      }
    },
  };
}
