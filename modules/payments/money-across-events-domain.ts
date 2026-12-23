/**
 * Money across several events, pure rules. Every figure is a sum of recorded money entries, in whole cents, so each
 * total equals the sum of the rows in the transactions download. Positive is money received, negative is money paid
 * back or a voided church payment.
 */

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

/** Balances as they stand today, from the single-event money report. They are not limited by the date range. */
export type EventBalances = { netDueCents: number; outstandingCents: number; churchStillOwedCents: number };

export type EventMoneyLine = {
  eventId: string;
  eventName: string;
  totals: MoneyTotals;
  balances: EventBalances;
  /** What did not tie out, in words. Empty means every check passed. */
  problems: string[];
};

export type MoneyAcrossEvents = {
  range: DateRange;
  events: EventMoneyLine[];
  /** The rows behind `combined`, in date order. */
  entries: MoneyEntry[];
  combined: { totals: MoneyTotals; balances: EventBalances };
};

/** What the single-event report says for the same records, all dates. */
export type EventControlFigures = {
  eventId: string;
  eventName: string;
  balances: EventBalances;
  reportAddsUp: boolean;
  registrationNetPaidCents: number;
  churchReceivedCents: number;
};

export function buildMoneyAcrossEvents(events: readonly EventControlFigures[], entries: readonly MoneyEntry[], range: DateRange): MoneyAcrossEvents {
  const selected = entries
    .filter((entry) => inRange(entry.date, range))
    .sort((a, b) => a.date.localeCompare(b.date) || a.eventId.localeCompare(b.eventId) || a.reference.localeCompare(b.reference));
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
      problems,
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
    },
  };
}

export const moneyNotes = [
  "Card processing fees kept by Square are not included. Amounts are what was recorded, before Square's fees.",
  "Club dues and club card payments belong to each club and are not included.",
  "A voided registration payment is left out. A refund is dated the day it was recorded.",
  "Balances are as of today, whatever dates are chosen.",
];

const dollars = (cents: number) => cents / 100;

export function summaryCsvRows(data: MoneyAcrossEvents): Array<Array<string | number>> {
  const row = (name: string, totals: MoneyTotals, balances: EventBalances, check: string): Array<string | number> => [
    name,
    ...moneySources.map((source) => dollars(totals.bySource[source])),
    dollars(totals.receivedCents), dollars(totals.returnedCents), dollars(totals.netCents),
    dollars(balances.netDueCents), dollars(balances.outstandingCents), dollars(balances.churchStillOwedCents),
    check,
  ];
  const problems = data.events.filter((line) => line.problems.length > 0);
  return [
    ["Money across events", describeRange(data.range)],
    ...moneyNotes.map((note) => ["Note", note]),
    [],
    ["Event", ...moneySources.map((source) => `${moneySourceLabels[source]} (net)`), "Money received", "Refunded or voided", "Net money",
      "Registration charges (today)", "Owed by registrants (today)", "Owed on church invoices (today)", "Check"],
    ...data.events.map((line) => row(line.eventName, line.totals, line.balances, line.problems.length ? line.problems.join(" ") : "Adds up")),
    row("All chosen events", data.combined.totals, data.combined.balances, problems.length ? "DOES NOT ADD UP: see the events above" : "Adds up"),
  ];
}

export function transactionCsvRows(data: MoneyAcrossEvents): Array<Array<string | number>> {
  const names = new Map(data.events.map((line) => [line.eventId, line.eventName]));
  return [
    ["Date", "Event", "Source", "Type", "Method", "Reference", "Square or check reference", "Amount"],
    ...data.entries.map((entry): Array<string | number> => [
      entry.date, names.get(entry.eventId) ?? "", moneySourceLabels[entry.source], entry.type, entry.method, entry.reference, entry.externalReference, dollars(entry.cents),
    ]),
  ];
}
