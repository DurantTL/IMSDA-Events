/** One check or cash across several registrations (#118): the pure rules, shared by the screen and the server. */
import { z } from "zod";

export const splitPaymentSchema = z.object({
  amountCents: z.number().int().positive().max(100_000_000),
  method: z.enum(["CASH", "CHECK"]),
  reference: z.string().trim().max(120).default(""),
  reason: z.string().trim().min(3, "A reason is required.").max(300),
  portions: z.array(z.object({
    registrationId: z.string().min(1).max(100),
    amountCents: z.number().int().positive().max(10_000_000),
  }).strict())
    .min(2, "Choose at least two registrations. For one registration, use Record payment.")
    .max(50, "Record at most 50 registrations at a time.")
    .refine((portions) => new Set(portions.map((portion) => portion.registrationId)).size === portions.length, "Each registration can be listed once."),
  /** One per reviewed payment; reused on every retry of it. */
  idempotencyKey: z.string().trim().min(8).max(100),
}).strict().refine(
  (input) => input.portions.reduce((total, portion) => total + portion.amountCents, 0) <= input.amountCents,
  { message: "The shares add up to more than the amount received.", path: ["portions"] },
);

export type SplitPaymentInput = z.infer<typeof splitPaymentSchema>;

/** What was received and is on no registration. */
export function unallocatedCents(amountCents: number, shareCents: readonly number[]) {
  return amountCents - shareCents.reduce((total, share) => total + share, 0);
}
