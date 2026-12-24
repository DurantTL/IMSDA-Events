import { z } from "zod";
import { processingFeeForSubtotal } from "@/modules/forms/definition";
import type { ClubPaymentStatus } from "@/modules/club-payments/domain";

/**
 * Club charges and paying them by card (#2094), pure. A charge is one amount a club asks a payer for; it is generic so
 * dues (#2141) and club form fees (#2100) can create charges of their own later. The club chooses per charge whether the
 * payer pays the card fee (default yes), using the same card-fee calculation the event card path uses.
 *
 * Nothing here touches a token, a card or the database. The browser never decides an amount: `quoteClubCharge` is the one
 * owner of what a payment costs, and the pay route calls it on the server every time.
 */

export const CLUB_CHARGE_SOURCE_KINDS = ["MANUAL", "DUES", "FORM_REPLY"] as const;
export type ClubChargeSourceKindKey = (typeof CLUB_CHARGE_SOURCE_KINDS)[number];

export const CLUB_CHARGE_STATUSES = ["OPEN", "PAID", "CANCELLED"] as const;
export type ClubChargeStatusKey = (typeof CLUB_CHARGE_STATUSES)[number];

export const clubChargeStatusLabels: Record<ClubChargeStatusKey, string> = {
  OPEN: "Pending payment",
  PAID: "Paid in full",
  CANCELLED: "Cancelled",
};

export const clubChargeStatusTones: Record<ClubChargeStatusKey, "gold" | "green" | "neutral"> = {
  OPEN: "gold",
  PAID: "green",
  CANCELLED: "neutral",
};

/* ------------------------------ Refunds (#2095) ------------------------------ */

export type ClubChargeRefundState = "NONE" | "PARTIAL" | "FULL";

export const clubChargeRefundLabels: Record<Exclude<ClubChargeRefundState, "NONE">, string> = {
  PARTIAL: "Partly refunded",
  FULL: "Refunded",
};

/**
 * Whether a paid charge has been refunded, none, in part or in full. `paidCents` is what the payer paid in all; a charge
 * counted before it was stored falls back to its price plus the card fee the payer was asked for.
 */
export function chargeRefundState(charge: { amountCents: number; payerPaysCardFee: boolean; paidCents: number | null; refundedCents: number }): ClubChargeRefundState {
  if (charge.refundedCents <= 0) return "NONE";
  const paid = charge.paidCents ?? quoteClubCharge(charge).totalCents;
  return charge.refundedCents >= paid ? "FULL" : "PARTIAL";
}

export const CLUB_CHARGE_DESCRIPTION_MAX = 200;
/** A club charge is a small amount: dues, a fee, a purchase. A larger one is probably a typing mistake. */
export const CLUB_CHARGE_AMOUNT_MAX_CENTS = 500_000;
export const CLUB_CHARGE_AMOUNT_MIN_CENTS = 100;

/** Whether a total can be taken by card: a charge is at least $1.00 and at most a club charge's limit (#2100 uses it for form fees). */
export const canChargeByCard = (cents: number) => cents >= CLUB_CHARGE_AMOUNT_MIN_CENTS && cents <= CLUB_CHARGE_AMOUNT_MAX_CENTS;

/** The conference's card fee terms, the same numbers an event form carries by default: 2.9% plus 30 cents. */
const CLUB_CARD_FEE_TERMS = { percentageBasisPoints: 290, fixedFeeCents: 30 } as const;

/**
 * The card fee on `amountCents` when the payer pays it, grossed up so the club nets its price. This is the event card
 * path's own calculation (`processingFeeForSubtotal`), reused without change.
 */
export function clubCardFeeCents(amountCents: number): number {
  return processingFeeForSubtotal(
    {
      enabled: true,
      currency: "USD",
      paymentMethodFieldKey: "club_charge",
      cardOptionValue: "Card",
      passFeeToRegistrant: true,
      ...CLUB_CARD_FEE_TERMS,
    } as Parameters<typeof processingFeeForSubtotal>[0],
    amountCents,
    true,
  );
}

export type ClubChargeQuote = { amountCents: number; surchargeCents: number; totalCents: number };

export function quoteClubCharge(charge: { amountCents: number; payerPaysCardFee: boolean }): ClubChargeQuote {
  const surchargeCents = charge.payerPaysCardFee ? clubCardFeeCents(charge.amountCents) : 0;
  return { amountCents: charge.amountCents, surchargeCents, totalCents: charge.amountCents + surchargeCents };
}

/* ------------------------------ Can this charge be paid now? ------------------------------ */

export type PayBlockReason =
  | "CHARGE_PAID"
  | "CHARGE_CANCELLED"
  | "NO_CONNECTION"
  | "NOT_APPROVED"
  | "PAUSED"
  | "FEATURE_OFF"
  | "NOT_CONFIGURED";

export const payBlockCopy: Record<PayBlockReason, string> = {
  CHARGE_PAID: "This has already been paid. Thank you.",
  CHARGE_CANCELLED: "This charge was cancelled, so there is nothing to pay.",
  NO_CONNECTION: "Card payment isn't available for this club right now. Please ask the club's director how to pay.",
  NOT_APPROVED: "Card payment isn't available for this club right now. Please ask the club's director how to pay.",
  PAUSED: "Card payment isn't available for this club right now. Please ask the club's director how to pay.",
  FEATURE_OFF: "Card payment isn't available for this club right now. Please ask the club's director how to pay.",
  NOT_CONFIGURED: "Card payment isn't available right now. Please ask the club's director how to pay.",
};

/**
 * Whether a card payment may start for this charge right now, and if not, why. The pay page and the pay route both ask this,
 * so a paused or disconnected club has no card option and no way in. It is asked again on every request: nothing is cached.
 */
export function payAvailability(input: {
  chargeStatus: ClubChargeStatusKey;
  connectionStatus: ClubPaymentStatus | null;
  featureOn: boolean;
  /** Whether the server has everything the club's own payment company needs: its app settings and its webhook signing key. */
  providerConfigured: boolean;
}): { available: true } | { available: false; reason: PayBlockReason } {
  if (input.chargeStatus === "PAID") return { available: false, reason: "CHARGE_PAID" };
  if (input.chargeStatus === "CANCELLED") return { available: false, reason: "CHARGE_CANCELLED" };
  if (!input.connectionStatus || input.connectionStatus === "DISCONNECTED") return { available: false, reason: "NO_CONNECTION" };
  if (input.connectionStatus === "PAUSED") return { available: false, reason: "PAUSED" };
  if (input.connectionStatus !== "APPROVED") return { available: false, reason: "NOT_APPROVED" };
  if (!input.featureOn) return { available: false, reason: "FEATURE_OFF" };
  if (!input.providerConfigured) return { available: false, reason: "NOT_CONFIGURED" };
  return { available: true };
}

/* ------------------------------ Keys and references ------------------------------ */

/** What Square shows against the payment: the club's name and what it was for, never the payer. */
export function clubPaymentNote(clubName: string, description: string): string {
  return `${clubName}: ${description}`.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
}

/** After this long without an answer from Square, an attempt that never got a payment id no longer blocks a new try. */
export const STALE_ATTEMPT_MS = 60 * 60 * 1000;

/* ------------------------------ Input schemas ------------------------------ */

const noControl = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const emptyToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

export const createClubChargeSchema = z.object({
  description: z.string().trim()
    .min(1, "Enter what the charge is for.")
    .max(CLUB_CHARGE_DESCRIPTION_MAX, `What it is for can be at most ${CLUB_CHARGE_DESCRIPTION_MAX} characters.`)
    .refine(noControl, "What it is for can't hold line breaks."),
  amountCents: z.number({ error: "Enter an amount like 25.00." })
    .int("Enter an amount like 25.00.")
    .min(CLUB_CHARGE_AMOUNT_MIN_CENTS, "The amount must be at least $1.00.")
    .max(CLUB_CHARGE_AMOUNT_MAX_CENTS, "That amount is too large. Check the decimal point."),
  payerPaysCardFee: z.boolean({ error: "Choose who pays the card fee." }).default(true),
  rosterMemberId: z.preprocess(emptyToUndefined, z.string().trim().min(1).max(64).optional()),
}).strict();
export type CreateClubChargeInput = z.infer<typeof createClubChargeSchema>;

export const emailClubChargeLinkSchema = z.object({
  recipientEmail: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254, "That email address is too long."),
}).strict();

const uuid = z.string().trim().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "The payment request was not valid. Reload the page and try again.");

/**
 * What the browser sends to pay: a request key and the receipt address, and, for Square only, Square's one-time card token
 * (Stripe's card form is Stripe's own hosted page, so nothing about a card ever reaches this site). Never an amount.
 */
export const payClubChargeSchema = z.object({
  sourceId: z.string().trim().min(1, "Enter your card details.").max(512).optional(),
  requestKey: uuid,
  payerEmail: z.string().trim().toLowerCase().email("Enter an email address for your receipt.").max(254),
  /** Set only when the payer ticks automatic charges (#2366): the wording they were shown, which the server checks. */
  autopay: z.object({ version: z.number().int(), text: z.string().min(1).max(2000) }).strict().optional(),
}).strict();
/** The same request for a Square club, where the card token is required (the original 400 for a missing token). */
export const squarePayClubChargeSchema = payClubChargeSchema.extend({ sourceId: z.string().trim().min(1, "Enter your card details.").max(512) });
export type PayClubChargeInput = z.infer<typeof payClubChargeSchema>;

/** The pay link's token is 32 random bytes, base64url. Anything else is not a token and is refused before any lookup. */
export function isPayToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function clubChargePayPath(token: string): string {
  return `/pay/club/${encodeURIComponent(token)}`;
}

/* ------------------------------ The signed webhook ------------------------------ */

export type ClubWebhookPayment = {
  id: string;
  status: string;
  amountCents: number;
  currency: string;
  locationId: string | null;
  referenceId: string | null;
  /** Other ids the same payment is known by (Stripe: the checkout session, until the payment intent exists). */
  alsoKnownAs?: string[];
};

export type ClubWebhookRefund = {
  id: string;
  status: string;
  paymentId: string;
  amountCents: number;
  currency: string;
  locationId: string | null;
  /** When Square says the refund was last changed, else null (the event's time is used). */
  updatedAt: Date | null;
};

export type ParsedClubWebhook = {
  eventId: string;
  eventType: string;
  merchantId: string | null;
  occurredAt: Date;
  payment: ClubWebhookPayment | null;
  refund: ClubWebhookRefund | null;
};

const paymentSchema = z.object({
  id: z.string().trim().min(1).max(255),
  status: z.string().trim().min(1).max(40),
  amount_money: z.object({ amount: z.number().int().safe(), currency: z.string().trim().min(3).max(3) }),
  location_id: z.string().trim().min(1).max(255).optional(),
  reference_id: z.string().trim().min(1).max(255).optional(),
}).passthrough();

const refundSchema = z.object({
  id: z.string().trim().min(1).max(255),
  status: z.string().trim().min(1).max(40),
  payment_id: z.string().trim().min(1).max(255),
  amount_money: z.object({ amount: z.number().int().safe(), currency: z.string().trim().min(3).max(3) }),
  location_id: z.string().trim().min(1).max(255).optional(),
  updated_at: z.string().datetime({ offset: true }).optional(),
}).passthrough();

const envelopeSchema = z.object({
  event_id: z.string().trim().min(1).max(255),
  type: z.string().trim().min(1).max(120),
  merchant_id: z.string().trim().min(1).max(255).optional(),
  created_at: z.string().datetime({ offset: true }).optional(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }).passthrough(),
}).passthrough();

/** Reads a club-account webhook. Payment events carry a payment and refund events a refund; everything else carries neither. */
export function parseClubWebhook(value: unknown, receivedAt = new Date()): ParsedClubWebhook {
  const envelope = envelopeSchema.parse(value);
  const isPayment = envelope.type === "payment.created" || envelope.type === "payment.updated";
  const raw = isPayment ? paymentSchema.parse((envelope.data.object as Record<string, unknown>).payment) : null;
  const isRefund = envelope.type === "refund.created" || envelope.type === "refund.updated";
  const rawRefund = isRefund ? refundSchema.parse((envelope.data.object as Record<string, unknown>).refund) : null;
  return {
    eventId: envelope.event_id,
    eventType: envelope.type,
    merchantId: envelope.merchant_id ?? null,
    occurredAt: envelope.created_at ? new Date(envelope.created_at) : receivedAt,
    payment: raw
      ? {
        id: raw.id,
        status: raw.status,
        amountCents: raw.amount_money.amount,
        currency: raw.amount_money.currency,
        locationId: raw.location_id ?? null,
        referenceId: raw.reference_id ?? null,
      }
      : null,
    refund: rawRefund
      ? {
        id: rawRefund.id,
        status: rawRefund.status,
        paymentId: rawRefund.payment_id,
        amountCents: rawRefund.amount_money.amount,
        currency: rawRefund.amount_money.currency,
        locationId: rawRefund.location_id ?? null,
        updatedAt: rawRefund.updated_at ? new Date(rawRefund.updated_at) : null,
      }
      : null,
  };
}

export const CLUB_WEBHOOK_OUTCOMES = [
  "APPLIED",
  "ALREADY_APPLIED",
  "PROGRESS",
  "FAILED_PAYMENT",
  "UNMATCHED",
  "MERCHANT_MISMATCH",
  "AMOUNT_MISMATCH",
  "DUPLICATE_PAYMENT",
  "CHARGE_CANCELLED",
  "REFUND_APPLIED",
  "REFUND_NOT_COMPLETED",
  "REFUND_EXCEEDS_PAYMENT",
  "REFUND_OF_REVIEWED_PAYMENT",
  "IGNORED",
] as const;
export type ClubWebhookOutcome = (typeof CLUB_WEBHOOK_OUTCOMES)[number];
