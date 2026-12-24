import { addDays, calendarDateIn, formatLongDate } from "@/modules/calendar/domain";
import { formatCents } from "@/modules/payments/format-cents";

/**
 * Automatic charging of club payment plan parts (#2366), pure. Off unless the server setting `CLUB_AUTOPAY_ENABLED` is
 * exactly "true": off means no opt-in box, no extra Square permissions and no charge. Stopping always works.
 */

export function clubAutopayEnabled(source: Record<string, string | undefined> = process.env): boolean {
  return source.CLUB_AUTOPAY_ENABLED?.trim() === "true";
}

/** Only these companies can save a card for later. A PayPal plan stays on pay links. */
export function providerCanAutopay(provider: string): boolean {
  return provider === "SQUARE" || provider === "STRIPE";
}

/** What Square asks for on top of the usual permissions before a card can be saved. */
export const SQUARE_AUTOPAY_SCOPES = ["CUSTOMERS_WRITE", "CUSTOMERS_READ"] as const;

export const AUTOPAY_CONSENT_VERSION = 1;
/** Days after a refused charge before the one retry. */
export const AUTOPAY_RETRY_DAYS = 3;
/** Tries per part, the first included. */
export const AUTOPAY_MAX_TRIES = 2;
/** Stripe keeps an idempotency key at least 24 hours, so the same request is only sent again well inside that. */
export const STRIPE_RESEND_MAX_MS = 23 * 60 * 60 * 1000;
/** Sends the company would not accept (not the card's fault) before a part goes back to its pay link. */
export const AUTOPAY_MAX_NOT_SENT = 3;
/** A part this many days past its due date is no longer charged: it goes back to its pay link. */
export const AUTOPAY_MAX_LATE_DAYS = 7;
/** Parts looked at in one sweep. */
export const AUTOPAY_ITEM_BATCH = 200;
/** Stopped permissions whose saved card is removed at the company in one sweep. */
export const AUTOPAY_CARD_REMOVAL_CAP = 10;
/** How long an unanswered send waits before it is repeated. */
export const AUTOPAY_RESEND_AFTER_MS = 10 * 60 * 1000;
/** A card that still cannot be saved after this long is given up. */
export const AUTOPAY_SETUP_GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** At most this many charges in one sweep, and no new one after the budget; the rest go on the next. */
export const AUTOPAY_CHARGE_CAP = 20;
export const AUTOPAY_BUDGET_MS = 30_000;

export type AutopayStopReason = "PAYER" | "DIRECTOR" | "PLAN_CANCELLED" | "DISCONNECTED" | "COMPLETED";

/** Why automatic charging of one part ended. `PAY_LINK_SENT`: its ordinary pay link was emailed first. */
export type AutopayGiveUpReason = "DECLINED" | "AMOUNT_CHANGED" | "TOO_LATE" | "UNCONFIRMED" | "NOT_ACCEPTED" | "PAY_LINK_SENT";

/** Failure codes of attempts that did not charge and do not count as a try start with this. */
export const AUTOPAY_NOT_SENT_PREFIX = "NOT_SENT_";

/** Square's error codes that mean the card itself was refused. Anything else is our side or the connection. */
export const SQUARE_CARD_REFUSALS: ReadonlySet<string> = new Set([
  "CARD_DECLINED", "GENERIC_DECLINE", "CARD_DECLINED_CALL_ISSUER", "CARD_DECLINED_VERIFICATION_REQUIRED", "CARD_EXPIRED", "BAD_EXPIRATION",
  "INVALID_EXPIRATION", "INVALID_CARD", "INVALID_ACCOUNT", "CVV_FAILURE", "VERIFY_CVV_FAILURE", "ADDRESS_VERIFICATION_FAILURE", "VERIFY_AVS_FAILURE",
  "VOICE_FAILURE", "CARDHOLDER_INSUFFICIENT_PERMISSIONS", "EXPIRATION_FAILURE", "INVALID_EXPIRATION_DATE", "INVALID_EXPIRATION_YEAR", "INVALID_PIN",
  "CHIP_INSERTION_REQUIRED", "ACCOUNT_UNUSABLE", "BUYER_REFUSED_PAYMENT", "UNSUPPORTED_CARD_BRAND",
  "INSUFFICIENT_FUNDS", "CARD_NOT_SUPPORTED", "TRANSACTION_LIMIT", "PAYMENT_LIMIT_EXCEEDED", "ALLOWABLE_PIN_TRIES_EXCEEDED", "PAN_FAILURE", "INVALID_POSTAL_CODE",
]);

export type ConsentItem = { chargeId: string; dueDate: string; totalCents: number };

/** The list the payer agrees to, in the order of the dates. */
export function consentSchedule(items: readonly { dueDate: string; totalCents: number }[]): string {
  return [...items]
    .sort((left, right) => left.dueDate.localeCompare(right.dueDate))
    .map((item) => `${formatLongDate(item.dueDate)}: ${formatCents(item.totalCents)}`)
    .join("; ");
}

/** The approved consent wording, version 1. Change the version if the words ever change. */
export function consentText(clubName: string, items: readonly { dueDate: string; totalCents: number }[]): string {
  return `I allow ${clubName} to save my card and charge it these amounts on these dates: ${consentSchedule(items)}. I can stop future charges at any time with the link in my emails. Stopping does not refund what I have paid, and I still owe the rest to the club. If a charge is declined, it will be tried once more after ${AUTOPAY_RETRY_DAYS} days, and then I will be emailed a link to pay.`;
}

/** The day a refused charge is tried again, counted in Central calendar days. */
export function retryDate(refusedAt: Date): string {
  return addDays(calendarDateIn(refusedAt), AUTOPAY_RETRY_DAYS);
}

/** "Visa ending 1111". Never more of the number than the last four digits. */
export function cardLabel(brand: string | null | undefined, last4: string | null | undefined): string {
  const name = (brand ?? "").replace(/[_-]+/g, " ").trim().toLowerCase().replace(/\b[a-z]/g, (letter) => letter.toUpperCase()) || "Card";
  const digits = /^\d{4}$/.test(last4 ?? "") ? last4 : null;
  return (digits ? `${name} ending ${digits}` : name).slice(0, 60);
}

export function autopayStopPath(token: string): string {
  return `/pay/club/stop/${encodeURIComponent(token)}`;
}
