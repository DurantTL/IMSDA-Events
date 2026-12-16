import { calendarDateIn } from "@/modules/calendar/domain";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";

/**
 * Area Coordinator numbers (#1560), the pure side: how follow-ups are counted and how fast they are answered. Counts and
 * days only. Nothing here holds a person: a club row carries the club's name and counts, never a member, a child or a
 * note. Client-safe: no data access.
 */

export const DAY_MS = 24 * 60 * 60 * 1000;
/** How many conference months the "how quickly" table and chart cover, newest last. */
export const ANSWER_MONTHS = 12;

/** The kinds of follow-up an Area Coordinator has, in the order the page lists them. */
export const FOLLOW_UP_KINDS = ["recordsToReview", "masterGuideWaiting", "recordsOverdue"] as const;
export type FollowUpKind = (typeof FOLLOW_UP_KINDS)[number];

/** Plain definitions, shown on the page beside each count. */
export const FOLLOW_UP_DEFINITIONS: Record<FollowUpKind, { label: string; definition: string }> = {
  recordsToReview: {
    label: "Monthly Records to review",
    definition: "Submitted Monthly Records of your clubs that still have at least one item with no decision from you. Counted only while the conference has item review turned on for that club year.",
  },
  masterGuideWaiting: {
    label: "Master Guide approvals waiting",
    definition: "Master Guide candidates the club has approved that are waiting for your approval, in clubs that use Master Guide tracking.",
  },
  recordsOverdue: {
    label: "Monthly Records past their due date",
    definition: "Months of the current club year that are past their due date (the 10th of the next month) with no submitted Monthly Record. A club's draft does not count as submitted.",
  },
};

/** One club's counts. `id` keys the row and is never shown; `clubName` is the only identifying text. */
export type ClubFollowUps = { id: string; clubName: string } & Record<FollowUpKind, number>;

export const clubOutstanding = (row: Record<FollowUpKind, number>) => FOLLOW_UP_KINDS.reduce((sum, kind) => sum + row[kind], 0);

/** Totals across the rows: how many follow-ups, and how many clubs have at least one. */
export function followUpTotals(rows: readonly ClubFollowUps[]) {
  const totals = Object.fromEntries(FOLLOW_UP_KINDS.map((kind) => [kind, rows.reduce((sum, row) => sum + row[kind], 0)])) as Record<FollowUpKind, number>;
  return { ...totals, all: clubOutstanding(totals), clubsWithAny: rows.filter((row) => clubOutstanding(row) > 0).length };
}

/** An empty row for a club, to add counts to. */
export const emptyClubRow = (id: string, clubName: string): ClubFollowUps => ({ id, clubName, recordsToReview: 0, masterGuideWaiting: 0, recordsOverdue: 0 });

/**
 * Adds counts to the club rows by club id, then keeps only the clubs with something outstanding. `clubs` names every club
 * in scope so a club with a count always has a name; an id with no club in scope is dropped.
 */
export function buildClubRows(clubs: ReadonlyArray<{ id: string; name: string }>, counts: Partial<Record<FollowUpKind, ReadonlyMap<string, number>>>): ClubFollowUps[] {
  return clubs
    .map((club) => {
      const row = emptyClubRow(club.id, club.name);
      for (const kind of FOLLOW_UP_KINDS) row[kind] = counts[kind]?.get(club.id) ?? 0;
      return row;
    })
    .filter((row) => clubOutstanding(row) > 0)
    .sort((a, b) => a.clubName.localeCompare(b.clubName) || a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// How quickly a follow-up is answered

/** One answered follow-up: when it started waiting and when it was answered. Both are stored timestamps. */
export type AnswerSample = { startedAt: Date; answeredAt: Date };

const oneDecimal = (value: number) => Math.round(value * 10) / 10;

/** Whole and part days between two moments, to one decimal, never below zero (a clock oddity reads as no wait). */
export function daysBetween(from: Date, to: Date): number {
  return oneDecimal(Math.max(0, to.getTime() - from.getTime()) / DAY_MS);
}

/** The middle value (the mean of the two middle values for an even count), to one decimal; null for an empty list. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return oneDecimal(sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2);
}

export type AnswerTimes = { count: number; medianDays: number | null; slowestDays: number | null };

export function answerTimes(samples: readonly AnswerSample[]): AnswerTimes {
  const days = samples.map((sample) => daysBetween(sample.startedAt, sample.answeredAt));
  return { count: days.length, medianDays: median(days), slowestDays: days.length ? Math.max(...days) : null };
}

/** The conference month ("2026-11") a moment falls in: the Central calendar date, never the server's. */
export const conferenceMonth = (date: Date) => calendarDateIn(date).slice(0, 7);

/** The last `count` conference months ending with the one `now` is in, oldest first. */
export function lastMonths(now: Date, count = ANSWER_MONTHS): string[] {
  const [year, month] = conferenceMonth(now).split("-").map(Number) as [number, number];
  return Array.from({ length: count }, (_, index) => {
    const offset = count - 1 - index;
    const total = year * 12 + (month - 1) - offset;
    return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
  });
}

/** "Nov 2026" for "2026-11", in the conference's time zone. */
export function monthLabel(month: string): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  // Noon UTC on the 15th is the same calendar month in Central time, whatever the season.
  return conferenceDateFormat({ month: "short", year: "numeric" }).format(new Date(Date.UTC(year, number - 1, 15, 12)));
}

export type AnswerMonthRow = AnswerTimes & { month: string };

/** Answers grouped by the month they were answered in, one row for each month asked for (a month with none has count 0). */
export function answerTimesByMonth(samples: readonly AnswerSample[], months: readonly string[]): AnswerMonthRow[] {
  const byMonth = Map.groupBy(samples, (sample) => conferenceMonth(sample.answeredAt));
  return months.map((month) => ({ month, ...answerTimes(byMonth.get(month) ?? []) }));
}

/** "No data", "1 day" or "3.5 days". */
export function daysText(days: number | null): string {
  if (days === null) return "No data";
  return `${days} ${days === 1 ? "day" : "days"}`;
}
