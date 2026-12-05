import { z } from "zod";
import {
  CLUB_LEDGER_AMOUNT_MAX_CENTS,
  CLUB_LEDGER_CATEGORIES,
  CLUB_LEDGER_COUNTERPARTY_MAX,
  CLUB_LEDGER_DESCRIPTION_MAX,
  CLUB_LEDGER_KINDS,
  CLUB_LEDGER_VOID_REASON_MAX,
  isClubLedgerDate,
} from "@/modules/club-ledger/domain";
import {
  CLUB_DUES_CHECK_NUMBER_MAX,
  CLUB_DUES_IDEMPOTENCY_KEY_MAX,
  CLUB_DUES_MEMBER_TYPES,
  CLUB_DUES_METHODS,
  isClubYear,
} from "@/modules/club-ledger/dues-domain";

const noControl = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);

const emptyToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const line = (label: string, max: number) => z.string().trim()
  .min(1, `Enter ${label.toLowerCase()}.`)
  .max(max, `${label} can be at most ${max} characters.`)
  .refine(noControl, `${label} can't hold line breaks.`);

/** One ledger line as the routes take it: the amount is whole cents (the page turns the dollars typed into cents). */
export const clubLedgerEntrySchema = z.object({
  kind: z.enum(CLUB_LEDGER_KINDS, { error: "Choose Money in or Money out." }),
  amountCents: z.number({ error: "Enter an amount like 25.00." })
    .int("Enter an amount like 25.00.")
    .min(1, "The amount must be more than $0.00.")
    .max(CLUB_LEDGER_AMOUNT_MAX_CENTS, "That amount is too large. Check the decimal point."),
  occurredOn: z.string().trim().refine(isClubLedgerDate, "Enter a date."),
  category: z.enum(CLUB_LEDGER_CATEGORIES, { error: "Choose a category." }),
  description: line("A description", CLUB_LEDGER_DESCRIPTION_MAX),
  counterparty: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(CLUB_LEDGER_COUNTERPARTY_MAX, `The name can be at most ${CLUB_LEDGER_COUNTERPARTY_MAX} characters.`).refine(noControl, "The name can't hold line breaks.").optional(),
  ),
}).strict();

export type ClubLedgerEntryInput = z.infer<typeof clubLedgerEntrySchema>;

export const clubLedgerVoidSchema = z.object({
  reason: line("A reason", CLUB_LEDGER_VOID_REASON_MAX),
}).strict();

export type ClubLedgerVoidInput = z.infer<typeof clubLedgerVoidSchema>;

const duesAmount = (message: string) => z.number({ error: message })
  .int(message)
  .min(0, "The amount can't be less than $0.00.")
  .max(CLUB_LEDGER_AMOUNT_MAX_CENTS, "That amount is too large. Check the decimal point.");

/** The club's dues for a club year (#1693): one amount, and optionally an amount per member type (null or missing means the club's amount). */
export const clubDuesSettingSchema = z.object({
  clubYear: z.string().trim().refine(isClubYear, "Choose a club year like 2026-27."),
  defaultAmountCents: duesAmount("Enter an amount like 25.00."),
  typeAmountsCents: z.object(Object.fromEntries(CLUB_DUES_MEMBER_TYPES.map((type) => [type, duesAmount("Enter an amount like 25.00.").nullable().optional()])) as Record<(typeof CLUB_DUES_MEMBER_TYPES)[number], z.ZodOptional<z.ZodNullable<z.ZodNumber>>>).strict().optional(),
}).strict();

export type ClubDuesSettingInput = z.infer<typeof clubDuesSettingSchema>;

/** One member's own dues amount, or null to go back to the club's amount (zero waives their dues). */
export const clubDuesMemberAmountSchema = z.object({
  amountCents: duesAmount("Enter an amount like 25.00.").nullable(),
}).strict();

export type ClubDuesMemberAmountInput = z.infer<typeof clubDuesMemberAmountSchema>;

/** A dues payment for one member. `idempotencyKey` is made by the form once per payment, so a double submit adds one line. */
export const clubDuesPaymentSchema = z.object({
  amountCents: z.number({ error: "Enter an amount like 25.00." })
    .int("Enter an amount like 25.00.")
    .min(1, "The amount must be more than $0.00.")
    .max(CLUB_LEDGER_AMOUNT_MAX_CENTS, "That amount is too large. Check the decimal point."),
  occurredOn: z.string().trim().refine(isClubLedgerDate, "Enter a date."),
  method: z.enum(CLUB_DUES_METHODS, { error: "Choose cash, check or other." }),
  checkNumber: z.preprocess(
    emptyToUndefined,
    z.string().trim().max(CLUB_DUES_CHECK_NUMBER_MAX, `The check number can be at most ${CLUB_DUES_CHECK_NUMBER_MAX} characters.`).refine(noControl, "The check number can't hold line breaks.").optional(),
  ),
  idempotencyKey: z.string().trim().min(8, "Reload the page and try again.").max(CLUB_DUES_IDEMPOTENCY_KEY_MAX, "Reload the page and try again.").regex(/^[A-Za-z0-9_-]+$/, "Reload the page and try again."),
}).strict().refine((value) => value.method === "CHECK" || value.checkNumber === undefined, { path: ["checkNumber"], message: "A check number is only for a check." });

export type ClubDuesPaymentInput = z.infer<typeof clubDuesPaymentSchema>;
