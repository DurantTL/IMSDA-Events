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
