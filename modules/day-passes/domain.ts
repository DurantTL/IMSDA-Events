import { z } from "zod";

/**
 * Optional day passes (#1706). Pure rules only; the database work is in `repository.ts`.
 *
 * Nothing here is a price, a quantity or a hold time: staff with finance access set every one of them, and with none set
 * nothing is for sale. An order is placed without naming each person; it is unpaid until staff record a payment taken
 * outside the site, and an unpaid order holds its passes only for the time staff set.
 */

export const DAY_PASSES_MODULE_KEY = "day-passes" as const;

export type DayPassOrderStatusValue = "PENDING" | "PAID" | "CANCELLED";
export type DayPassDisplayStatus = DayPassOrderStatusValue | "HOLD_EXPIRED";

export const dayPassStatusWords: Record<DayPassDisplayStatus, string> = {
  PENDING: "Unpaid, held",
  PAID: "Paid",
  CANCELLED: "Cancelled",
  HOLD_EXPIRED: "Hold expired",
};

export const HOLD_MINUTES_MIN = 5;
export const HOLD_MINUTES_MAX = 10080;
export const MAX_PER_TYPE_PER_ORDER = 20;
export const MAX_TYPES_PER_ORDER = 10;

const clientRequestId = z.string().trim().uuid("Reload the page and try again.");
const isoDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date the pass is valid.").refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, "Enter a real date.");

export const MAX_UNPAID_PER_EMAIL_MAX = 200;

export const dayPassSettingsSchema = z.object({
  holdMinutes: z.number({ error: "Enter how many minutes an unpaid order holds its passes." }).int("Use a whole number of minutes.")
    .min(HOLD_MINUTES_MIN, `Hold for at least ${HOLD_MINUTES_MIN} minutes.`)
    .max(HOLD_MINUTES_MAX, "Hold for no more than 7 days (10080 minutes)."),
  /** The most unpaid passes one buyer email may hold at once. No default: nothing is on sale until staff set it. */
  maxUnpaidPerEmail: z.number({ error: "Enter the most unpaid passes one buyer may hold at once." }).int("Use a whole number.")
    .min(1, "Enter at least 1.").max(MAX_UNPAID_PER_EMAIL_MAX, `Enter ${MAX_UNPAID_PER_EMAIL_MAX} or fewer.`),
}).strict();
export type DayPassSettingsInput = z.infer<typeof dayPassSettingsSchema>;

const typeFields = {
  name: z.string().trim().min(2, "Enter a name for the pass.").max(80, "Keep the name under 80 characters."),
  validOn: isoDate,
  priceCents: z.number({ error: "Enter the price." }).int("Enter the price in whole cents.").min(1, "Enter a price above zero.").max(1_000_000, "That price is too high."),
  quantityLimit: z.number({ error: "Enter how many passes can be sold." }).int("Use a whole number.").min(1, "Enter at least 1.").max(100_000, "That limit is too high."),
};

const unpaidHoldLimit = z.number({ error: "Enter how many of this pass unpaid orders may hold at once." }).int("Use a whole number.").min(1, "Enter at least 1.").max(100_000, "That limit is too high.");

export const dayPassTypeCreateSchema = z.object({ ...typeFields, unpaidHoldLimit }).strict().refine((value) => value.unpaidHoldLimit <= value.quantityLimit, { path: ["unpaidHoldLimit"], message: "The unpaid hold limit can't be above the quantity limit." });
export const dayPassTypeUpdateSchema = z.object({
  name: typeFields.name.optional(),
  validOn: typeFields.validOn.optional(),
  priceCents: typeFields.priceCents.optional(),
  quantityLimit: typeFields.quantityLimit.optional(),
  unpaidHoldLimit: unpaidHoldLimit.optional(),
  isActive: z.boolean().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Nothing to change.");
export type DayPassTypeCreateInput = z.infer<typeof dayPassTypeCreateSchema>;
export type DayPassTypeUpdateInput = z.infer<typeof dayPassTypeUpdateSchema>;

/** The public order: a buyer and quantities by type, never a name per pass. `website` is the honeypot. */
export const dayPassPublicOrderSchema = z.object({
  clientRequestId,
  buyerName: z.string().trim().min(2, "Enter your name.").max(120, "Keep the name under 120 characters."),
  buyerEmail: z.string().trim().toLowerCase().email("Enter a valid email address.").max(160, "Keep the email under 160 characters."),
  items: z.array(z.object({
    typeId: z.string().trim().min(1).max(64),
    quantity: z.number().int("Use a whole number.").min(1, "Enter at least 1.").max(MAX_PER_TYPE_PER_ORDER, `Order at most ${MAX_PER_TYPE_PER_ORDER} of one pass at a time.`),
  }).strict()).min(1, "Choose at least one pass.").max(MAX_TYPES_PER_ORDER, "Too many different passes in one order."),
  website: z.literal("").optional(),
}).strict().superRefine((value, ctx) => {
  const seen = new Set<string>();
  for (const item of value.items) {
    if (seen.has(item.typeId)) ctx.addIssue({ code: "custom", path: ["items"], message: "Each pass can be listed once." });
    seen.add(item.typeId);
  }
});
export type DayPassPublicOrderInput = z.infer<typeof dayPassPublicOrderSchema>;

export const DAY_PASS_RECORDED_METHOD_LABELS = { CASH: "Cash", CHECK: "Check", CARD_REFERENCE: "Card (Square)" } as const;
export type DayPassRecordedMethod = keyof typeof DAY_PASS_RECORDED_METHOD_LABELS;

const cancelReason = z.string().trim().min(3, "Enter a reason.").max(300, "Keep the reason under 300 characters.");
export const dayPassOrderActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("MARK_PAID"),
    clientRequestId,
    method: z.enum(["CASH", "CHECK", "CARD_REFERENCE"]),
    /** The check number, or the Square receipt or transaction reference. */
    reference: z.string().trim().max(60, "Keep the reference under 60 characters.").optional(),
  }).strict(),
  // `emailReason`: sent by a page that says the reason is emailed. Without it nothing is emailed.
  z.object({ action: z.literal("CANCEL"), clientRequestId, reason: cancelReason, emailReason: z.boolean().optional() }).strict(),
  /** Removes the buyer's name and email from an order that was never paid (cancelled, or its hold ended). */
  z.object({ action: z.literal("CLEAR_BUYER"), clientRequestId }).strict(),
]).superRefine((value, ctx) => {
  if (value.action === "MARK_PAID" && value.method === "CHECK" && !value.reference) ctx.addIssue({ code: "custom", path: ["reference"], message: "Enter the check number." });
  if (value.action === "MARK_PAID" && value.method === "CARD_REFERENCE" && !value.reference) ctx.addIssue({ code: "custom", path: ["reference"], message: "Enter the Square receipt or transaction reference." });
});
export type DayPassOrderActionInput = z.infer<typeof dayPassOrderActionSchema>;

/** Whether an unpaid order still holds its passes. A paid order always counts; a cancelled one never does. */
export function holdsPasses(order: { status: DayPassOrderStatusValue; holdExpiresAt: Date }, now: Date) {
  if (order.status === "PAID") return true;
  return order.status === "PENDING" && order.holdExpiresAt.getTime() > now.getTime();
}

export function displayStatus(order: { status: DayPassOrderStatusValue; holdExpiresAt: Date }, now: Date): DayPassDisplayStatus {
  if (order.status === "PENDING" && order.holdExpiresAt.getTime() <= now.getTime()) return "HOLD_EXPIRED";
  return order.status;
}

export function holdExpiresAt(now: Date, holdMinutes: number) {
  return new Date(now.getTime() + holdMinutes * 60_000);
}

/** Passes still available: the limit less what paid and live-held orders have, never below zero. */
export function remainingPasses(quantityLimit: number, held: number) {
  return Math.max(0, quantityLimit - held);
}

/** Today's date (YYYY-MM-DD) in the event's time zone. A pass can be bought until the end of its valid day there. */
export function todayInZone(now: Date, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function isDayPassOnSale(type: { isActive: boolean; validOn: string }, today: string) {
  return type.isActive && type.validOn >= today;
}

export function dayPassPaymentLine(order: { status: DayPassOrderStatusValue; method: string | null; reference: string | null }) {
  if (order.status !== "PAID") return null;
  if (order.method === "CHECK") return order.reference ? `Check #${order.reference}` : "Check";
  if (order.method === "CARD_REFERENCE") return order.reference ? `Card (Square), ref ${order.reference}` : "Card (Square)";
  if (order.method === "CASH") return "Cash";
  return "Recorded";
}

export function formatDayPassDate(isoDay: string) {
  const [year, month, day] = isoDay.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year!, month! - 1, day!)));
}

export type DayPassActionRefusal = { ok: false; code: "ORDER_NOT_ACTIONABLE" | "PAID_ORDER_NEEDS_REFUND"; message: string };

/** What an action does to an order in this status. A paid order is never cancelled here: that is a refund, a human step. */
export function planDayPassOrderAction(action: "MARK_PAID" | "CANCEL", from: DayPassOrderStatusValue): { ok: true; to: DayPassOrderStatusValue } | DayPassActionRefusal {
  if (from === "PENDING") return { ok: true, to: action === "MARK_PAID" ? "PAID" : "CANCELLED" };
  if (action === "CANCEL" && from === "PAID") {
    return { ok: false, code: "PAID_ORDER_NEEDS_REFUND", message: "A paid order can't be cancelled here. Cancelling a paid order means a refund, which is handled separately by a finance administrator." };
  }
  return { ok: false, code: "ORDER_NOT_ACTIONABLE", message: `This order is already marked "${dayPassStatusWords[from]}", so that can't be done. Reload the page to see its current state.` };
}

export function formatDayPassMoney(cents: number) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
}

/** "12", "12.5" or "12.50" to whole cents; null for anything else (a sign, a comma, three decimals, or empty). */
export function dollarsToCents(text: string) {
  const match = /^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export function centsToDollarsText(cents: number) {
  return (cents / 100).toFixed(2);
}

/** Whether buyer details may be cleared: only an order that was never paid and no longer holds passes. */
export function canClearBuyer(order: { status: DayPassOrderStatusValue; holdExpiresAt: Date; paidAt: Date | null; buyerClearedAt: Date | null }, now: Date) {
  if (order.paidAt !== null || order.status === "PAID" || order.buyerClearedAt !== null) return false;
  return order.status === "CANCELLED" || order.holdExpiresAt.getTime() <= now.getTime();
}

/** A pass date must fall on one of the event's own days, in the event's time zone. */
export function dayWithinEvent(validOn: string, startsAt: Date, endsAt: Date, timeZone: string) {
  return validOn >= todayInZone(startsAt, timeZone) && validOn <= todayInZone(endsAt, timeZone);
}

/** "text" for a status chip: the shared `.status-chip` colour class beside the words. */
export const dayPassStatusTone: Record<DayPassDisplayStatus, "green" | "gold" | "neutral" | "coral"> = {
  PAID: "green",
  PENDING: "gold",
  HOLD_EXPIRED: "coral",
  CANCELLED: "neutral",
};

/** Buyer name and email are deleted from every order this many days after the event ends (owner decision, December 22). */
export const DAY_PASS_BUYER_RETENTION_DAYS = 90;

/** A coarse database filter: nothing that ended after this moment can be due. The exact test is `dayPassRetentionCutoffDay`. */
export function dayPassRetentionCutoff(now: Date) {
  return new Date(now.getTime() - DAY_PASS_BUYER_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * The calendar date (YYYY-MM-DD, event time zone) `DAY_PASS_BUYER_RETENTION_DAYS` days before today. Buyer details are due
 * only when the event's last day AND every pass date on the order are before it. Dates, not moments, because an event with
 * no end time is stored at noon UTC on its last day.
 */
export function dayPassRetentionCutoffDay(now: Date, timeZone: string) {
  const day = new Date(`${todayInZone(now, timeZone)}T00:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() - DAY_PASS_BUYER_RETENTION_DAYS);
  return day.toISOString().slice(0, 10);
}
