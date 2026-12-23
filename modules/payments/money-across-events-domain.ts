/**
 * Money across several events, pure rules. Every figure is a sum of recorded money entries, in whole cents, so each
 * total equals the sum of the rows in the transactions download. Positive is money received, negative is money paid
 * back or a voided church payment.
 */

import { squareAmount, squareFigures, totalSquare, type SquareFigure, type SquareKey, type SquareLine, type SquareReadState, type SquareTotals } from "@/modules/payments/square-money-domain";

export const moneySources = ["REGISTRATION", "CHURCH_INVOICE", "DAY_PASS", "MERCHANDISE", "SCHOLARSHIP", "CASH_DEPOSIT"] as const;
export type MoneySource = (typeof moneySources)[number];

export const moneySourceLabels: Record<MoneySource, string> = {
  REGISTRATION: "Registrations",
  CHURCH_INVOICE: "Church invoices",
  DAY_PASS: "Day passes",
  MERCHANDISE: "Merchandise",
  SCHOLARSHIP: "Scholarship gifts",
  CASH_DEPOSIT: "Cash deposits",
};

export type MoneyEntry = {
  eventId: string;
  /** YYYY-MM-DD, Central time for a moment in time. */
  date: string;
  source: MoneySource;
  type: "Payment" | "Refund" | "Voided payment" | "Deposit" | "Deposit returned";
  method: string;
  cents: number;
  /** Our own reference: confirmation code, invoice number or receipt number. Never a name. */
  reference: string;
  /** Square reference or check number, when one was recorded. */
  externalReference: string;
};

/** A row as read, before it is matched to Square. The key holds the recorded reference and never leaves the server. */
export type RecordedMoneyEntry = MoneyEntry & { card?: boolean; squareKey?: SquareKey | null };

export type ReportedMoneyEntry = MoneyEntry & { square: SquareFigure | null };

export type DateRange = { from: string | null; to: string | null };

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

/** A blank or malformed date is no limit; a reversed pair is read in order. */
export function parseDateRange(from: string | undefined, to: string | undefined): DateRange {
  const read = (value: string | undefined) => (value && datePattern.test(value) && !Number.isNaN(Date.parse(value)) ? value : null);
  const start = read(from);
  const end = read(to);
  return start && end && start > end ? { from: end, to: start } : { from: start, to: end };
}

export const inRange = (date: string, range: DateRange) => (!range.from || date >= range.from) && (!range.to || date <= range.to);

export function describeRange(range: DateRange) {
  if (range.from && range.to) return `${range.from} through ${range.to}`;
  if (range.from) return `${range.from} onward`;
  if (range.to) return `through ${range.to}`;
  return "all dates";
}

export type SourceTotals = Record<MoneySource, number>;

export type MoneyTotals = {
  bySource: SourceTotals;
  /** Money in (positive entries). */
  receivedCents: number;
  /** Money paid back or voided, as a positive figure. */
  returnedCents: number;
  netCents: number;
};

export function totalEntries(entries: readonly MoneyEntry[]): MoneyTotals {
  const bySource = Object.fromEntries(moneySources.map((source) => [source, 0])) as SourceTotals;
  let receivedCents = 0;
  let returnedCents = 0;
  for (const entry of entries) {
    bySource[entry.source] += entry.cents;
    if (entry.cents >= 0) receivedCents += entry.cents;
    else returnedCents -= entry.cents;
  }
  return { bySource, receivedCents, returnedCents, netCents: receivedCents - returnedCents };
}

/**
 * A reference typed by staff can be a note with a name or phone number in it, so only something shaped like a check
 * number or a Square identifier is put in a file. Anything else is reported as a note on file.
 */
export function safeReference(value: string | null | undefined, method: "CARD_REFERENCE" | "CASH" | "CHECK" | "MANUAL" | null) {
  const text = value?.trim();
  if (!text) return "";
  // At most eight digits, so a phone number is not taken for a check number.
  if (method === "CHECK" && /^#?\d{1,8}$/.test(text)) return text;
  // Square identifiers are long, unbroken and hold no phone-length run of digits; a typed name is none of those.
  if (method === "CARD_REFERENCE" && /^(?!.*\d{7})(?=.*\d)(?=.*[A-Za-z])[A-Za-z0-9_]{22,80}$/.test(text)) return text;
  return "Note on file";
}

/** Balances as they stand today, from the single-event money report. They are not limited by the date range. */
export type EventBalances = { netDueCents: number; outstandingCents: number; churchStillOwedCents: number };

export type EventMoneyLine = {
  eventId: string;
  eventName: string;
  totals: MoneyTotals;
  balances: EventBalances;
  notCounted: NotCounted;
  /** What did not tie out, in words. Empty means every check passed. */
  problems: string[];
  square: SquareTotals;
};

export type MoneyAcrossEvents = {
  range: DateRange;
  events: EventMoneyLine[];
  /** The rows behind `combined`, in date order. */
  entries: ReportedMoneyEntry[];
  combined: { totals: MoneyTotals; balances: EventBalances; notCounted: NotCounted; square: SquareTotals };
};

/** Shown apart from the totals: payments not confirmed (not counted), and card disputes (not subtracted). */
export type NotCounted = {
  pendingCents: number;
  openDisputeCents: number;
  /** Disputes lost or accepted: the card company took the money back, and the payment is still counted as received. */
  lostDisputeCents: number;
};

/** What the single-event report says for the same records, all dates. */
export type EventControlFigures = {
  eventId: string;
  eventName: string;
  balances: EventBalances;
  notCounted: NotCounted;
  reportAddsUp: boolean;
  registrationNetPaidCents: number;
  churchReceivedCents: number;
};

/** Copies only the reported fields, so the recorded Square reference cannot travel on. */
const reported = (entry: RecordedMoneyEntry, square: SquareFigure | null): ReportedMoneyEntry => ({
  eventId: entry.eventId, date: entry.date, source: entry.source, type: entry.type, method: entry.method,
  cents: entry.cents, reference: entry.reference, externalReference: entry.externalReference, square,
});

export function buildMoneyAcrossEvents(
  events: readonly EventControlFigures[],
  entries: readonly RecordedMoneyEntry[],
  range: DateRange,
  squareLines: readonly SquareLine[] = [],
): MoneyAcrossEvents {
  // Matched across every date, so the same reference lands on the same row whatever dates are chosen.
  const ordered = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.eventId.localeCompare(b.eventId) || a.reference.localeCompare(b.reference));
  const figures = squareFigures(ordered.map((entry) => ({ cents: entry.cents, card: entry.card ?? false, key: entry.squareKey ?? null })), squareLines);
  const selected = ordered
    .map((entry, index) => reported(entry, figures[index]))
    .filter((entry) => inRange(entry.date, range));
  const lines = events.map((event): EventMoneyLine => {
    // The checks run on every date, before the range is applied.
    const all = totalEntries(entries.filter((entry) => entry.eventId === event.eventId));
    const problems: string[] = [];
    if (!event.reportAddsUp) problems.push("The event money report does not add up.");
    if (all.bySource.REGISTRATION !== event.registrationNetPaidCents) problems.push("Registration payments here differ from the event money report.");
    if (all.bySource.CHURCH_INVOICE !== event.churchReceivedCents) problems.push("Church invoice payments here differ from the invoices.");
    return {
      eventId: event.eventId,
      eventName: event.eventName,
      totals: totalEntries(selected.filter((entry) => entry.eventId === event.eventId)),
      balances: event.balances,
      notCounted: event.notCounted,
      problems,
      square: totalSquare(selected.filter((entry) => entry.eventId === event.eventId)),
    };
  });
  const sum = (pick: (line: EventMoneyLine) => number) => lines.reduce((total, line) => total + pick(line), 0);
  return {
    range,
    events: lines,
    entries: selected,
    combined: {
      totals: totalEntries(selected),
      balances: {
        netDueCents: sum((line) => line.balances.netDueCents),
        outstandingCents: sum((line) => line.balances.outstandingCents),
        churchStillOwedCents: sum((line) => line.balances.churchStillOwedCents),
      },
      notCounted: {
        pendingCents: sum((line) => line.notCounted.pendingCents),
        openDisputeCents: sum((line) => line.notCounted.openDisputeCents),
        lostDisputeCents: sum((line) => line.notCounted.lostDisputeCents),
      },
      square: totalSquare(selected),
    },
  };
}

export const moneyNotes = [
  "Money received is what was paid, before Square's fees.",
  "Square fees and bank deposits come from Square and cover only card payments matched to Square. A bank deposit can include several events, and sales not taken on this site.",
  "Square figures go by the day the payment was made, not the day of the deposit, so they will not match one month's bank statement line for line.",
  "Fees Square bills apart from a payment are not included. If a deposit failed, check Square: money it sends again is not tied back to the payment.",
  "Club dues and club card payments belong to each club and are not included.",
  "A voided registration payment is left out. A refund is dated the day it was recorded.",
  "Balances are as of today, whatever dates are chosen.",
  "Pending payments (including possible duplicate charges) are shown apart and are not in any total.",
  "Card disputes, open or lost, are shown apart and are not subtracted from any total. A lost dispute is money the card company has taken back.",
  "Square payments not yet matched to a registration are not included: see Unmatched Square payments for each event.",
  "Meals charged at the counter are not included, because no receipt is recorded for them.",
  "The check compares registration and church invoice payments with each event's own records. Day passes, merchandise, scholarship gifts and cash deposits have no second record to compare.",
];

const dollars = (cents: number) => cents / 100;
const optionalDollars = (value: number | string | null) => (typeof value === "number" ? dollars(value) : value ?? "");

const squareSummaryHeadings = [
  "Card money Square has reported", "Square fees", "Reached the bank", "On the way to the bank",
  "Card money Square has not reported yet", "Card money not matched to Square", "Card money in a failed deposit", "Rows where Square shows a different amount", "Payments with a Square refund not recorded here",
];

/** A file read while Square's figures are missing or behind has to say so itself. */
function squareReadRows(state: SquareReadState | undefined): Array<Array<string>> {
  if (!state) return [];
  if (!state.configured) return [["Square", "Not set up on this site, so there are no fees or deposits."]];
  return [
    ["Square last read", state.lastReadAt ?? "Never, so there are no fees or deposits yet."],
    ...(state.problem ? [["Square problem", state.problem]] : []),
    ...(state.pendingPayouts > 0 ? [["Square figures are NOT COMPLETE", `Bank deposits still to be read: ${state.pendingPayouts}`]] : []),
  ];
}

const squareSummaryCells = (square: SquareTotals) => [
  optionalDollars(squareAmount(square, square.reportedCents)),
  optionalDollars(squareAmount(square, square.feeCents)),
  optionalDollars(squareAmount(square, square.depositedCents)),
  optionalDollars(squareAmount(square, square.onTheWayCents)),
  dollars(square.notReportedCents), dollars(square.notMatchedCents), dollars(square.failedCents), square.amountDiffersRows, square.refundNotHereRows,
];

export function summaryCsvRows(data: MoneyAcrossEvents, squareState?: SquareReadState): Array<Array<string | number>> {
  const row = (name: string, totals: MoneyTotals, balances: EventBalances, notCounted: NotCounted, check: string, square: SquareTotals): Array<string | number> => [
    name,
    ...moneySources.map((source) => dollars(totals.bySource[source])),
    dollars(totals.receivedCents), dollars(totals.returnedCents), dollars(totals.netCents),
    dollars(balances.netDueCents), dollars(balances.outstandingCents), dollars(balances.churchStillOwedCents),
    dollars(notCounted.pendingCents), dollars(notCounted.openDisputeCents), dollars(notCounted.lostDisputeCents),
    check,
    ...squareSummaryCells(square),
  ];
  const passed = "Registration and church payments match";
  const problems = data.events.filter((line) => line.problems.length > 0);
  return [
    ["Money across events", describeRange(data.range)],
    ...moneyNotes.map((note) => ["Note", note]),
    ...squareReadRows(squareState),
    [],
    ["Event", ...moneySources.map((source) => `${moneySourceLabels[source]} (net)`), "Money received", "Refunded or voided", "Net money",
      "Registration charges (today)", "Owed by registrants (today)", "Owed on church invoices (today)",
      "Pending payments, not counted (today)", "Open card disputes (today)", "Lost card disputes, still counted as received (today)", "Payments check", ...squareSummaryHeadings],
    ...data.events.map((line) => row(line.eventName, line.totals, line.balances, line.notCounted, line.problems.length ? line.problems.join(" ") : passed, line.square)),
    row("All chosen events", data.combined.totals, data.combined.balances, data.combined.notCounted, problems.length ? "DOES NOT ADD UP: see the events above" : passed, data.combined.square),
  ];
}

export function transactionCsvRows(data: MoneyAcrossEvents, squareState?: SquareReadState): Array<Array<string | number>> {
  const names = new Map(data.events.map((line) => [line.eventId, line.eventName]));
  const failing = data.events.filter((line) => line.problems.length > 0);
  return [
    ["Money across events: every payment", describeRange(data.range)],
    ["Check", failing.length ? `DOES NOT ADD UP: ${failing.map((line) => line.eventName).join("; ")}` : "Registration and church payments match"],
    ...squareReadRows(squareState),
    [],
    ["Date", "Event", "Source", "Type", "Method", "Reference", "Square or check reference", "Amount", "Square fee", "Reached the bank", "On the way to the bank", "Deposit date", "Square status"],
    ...data.entries.map((entry): Array<string | number> => [
      entry.date, names.get(entry.eventId) ?? "", moneySourceLabels[entry.source], entry.type, entry.method, entry.reference, entry.externalReference, dollars(entry.cents),
      optionalDollars(entry.square?.feeCents ?? null), optionalDollars(entry.square?.depositedCents ?? null), optionalDollars(entry.square?.onTheWayCents ?? null),
      entry.square?.depositDate ?? "",
      entry.square ? `${entry.square.status}${entry.square.amountDiffers ? "; Square shows a different amount" : ""}${entry.square.refundNotHere ? "; Square shows a refund not recorded here" : ""}` : "",
    ]),
  ];
}
