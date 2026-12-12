/**
 * The optional club ledger (#1693), pure. A club's director and deputy record money in and out with a category and a
 * date, and see a running balance. It is record-keeping only: nothing here takes or sends a payment.
 *
 * Amounts are whole cents (always positive; the kind says which way the money went). Dates are calendar dates
 * (YYYY-MM-DD) as text, in the conference time zone for "today", so no zone arithmetic can move a line to another year.
 * A line is voided, never deleted: a voided line stays in the list with its reason and no longer counts anywhere.
 */

import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { calendarDateIn, isCalendarDate } from "@/modules/calendar/domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_LEDGER_FEATURE_KEY = "club-ledger";

export const CLUB_LEDGER_KINDS = ["INCOME", "EXPENSE"] as const;
export type ClubLedgerKind = (typeof CLUB_LEDGER_KINDS)[number];

export const clubLedgerKindLabels: Record<ClubLedgerKind, string> = {
  INCOME: "Money in",
  EXPENSE: "Money out",
};

/** The suggested categories. A line picks one; "Other" is for anything else. */
export const CLUB_LEDGER_CATEGORIES = [
  "Dues",
  "Fundraising",
  "Donation",
  "Event fees",
  "Supplies",
  "Food",
  "Transportation",
  "Uniforms",
  "Equipment",
  "Other",
] as const;
export type ClubLedgerCategory = (typeof CLUB_LEDGER_CATEGORIES)[number];

export const CLUB_LEDGER_DESCRIPTION_MAX = 200;
export const CLUB_LEDGER_COUNTERPARTY_MAX = 120;
export const CLUB_LEDGER_VOID_REASON_MAX = 200;
/** $100,000.00: far above what a club handles in one line, so a slipped decimal point is caught. */
export const CLUB_LEDGER_AMOUNT_MAX_CENTS = 10_000_000;
export const CLUB_LEDGER_FIRST_YEAR = 2000;
export const CLUB_LEDGER_LAST_YEAR = 2100;

/** Who sees and changes the ledger: the director and deputy (the club-profile capability). Nobody else, and no one outside the club. */
export function canUseClubLedger(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

export function isClubLedgerDate(value: string) {
  if (!isCalendarDate(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= CLUB_LEDGER_FIRST_YEAR && year <= CLUB_LEDGER_LAST_YEAR;
}

export function isValidLedgerAmountCents(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= CLUB_LEDGER_AMOUNT_MAX_CENTS;
}

/**
 * Whole cents from what a person typed as dollars: "12", "12.5", "12.50", "$1,234.50". Null for anything else (empty,
 * negative, more than two decimals, letters), so the form can say "Enter an amount like 25.00".
 */
export function dollarsToCents(text: string): number | null {
  const cleaned = text.trim().replace(/^\$/, "").replace(/,/g, "");
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0") || "0");
  return Number.isSafeInteger(cents) ? cents : null;
}

/** "25.00" from 2500, for filling an edit form. */
export function centsToDollarsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** Today's calendar date (YYYY-MM-DD) in the conference time zone. */
export function conferenceToday(now: Date): string {
  return calendarDateIn(now, CONFERENCE_TIME_ZONE);
}

export function conferenceYear(now: Date): number {
  return Number(conferenceToday(now).slice(0, 4));
}

/** The year in `?year=YYYY`, or undefined: the page falls back to the current conference year. */
export function parseLedgerYear(value: string | string[] | undefined): number | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  if (typeof single !== "string" || !/^\d{4}$/.test(single)) return undefined;
  const year = Number(single);
  return year >= CLUB_LEDGER_FIRST_YEAR && year <= CLUB_LEDGER_LAST_YEAR ? year : undefined;
}

export type LedgerRow = {
  id: string;
  kind: ClubLedgerKind;
  amountCents: number;
  occurredOn: string;
  category: string;
  description: string;
  counterparty: string | null;
  voidedAt: Date | null;
  voidReason: string | null;
  createdAt: Date;
  /** The roster member a dues payment was recorded for (#1693, piece 2); null or missing for every other line. */
  duesRosterMemberId?: string | null;
  /** The label and type of the paper receipt attached to the line (#1693, piece 3); null or missing when there is none. */
  receiptFileName?: string | null;
  receiptContentType?: string | null;
};

export type LedgerEntryView = LedgerRow & {
  /** The signed effect on the balance: plus for money in, minus for money out; 0 for a voided line. */
  signedCents: number;
  /** The club's balance after this line, counting every earlier line; null for a voided line, which counts for nothing. */
  runningBalanceCents: number | null;
  isVoided: boolean;
};

export type LedgerSummary = { incomeCents: number; expenseCents: number; balanceCents: number };

const signed = (row: Pick<LedgerRow, "kind" | "amountCents" | "voidedAt">) =>
  row.voidedAt ? 0 : row.kind === "INCOME" ? row.amountCents : -row.amountCents;

/** Money in, money out and the balance of the lines given. Voided lines count for nothing. */
export function summarizeLedger(rows: Array<Pick<LedgerRow, "kind" | "amountCents" | "voidedAt">>): LedgerSummary {
  let incomeCents = 0;
  let expenseCents = 0;
  for (const row of rows) {
    if (row.voidedAt) continue;
    if (row.kind === "INCOME") incomeCents += row.amountCents;
    else expenseCents += row.amountCents;
  }
  return { incomeCents, expenseCents, balanceCents: incomeCents - expenseCents };
}

/** Oldest first: date, then the order they were added, then id, so the running balance is stable. */
function chronological(a: LedgerRow, b: LedgerRow) {
  return a.occurredOn.localeCompare(b.occurredOn) || a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id);
}

export const ledgerYearOf = (date: string) => Number(date.slice(0, 4));

export type ClubLedgerYearView = {
  year: number;
  /** Every year with a line, plus the current year, newest first, for the filter. */
  years: number[];
  /** The balance carried in from earlier years (voided lines excluded). */
  openingBalanceCents: number;
  /** Money in, money out and balance for the chosen year only. */
  summary: LedgerSummary;
  /** The balance at the end of the chosen year: the carried-in balance plus the year's own. */
  closingBalanceCents: number;
  /** The chosen year's lines, newest first, each with the running balance after it. */
  entries: LedgerEntryView[];
};

/**
 * The chosen year's view from every line the club has (earlier years only feed the carried-in balance). The running
 * balance starts from that carried-in balance and is figured oldest first, then listed newest first.
 */
export function buildClubLedgerYear(rows: LedgerRow[], year: number, currentYear: number): ClubLedgerYearView {
  const years = [...new Set([...rows.map((row) => ledgerYearOf(row.occurredOn)), currentYear, year])].sort((a, b) => b - a);
  const before = rows.filter((row) => ledgerYearOf(row.occurredOn) < year);
  const inYear = rows.filter((row) => ledgerYearOf(row.occurredOn) === year).sort(chronological);
  const openingBalanceCents = summarizeLedger(before).balanceCents;
  let balance = openingBalanceCents;
  const entries: LedgerEntryView[] = inYear.map((row) => {
    const effect = signed(row);
    balance += effect;
    return { ...row, signedCents: effect, runningBalanceCents: row.voidedAt ? null : balance, isVoided: row.voidedAt !== null };
  });
  const summary = summarizeLedger(inYear);
  return { year, years, openingBalanceCents, summary, closingBalanceCents: openingBalanceCents + summary.balanceCents, entries: entries.reverse() };
}
