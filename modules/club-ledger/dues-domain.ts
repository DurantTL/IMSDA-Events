/**
 * Club dues, receipts and the year-end summary for the optional club ledger (#1693, piece 2), pure.
 *
 * The club sets one dues amount for a club year (September to August, "2026-27"), and may set a different amount for a
 * roster member type (youth, staff, adult, underage). A member's own amount beats both; zero waives it. Recording a
 * payment adds an income line in the ledger linked to that member, so the ledger stays the one source of truth: what a
 * member has paid is the sum of that member's dues lines that are not voided, and voiding a line un-pays it. Payments may
 * be partial. Amounts are whole cents.
 */

import { CLUB_LEDGER_AMOUNT_MAX_CENTS, CLUB_LEDGER_CATEGORIES, ledgerYearOf, type LedgerRow } from "@/modules/club-ledger/domain";

export const CLUB_DUES_CATEGORY = "Dues";

export const CLUB_DUES_MEMBER_TYPES = ["YOUTH", "STAFF", "ADULT", "UNDERAGE"] as const;
export type ClubDuesMemberType = (typeof CLUB_DUES_MEMBER_TYPES)[number];

export const clubDuesMemberTypeLabels: Record<ClubDuesMemberType, string> = {
  YOUTH: "Youth",
  STAFF: "Staff",
  ADULT: "Adult",
  UNDERAGE: "Underage",
};

export const CLUB_DUES_METHODS = ["CASH", "CHECK", "OTHER"] as const;
export type ClubDuesMethod = (typeof CLUB_DUES_METHODS)[number];

export const clubDuesMethodLabels: Record<ClubDuesMethod, string> = { CASH: "Cash", CHECK: "Check", OTHER: "Other" };

export const CLUB_DUES_CHECK_NUMBER_MAX = 40;
export const CLUB_DUES_IDEMPOTENCY_KEY_MAX = 80;

/** The dues filter on the Dues page and the page's own words for it. */
export const CLUB_DUES_FILTERS = ["all", "owing"] as const;
export type ClubDuesFilter = (typeof CLUB_DUES_FILTERS)[number];

export function parseDuesFilter(value: string | string[] | undefined): ClubDuesFilter {
  const single = Array.isArray(value) ? value[0] : value;
  return single === "owing" ? "owing" : "all";
}

/** A club year as the roster writes it: "2026-27", the second part being the year after the first. */
export function isClubYear(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return false;
  const start = Number(value.slice(0, 4));
  return start >= 2000 && start <= 2099 && Number(value.slice(5)) === (start + 1) % 100;
}

export function parseClubYear(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  return isClubYear(single) ? single : undefined;
}

/** The club year that starts in a calendar year ("2026-27" for 2026). */
export function clubYearStartingIn(year: number): string {
  return `${year}-${String((year + 1) % 100).padStart(2, "0")}`;
}

export function isValidDuesAmountCents(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= CLUB_LEDGER_AMOUNT_MAX_CENTS;
}

export type ClubDuesRates = {
  defaultAmountCents: number;
  /** A member type with no entry pays the default. */
  byType: Partial<Record<ClubDuesMemberType, number>>;
};

export type DuesMemberInput = {
  id: string;
  firstName: string;
  lastName: string;
  attendeeType: string;
  /** The member's own amount, when the director set one (zero waives it). */
  overrideCents: number | null;
  /** Only members on the active roster owe dues; anyone else listed is there because they paid. */
  active: boolean;
};

export type DuesPaymentInput = {
  entryId: string;
  rosterMemberId: string;
  amountCents: number;
  occurredOn: string;
  method: string | null;
  checkNumber: string | null;
  voidedAt: Date | null;
  createdAt: Date;
};

/** What one member owes this club year: their own amount, else the amount for their type, else the club's. No dues set means nothing is owed. */
export function duesAmountFor(rates: ClubDuesRates | null, member: Pick<DuesMemberInput, "attendeeType" | "overrideCents" | "active">): number {
  if (!member.active) return 0;
  if (member.overrideCents !== null) return member.overrideCents;
  if (!rates) return 0;
  return rates.byType[member.attendeeType as ClubDuesMemberType] ?? rates.defaultAmountCents;
}

export type DuesStatus = "PAID" | "PARTIAL" | "OWES" | "NO_DUES";

export const duesStatusLabels: Record<DuesStatus, string> = {
  PAID: "Paid in full",
  PARTIAL: "Partly paid",
  OWES: "Owes",
  NO_DUES: "No dues",
};

export type DuesPaymentView = Omit<DuesPaymentInput, "rosterMemberId"> & { isVoided: boolean };

export type DuesRowView = {
  memberId: string;
  firstName: string;
  lastName: string;
  attendeeType: string;
  active: boolean;
  hasOwnAmount: boolean;
  dueCents: number;
  /** Payments that are not voided. */
  paidCents: number;
  /** Still owed, never below zero. */
  owedCents: number;
  /** Paid beyond what is due, shown so a mistake can be seen. */
  creditCents: number;
  status: DuesStatus;
  /** Newest first, voided ones included so the history stays visible. */
  payments: DuesPaymentView[];
};

export type DuesTotals = {
  members: number;
  membersOwing: number;
  dueCents: number;
  paidCents: number;
  owedCents: number;
};

export type ClubDuesView = {
  clubYear: string;
  /** Whether the club has set dues for this club year. */
  isSet: boolean;
  rates: ClubDuesRates | null;
  rows: DuesRowView[];
  totals: DuesTotals;
};

const byName = (a: Pick<DuesRowView, "firstName" | "lastName" | "memberId">, b: Pick<DuesRowView, "firstName" | "lastName" | "memberId">) =>
  a.lastName.localeCompare(b.lastName, "en", { sensitivity: "base" })
  || a.firstName.localeCompare(b.firstName, "en", { sensitivity: "base" })
  || a.memberId.localeCompare(b.memberId);

/**
 * The Dues view: every active member with what is due, what is paid (voided payments left out) and what is still owed, plus
 * any other member who has paid, so the totals match the ledger. Totals are for everyone listed.
 */
export function buildClubDuesView(clubYear: string, rates: ClubDuesRates | null, members: DuesMemberInput[], payments: DuesPaymentInput[]): ClubDuesView {
  const paymentsByMember = new Map<string, DuesPaymentInput[]>();
  for (const payment of payments) {
    const list = paymentsByMember.get(payment.rosterMemberId) ?? [];
    list.push(payment);
    paymentsByMember.set(payment.rosterMemberId, list);
  }
  const rows: DuesRowView[] = [];
  for (const member of members) {
    const memberPayments = paymentsByMember.get(member.id) ?? [];
    const paidCents = memberPayments.reduce((sum, payment) => sum + (payment.voidedAt ? 0 : payment.amountCents), 0);
    // An inactive or removed member with nothing paid is not on the list.
    if (!member.active && paidCents === 0) continue;
    const dueCents = duesAmountFor(rates, member);
    const owedCents = Math.max(0, dueCents - paidCents);
    const status: DuesStatus = dueCents === 0 && paidCents === 0 ? "NO_DUES" : owedCents === 0 ? "PAID" : paidCents > 0 ? "PARTIAL" : "OWES";
    rows.push({
      memberId: member.id,
      firstName: member.firstName,
      lastName: member.lastName,
      attendeeType: member.attendeeType,
      active: member.active,
      hasOwnAmount: member.overrideCents !== null,
      dueCents,
      paidCents,
      owedCents,
      creditCents: Math.max(0, paidCents - dueCents),
      status,
      payments: [...memberPayments]
        .sort((a, b) => b.occurredOn.localeCompare(a.occurredOn) || b.createdAt.getTime() - a.createdAt.getTime() || b.entryId.localeCompare(a.entryId))
        .map((payment) => ({ entryId: payment.entryId, amountCents: payment.amountCents, occurredOn: payment.occurredOn, method: payment.method, checkNumber: payment.checkNumber, voidedAt: payment.voidedAt, createdAt: payment.createdAt, isVoided: payment.voidedAt !== null })),
    });
  }
  rows.sort(byName);
  return { clubYear, isSet: rates !== null, rates, rows, totals: duesTotals(rows) };
}

export function duesTotals(rows: DuesRowView[]): DuesTotals {
  return {
    members: rows.length,
    membersOwing: rows.filter((row) => row.owedCents > 0).length,
    dueCents: rows.reduce((sum, row) => sum + row.dueCents, 0),
    paidCents: rows.reduce((sum, row) => sum + row.paidCents, 0),
    owedCents: rows.reduce((sum, row) => sum + row.owedCents, 0),
  };
}

/** The "who still owes" filter: the rows only, so the totals of the whole club stay as they are. */
export function filterDuesRows(rows: DuesRowView[], filter: ClubDuesFilter): DuesRowView[] {
  return filter === "owing" ? rows.filter((row) => row.owedCents > 0) : rows;
}

/** The receipt number for a ledger line: stable, from the line's own id, never reused. */
export function receiptNumber(entryId: string): string {
  const tail = entryId.replace(/[^A-Za-z0-9]/g, "").slice(-8).toUpperCase();
  return `R-${tail.padStart(8, "0")}`;
}

export type YearEndCategoryRow = { category: string; cents: number };

export type YearEndSummary = {
  year: number;
  openingBalanceCents: number;
  incomeCents: number;
  expenseCents: number;
  closingBalanceCents: number;
  /** Money in by category: the known categories in their usual order, then any other, only those with money. */
  incomeByCategory: YearEndCategoryRow[];
  expenseByCategory: YearEndCategoryRow[];
  /** Lines in the year that count, and lines that were voided (which count for nothing). */
  lineCount: number;
  voidedCount: number;
};

function byCategory(rows: Array<Pick<LedgerRow, "amountCents" | "category">>): YearEndCategoryRow[] {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.category, (totals.get(row.category) ?? 0) + row.amountCents);
  const order = (category: string) => {
    const index = (CLUB_LEDGER_CATEGORIES as readonly string[]).indexOf(category);
    return index === -1 ? CLUB_LEDGER_CATEGORIES.length : index;
  };
  return [...totals.entries()]
    .map(([category, cents]) => ({ category, cents }))
    .sort((a, b) => order(a.category) - order(b.category) || a.category.localeCompare(b.category));
}

/** The year-end summary for the church treasurer: carried in, money in and out by category, and the ending balance. Voided lines count for nothing. */
export function buildYearEndSummary(rows: LedgerRow[], year: number): YearEndSummary {
  const live = rows.filter((row) => !row.voidedAt);
  const before = live.filter((row) => ledgerYearOf(row.occurredOn) < year);
  const inYear = live.filter((row) => ledgerYearOf(row.occurredOn) === year);
  const sum = (list: LedgerRow[], kind: "INCOME" | "EXPENSE") => list.filter((row) => row.kind === kind).reduce((total, row) => total + row.amountCents, 0);
  const openingBalanceCents = sum(before, "INCOME") - sum(before, "EXPENSE");
  const incomeCents = sum(inYear, "INCOME");
  const expenseCents = sum(inYear, "EXPENSE");
  return {
    year,
    openingBalanceCents,
    incomeCents,
    expenseCents,
    closingBalanceCents: openingBalanceCents + incomeCents - expenseCents,
    incomeByCategory: byCategory(inYear.filter((row) => row.kind === "INCOME")),
    expenseByCategory: byCategory(inYear.filter((row) => row.kind === "EXPENSE")),
    lineCount: inYear.length,
    voidedCount: rows.filter((row) => row.voidedAt && ledgerYearOf(row.occurredOn) === year).length,
  };
}

/** The club year the summary shows dues for when none is chosen: the current club year for the current year, else the one that starts in that year. */
export function defaultSummaryClubYear(year: number, currentYear: number, currentClubYear: string): string {
  return year === currentYear ? currentClubYear : clubYearStartingIn(year);
}
