import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { ClubWebhookPayment, ClubWebhookRefund, ParsedClubWebhook } from "@/modules/club-payments/charge-domain";

/**
 * The signed connected-account webhook from Stripe (#2096), pure. `verifyStripeSignature` checks the `Stripe-Signature`
 * header on the raw body; `parseStripeClubWebhook` turns an event into the same `ParsedClubWebhook` the Square events become,
 * so one body of rules (account match, amount and currency match, once-only events, refunds, ledger lines) serves both.
 *
 * How a Stripe event maps:
 * - The connected account that sent the event (`account`) is the "merchant", and also the "location": a Stripe account has
 *   no separate locations.
 * - A Checkout Session carries the attempt's id as `client_reference_id`. It completes as a payment (`payment_intent` is the
 *   payment's id; the session's own id is kept as an alias because the attempt only knows the session until it is paid).
 * - A refund names its `payment_intent`. Only `succeeded` refunds count; the event type does not matter, so a created and
 *   an updated event of one refund add it once (the refund id is unique).
 * - A payment intent is read only when it was made by automatic charging (#2366, `metadata.autopay`); it carries the
 *   attempt's id as `metadata.attempt_id`. A checkout's own intent is left to the checkout events.
 * - Every other event type is read as "nothing to do".
 */

const TOLERANCE_SECONDS = 300;

/** Checks `t=<unix>,v1=<hex>[,v1=<hex>]` against an HMAC-SHA256 of `<t>.<raw body>`, within five minutes of `now`. */
export function verifyStripeSignature(input: { rawBody: string; header: string; secret: string; now?: Date; toleranceSeconds?: number }): boolean {
  if (!input.secret || !input.header) return false;
  let timestamp = "";
  const candidates: string[] = [];
  for (const part of input.header.split(",")) {
    const [key, ...rest] = part.trim().split("=");
    const value = rest.join("=");
    if (key === "t") timestamp = value;
    else if (key === "v1" && /^[0-9a-f]{64}$/i.test(value)) candidates.push(value.toLowerCase());
  }
  const seconds = Number(timestamp);
  if (!timestamp || !Number.isFinite(seconds) || candidates.length === 0) return false;
  const nowSeconds = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSeconds - seconds) > (input.toleranceSeconds ?? TOLERANCE_SECONDS)) return false;
  const expected = createHmac("sha256", input.secret).update(`${timestamp}.${input.rawBody}`).digest();
  return candidates.some((candidate) => {
    const given = Buffer.from(candidate, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

const sessionSchema = z.object({
  id: z.string().trim().min(1).max(255),
  mode: z.string().optional(),
  status: z.string().optional(),
  payment_status: z.string().optional(),
  amount_total: z.number().int().safe(),
  currency: z.string().trim().min(3).max(3),
  client_reference_id: z.string().trim().min(1).max(255).nullish(),
  payment_intent: z.union([z.string().trim().min(1).max(255), z.object({ id: z.string().trim().min(1).max(255) }).passthrough()]).nullish(),
  url: z.string().nullish(),
}).passthrough();

export type StripeCheckoutSession = z.infer<typeof sessionSchema>;

export function parseStripeCheckoutSession(value: unknown): StripeCheckoutSession {
  return sessionSchema.parse(value);
}

function intentId(value: StripeCheckoutSession["payment_intent"]): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

/** The status words the shared code understands: COMPLETED, FAILED, CANCELED, or anything else for "not finished yet". */
export function stripeSessionStatus(session: Pick<StripeCheckoutSession, "status" | "payment_status">): string {
  if (session.status === "expired") return "CANCELED";
  if (session.status === "complete" && session.payment_status === "paid") return "COMPLETED";
  if (session.status === "complete") return "PENDING";
  return "OPEN";
}

/** A session as the shared payment shape. The account is the location. */
export function stripeSessionPayment(session: StripeCheckoutSession, accountId: string | null, status = stripeSessionStatus(session)): ClubWebhookPayment {
  const paymentIntent = intentId(session.payment_intent);
  return {
    id: paymentIntent ?? session.id,
    status,
    amountCents: session.amount_total,
    currency: session.currency.toUpperCase(),
    locationId: accountId,
    referenceId: session.client_reference_id ?? null,
    alsoKnownAs: [session.id],
  };
}

/** A payment intent's state in the shared words. A refused off-session charge goes back to needing a payment method. */
export function stripeIntentStatus(status: string | null | undefined): string {
  if (status === "succeeded") return "COMPLETED";
  if (status === "canceled") return "CANCELED";
  if (status === "requires_payment_method" || status === "requires_action" || status === "requires_confirmation") return "FAILED";
  return "PENDING";
}

const intentSchema = z.object({
  id: z.string().trim().min(1).max(255),
  status: z.string().trim().min(1).max(40),
  amount: z.number().int().safe(),
  currency: z.string().trim().min(3).max(3),
  metadata: z.record(z.string(), z.string()).nullish(),
}).passthrough();

const INTENT_EVENTS = new Set(["payment_intent.succeeded", "payment_intent.payment_failed", "payment_intent.canceled"]);

const refundSchema = z.object({
  id: z.string().trim().min(1).max(255),
  status: z.string().trim().min(1).max(40).nullish(),
  amount: z.number().int().safe(),
  currency: z.string().trim().min(3).max(3),
  payment_intent: z.union([z.string().trim().min(1).max(255), z.object({ id: z.string().trim().min(1).max(255) }).passthrough()]).nullish(),
  created: z.number().int().safe().nullish(),
}).passthrough();

function refundStatusWord(status: string | null | undefined): string {
  if (status === "succeeded") return "COMPLETED";
  if (status === "failed" || status === "canceled") return "FAILED";
  return "PENDING";
}

const envelopeSchema = z.object({
  id: z.string().trim().min(1).max(255),
  type: z.string().trim().min(1).max(120),
  account: z.string().trim().min(1).max(255).nullish(),
  created: z.number().int().safe().nullish(),
  livemode: z.boolean().optional(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }).passthrough(),
}).passthrough();

const SESSION_EVENTS: Record<string, "COMPLETE" | "SUCCEEDED" | "FAILED" | "EXPIRED"> = {
  "checkout.session.completed": "COMPLETE",
  "checkout.session.async_payment_succeeded": "SUCCEEDED",
  "checkout.session.async_payment_failed": "FAILED",
  "checkout.session.expired": "EXPIRED",
};
const REFUND_EVENTS = new Set(["refund.created", "refund.updated", "charge.refund.updated"]);

export type ParsedStripeWebhook = { event: ParsedClubWebhook; livemode: boolean | null };

/** Reads a connected-account Stripe event. Throws a ZodError for a payment or refund event whose shape is wrong. */
export function parseStripeClubWebhook(value: unknown, receivedAt = new Date()): ParsedStripeWebhook {
  const envelope = envelopeSchema.parse(value);
  const object = envelope.data.object;
  let payment: ClubWebhookPayment | null = null;
  let refund: ClubWebhookRefund | null = null;
  const account = envelope.account ?? null;

  const sessionKind = SESSION_EVENTS[envelope.type];
  if (sessionKind) {
    const session = parseStripeCheckoutSession(object);
    // Only a one-time payment checkout made by this site is a club payment.
    if (session.mode === undefined || session.mode === "payment") {
      const status = sessionKind === "SUCCEEDED" ? "COMPLETED"
        : sessionKind === "FAILED" ? "FAILED"
          : sessionKind === "EXPIRED" ? "CANCELED"
            // `completed` for a card is already paid; for a delayed method it is not yet.
            : session.payment_status === "paid" ? "COMPLETED" : "PENDING";
      payment = stripeSessionPayment(session, account, status);
    }
  } else if (INTENT_EVENTS.has(envelope.type)) {
    const marked = object.metadata && typeof object.metadata === "object" && (object.metadata as Record<string, unknown>).autopay === "1";
    if (marked) {
      const intent = intentSchema.parse(object);
      payment = {
        id: intent.id,
        status: envelope.type === "payment_intent.payment_failed" ? "FAILED" : stripeIntentStatus(intent.status),
        amountCents: intent.amount,
        currency: intent.currency.toUpperCase(),
        locationId: account,
        referenceId: intent.metadata?.attempt_id ?? null,
      };
    }
  } else if (REFUND_EVENTS.has(envelope.type)) {
    const raw = refundSchema.parse(object);
    const paymentIntent = typeof raw.payment_intent === "string" ? raw.payment_intent : raw.payment_intent?.id ?? null;
    // A refund that names no payment intent cannot be tied to a club payment.
    if (paymentIntent) {
      refund = {
        id: raw.id,
        status: refundStatusWord(raw.status),
        paymentId: paymentIntent,
        amountCents: raw.amount,
        currency: raw.currency.toUpperCase(),
        locationId: account,
        updatedAt: raw.created ? new Date(raw.created * 1000) : null,
      };
    }
  }

  return {
    livemode: envelope.livemode ?? null,
    event: {
      eventId: envelope.id,
      eventType: envelope.type,
      merchantId: account,
      occurredAt: envelope.created ? new Date(envelope.created * 1000) : receivedAt,
      payment,
      refund,
    },
  };
}
