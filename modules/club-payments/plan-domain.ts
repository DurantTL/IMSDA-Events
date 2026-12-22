import { z } from "zod";
import { isCalendarDate } from "@/modules/calendar/domain";
import { CLUB_CHARGE_AMOUNT_MAX_CENTS, createClubChargeSchema } from "@/modules/club-payments/charge-domain";

/**
 * Club payment plans (#2289), pure: a club charge split into 2 to 6 dated parts. The server splits the total with
 * `splitPlanTotal`; the form uses the same function only to show the director the parts before saving.
 */

export const PLAN_PARTS_MIN = 2;
export const PLAN_PARTS_MAX = 6;
export const PLAN_PART_MIN_CENTS = 1000;
/** Days after the first email before the one reminder. */
export const PLAN_REMINDER_AFTER_DAYS = 7;
/** At most this many emails in one sweep; the rest go on the next. */
export const PLAN_EMAIL_RUN_CAP = 100;

/** Equal parts, with the leftover cents on the first. */
export function splitPlanTotal(totalCents: number, partCount: number): number[] {
  const each = Math.floor(totalCents / partCount);
  const parts = Array.from({ length: partCount }, () => each);
  parts[0] = totalCents - each * (partCount - 1);
  return parts;
}

export const createClubPaymentPlanSchema = z.object({
  description: createClubChargeSchema.shape.description,
  totalCents: z.number({ error: "Enter an amount like 100.00." })
    .int("Enter an amount like 100.00.")
    .max(CLUB_CHARGE_AMOUNT_MAX_CENTS, "That amount is too large. Check the decimal point."),
  payerPaysCardFee: createClubChargeSchema.shape.payerPaysCardFee,
  rosterMemberId: createClubChargeSchema.shape.rosterMemberId,
  payerEmail: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254, "That email address is too long."),
  dueDates: z.array(z.string().refine(isCalendarDate, "Choose a date."))
    .min(PLAN_PARTS_MIN, `A plan has at least ${PLAN_PARTS_MIN} payments.`)
    .max(PLAN_PARTS_MAX, `A plan has at most ${PLAN_PARTS_MAX} payments.`),
}).strict().superRefine((plan, context) => {
  if (plan.totalCents < PLAN_PART_MIN_CENTS * plan.dueDates.length) {
    context.addIssue({ code: "custom", path: ["totalCents"], message: "Each payment must be at least $10.00. Use a larger total or fewer payments." });
  }
  plan.dueDates.forEach((date, index) => {
    if (index > 0 && date <= plan.dueDates[index - 1]!) {
      context.addIssue({ code: "custom", path: ["dueDates", index], message: "Each due date must be after the one before it." });
    }
  });
});
export type CreateClubPaymentPlanInput = z.infer<typeof createClubPaymentPlanSchema>;
