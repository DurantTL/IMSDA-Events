import { z } from "zod";
import type { ClubWebhookPayment, ClubWebhookRefund, ParsedClubWebhook } from "@/modules/club-payments/charge-domain";
import { ClubPaymentProviderError } from "@/modules/club-payments/provider";
import { payPalRecord, payPalValueToCents, type PayPalClient } from "@/modules/club-payments/paypal-api";
import type { PayPalMode, PayPalPartnerConfiguration } from "@/modules/club-payments/paypal-partner-config";

/**
 * The signed webhook from PayPal (#2102), pure apart from the one verification call. `verifyPayPalWebhook` asks PayPal's own
 * verify-webhook-signature service to check the event against the endpoint's webhook id; `parsePayPalClubWebhook` turns an
 * event into the same `ParsedClubWebhook` the Square and Stripe events become, so one body of rules (merchant match, amount
 * and currency match, once-only events, refunds, ledger lines) serves all three.
 *
 * How a PayPal event maps:
 * - The merchant (payee) of the capture or order is the "merchant" and also the "location": a PayPal account has no separate
 *   locations. The capture carries the attempt's id as `custom_id`, which we set when the order was made.
 * - A completed capture is a payment. Its id is the payment's id once it exists; the order it belongs to is kept as an alias,
 *   because the attempt only knows the order until the capture is applied.
 * - A refund (or a reversal) names the capture it came out of through its `up` link. Only a completed one counts, and its id is
 *   unique, so one refund added once however many events carry it.
 * - `CHECKOUT.ORDER.APPROVED` is "in progress", and tells the route there is an approved order waiting to be captured.
 * - Every other event type is read as "nothing to do".
 */

const PAYMENT_EVENTS = new Set(["PAYMENT.CAPTURE.COMPLETED", "PAYMENT.CAPTURE.PENDING", "PAYMENT.CAPTURE.DENIED", "PAYMENT.CAPTURE.DECLINED"]);
const REFUND_EVENTS = new Set(["PAYMENT.CAPTURE.REFUNDED", "PAYMENT.CAPTURE.REVERSED"]);
const ORDER_EVENTS = new Set(["CHECKOUT.ORDER.APPROVED"]);

const TRANSMISSION_HEADERS = ["paypal-auth-algo", "paypal-cert-url", "paypal-transmission-id", "paypal-transmission-sig", "paypal-transmission-time"] as const;

/**
 * Whether PayPal says this event is genuine for this endpoint's webhook id. The raw body is passed along byte for byte (the
 * signature covers it). A webhook id belongs to one environment, so a sandbox event cannot pass on the live service or the reverse.
 * Throws `UNAVAILABLE` when PayPal cannot be reached (the route answers with a retry, not a rejection).
 */
export async function verifyPayPalWebhook(input: { rawBody: string; headers: Pick<Headers, "get">; client: PayPalClient; configuration: PayPalPartnerConfiguration }): Promise<boolean> {
  if (!input.configuration.webhookConfigured) return false;
  const values: Record<string, string> = {};
  for (const name of TRANSMISSION_HEADERS) {
    const value = input.headers.get(name)?.trim();
    if (!value || value.length > 2048) return false;
    values[name] = value;
  }
  // PayPal fetches the signing certificate from this address, so it must be PayPal's own.
  try {
    const cert = new URL(values["paypal-cert-url"]!);
    if (cert.protocol !== "https:" || !(cert.hostname === "paypal.com" || cert.hostname.endsWith(".paypal.com"))) return false;
  } catch {
    return false;
  }
  try {
    JSON.parse(input.rawBody);
  } catch {
    return false;
  }
  const body = `{"auth_algo":${JSON.stringify(values["paypal-auth-algo"])},"cert_url":${JSON.stringify(values["paypal-cert-url"])},"transmission_id":${JSON.stringify(values["paypal-transmission-id"])},"transmission_sig":${JSON.stringify(values["paypal-transmission-sig"])},"transmission_time":${JSON.stringify(values["paypal-transmission-time"])},"webhook_id":${JSON.stringify(input.configuration.webhookId)},"webhook_event":${input.rawBody}}`;
  const response = await input.client.request({ path: "/v1/notifications/verify-webhook-signature", method: "POST", rawBody: body });
  if (response.status >= 500 || response.status === 429 || response.status === 408) {
    throw new ClubPaymentProviderError("UNAVAILABLE", "PayPal could not verify the event right now.");
  }
  return response.ok && response.body.verification_status === "SUCCESS";
}

const money = z.object({
  currency_code: z.string().trim().min(3).max(3),
  value: z.union([z.string(), z.number()]).refine((value) => payPalValueToCents(value) !== null, "Not an amount of money."),
});
/** A refund or reversal may carry its amount with a minus sign; only the size of it is read. */
function unsignedValue(value: string | number): string | number {
  return typeof value === "string" ? value.trim().replace(/^-/, "") : Math.abs(value);
}
const refundMoney = z.object({
  currency_code: z.string().trim().min(3).max(3),
  value: z.union([z.string(), z.number()]).refine((value) => payPalValueToCents(unsignedValue(value)) !== null, "Not an amount of money."),
});
const payee = z.object({ merchant_id: z.string().trim().min(1).max(255).nullish() }).passthrough().nullish();
const idText = z.string().trim().min(1).max(255);
const relatedIds = z.object({ order_id: idText.nullish(), capture_id: idText.nullish() }).passthrough().nullish();
const supplementary = z.object({ related_ids: relatedIds }).passthrough().nullish();

const captureSchema = z.object({
  id: idText,
  status: z.string().trim().max(40).nullish(),
  amount: money,
  custom_id: z.string().trim().min(1).max(255).nullish(),
  payee,
  supplementary_data: supplementary,
}).passthrough();

const refundSchema = z.object({
  id: idText,
  status: z.string().trim().max(40).nullish(),
  amount: refundMoney,
  payee,
  payer: payee,
  supplementary_data: supplementary,
  create_time: z.string().nullish(),
  update_time: z.string().nullish(),
  links: z.array(z.object({ rel: z.string().optional(), href: z.string().optional() }).passthrough()).nullish(),
}).passthrough();

const orderSchema = z.object({
  id: idText,
  status: z.string().trim().max(40).nullish(),
  purchase_units: z.array(z.object({
    custom_id: z.string().trim().min(1).max(255).nullish(),
    amount: money,
    payee,
  }).passthrough()).min(1),
}).passthrough();

const envelopeSchema = z.object({
  id: idText,
  event_type: z.string().trim().min(1).max(120),
  create_time: z.string().nullish(),
  resource: z.record(z.string(), z.unknown()),
  links: z.array(z.object({ href: z.string().optional() }).passthrough()).nullish(),
}).passthrough();

function paymentStatusWord(status: string | null | undefined, eventType: string): string {
  if (eventType === "PAYMENT.CAPTURE.DENIED" || eventType === "PAYMENT.CAPTURE.DECLINED") return "FAILED";
  if (status === "COMPLETED") return "COMPLETED";
  if (status === "DECLINED" || status === "FAILED" || status === "DENIED") return "FAILED";
  return "PENDING";
}

function refundStatusWord(status: string | null | undefined): string {
  // A refund that names no status is not taken as done.
  if (!status) return "PENDING";
  if (status === "COMPLETED") return "COMPLETED";
  if (status === "FAILED" || status === "CANCELLED" || status === "CANCELED") return "FAILED";
  return "PENDING";
}

/** The id at the end of a PayPal link such as `https://api.paypal.com/v2/payments/captures/ABC`. */
function lastSegment(href: string | undefined, after: string): string | null {
  if (!href) return null;
  const index = href.indexOf(after);
  if (index === -1) return null;
  const rest = href.slice(index + after.length).split(/[?#/]/)[0] ?? "";
  return /^[A-Za-z0-9_-]{4,255}$/.test(rest) ? rest : null;
}

/** Which PayPal the event came from, read from the addresses in its links (sandbox addresses say "sandbox"). Null when it has none. */
export function payPalEventEnvironment(envelope: { links?: Array<{ href?: string }> | null; resource: Record<string, unknown> }): PayPalMode | null {
  const hrefs: string[] = [];
  for (const link of envelope.links ?? []) if (typeof link.href === "string") hrefs.push(link.href);
  const resourceLinks = envelope.resource.links;
  if (Array.isArray(resourceLinks)) for (const link of resourceLinks) { const href = payPalRecord(link).href; if (typeof href === "string") hrefs.push(href); }
  let seen: PayPalMode | null = null;
  for (const href of hrefs) {
    let host = "";
    try { host = new URL(href).hostname; } catch { continue; }
    if (!(host === "paypal.com" || host.endsWith(".paypal.com"))) continue;
    const mode: PayPalMode = host.includes("sandbox") ? "sandbox" : "live";
    // Mixed addresses are not trusted either way.
    if (seen && seen !== mode) return null;
    seen = mode;
  }
  return seen;
}

export type ParsedPayPalWebhook = {
  event: ParsedClubWebhook;
  environment: PayPalMode | null;
  /** The capture a payment or refund event is about. Used to ask PayPal who owns it when the event does not name the merchant. */
  captureId: string | null;
  /** An approved order that is waiting to be captured. */
  approvedOrderId: string | null;
};

/** Reads a PayPal event. Throws a ZodError for a payment or refund event whose shape is wrong. */
export function parsePayPalClubWebhook(value: unknown, receivedAt = new Date()): ParsedPayPalWebhook {
  const envelope = envelopeSchema.parse(value);
  const resource = envelope.resource;
  let payment: ClubWebhookPayment | null = null;
  let refund: ClubWebhookRefund | null = null;
  let merchantId: string | null = null;
  let captureId: string | null = null;
  let approvedOrderId: string | null = null;
  const created = envelope.create_time ? new Date(envelope.create_time) : null;
  const occurredAt = created && !Number.isNaN(created.getTime()) ? created : receivedAt;

  if (PAYMENT_EVENTS.has(envelope.event_type)) {
    const capture = captureSchema.parse(resource);
    merchantId = capture.payee?.merchant_id ?? null;
    captureId = capture.id;
    const orderId = capture.supplementary_data?.related_ids?.order_id ?? null;
    payment = {
      id: capture.id,
      status: paymentStatusWord(capture.status, envelope.event_type),
      amountCents: payPalValueToCents(capture.amount.value)!,
      currency: capture.amount.currency_code.toUpperCase(),
      locationId: merchantId,
      referenceId: capture.custom_id ?? null,
      ...(orderId ? { alsoKnownAs: [orderId] } : {}),
    };
  } else if (REFUND_EVENTS.has(envelope.event_type)) {
    const raw = refundSchema.parse(resource);
    merchantId = raw.payee?.merchant_id ?? raw.payer?.merchant_id ?? null;
    const up = raw.links?.find((link) => link.rel === "up");
    let paymentId = lastSegment(up?.href, "/captures/") ?? raw.supplementary_data?.related_ids?.capture_id ?? null;
    // A reversal that names no capture of its own is read as the capture itself.
    if (!paymentId && envelope.event_type === "PAYMENT.CAPTURE.REVERSED") paymentId = raw.id;
    captureId = paymentId;
    if (paymentId) {
      const at = raw.update_time ?? raw.create_time;
      const updated = at ? new Date(at) : null;
      refund = {
        id: raw.id,
        status: refundStatusWord(raw.status),
        paymentId,
        amountCents: payPalValueToCents(unsignedValue(raw.amount.value))!,
        currency: raw.amount.currency_code.toUpperCase(),
        locationId: merchantId,
        updatedAt: updated && !Number.isNaN(updated.getTime()) ? updated : null,
      };
    }
  } else if (ORDER_EVENTS.has(envelope.event_type)) {
    const order = orderSchema.parse(resource);
    const unit = order.purchase_units[0]!;
    merchantId = unit.payee?.merchant_id ?? null;
    approvedOrderId = order.id;
    payment = {
      id: order.id,
      status: "APPROVED",
      amountCents: payPalValueToCents(unit.amount.value)!,
      currency: unit.amount.currency_code.toUpperCase(),
      locationId: merchantId,
      referenceId: unit.custom_id ?? null,
    };
  }

  return {
    environment: payPalEventEnvironment(envelope),
    captureId,
    approvedOrderId,
    event: { eventId: envelope.id, eventType: envelope.event_type, merchantId, occurredAt, payment, refund },
  };
}
