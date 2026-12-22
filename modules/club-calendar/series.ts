/**
 * Repeating club meetings (#1999), pure. A director or deputy adds a meeting that repeats every week, every other week or
 * every month up to an end date. Each date becomes an ordinary calendar item of its own (so reminders, the families' feed
 * and the agenda need no special case), and the items made together share a series id so "this one" and "this and the
 * rest of the series" can be chosen when changing or removing one.
 *
 * Dates are calendar dates (YYYY-MM-DD), as everywhere on the club calendar, so no time zone arithmetic can move one.
 */

import { addDays, isCalendarDate } from "@/modules/calendar/domain";

export const CLUB_SERIES_FREQUENCIES = ["WEEKLY", "BIWEEKLY", "MONTHLY"] as const;
export type ClubSeriesFrequency = (typeof CLUB_SERIES_FREQUENCIES)[number];

export const clubSeriesFrequencyLabels: Record<ClubSeriesFrequency, string> = {
  WEEKLY: "Every week",
  BIWEEKLY: "Every other week",
  MONTHLY: "Every month",
};

/** The most dates one series makes, so a long weekly series cannot flood the calendar or the database. */
export const CLUB_SERIES_MAX_OCCURRENCES = 60;
/** The end date can be at most this many days after the first date (a little over a year). */
export const CLUB_SERIES_MAX_DAYS = 400;

/** Whether a change to a repeating item reaches only that item or it and every later item of its series. */
export const CLUB_SERIES_SCOPES = ["this", "following"] as const;
export type ClubSeriesScope = (typeof CLUB_SERIES_SCOPES)[number];

export function isClubSeriesFrequency(value: unknown): value is ClubSeriesFrequency {
  return typeof value === "string" && (CLUB_SERIES_FREQUENCIES as readonly string[]).includes(value);
}

function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The date `months` months after `start`, on the same day of the month, or the month's last day when it has no such day (the 31st). */
function addMonthsClamped(start: string, months: number) {
  const [year, month, day] = start.split("-").map(Number) as [number, number, number];
  const index = month - 1 + months;
  const targetYear = year + Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return `${String(targetYear).padStart(4, "0")}-${String(targetMonth).padStart(2, "0")}-${String(targetDay).padStart(2, "0")}`;
}

/**
 * Every date of a series from `start` up to and including `until`, in order. Each date is worked out from the first one,
 * so a monthly meeting on the 31st returns to the 31st after a short month. Stops at the cap; use `seriesProblem` to tell
 * the director when a choice would go past it.
 */
export function seriesDates(start: string, frequency: ClubSeriesFrequency, until: string): string[] {
  if (!isCalendarDate(start) || !isCalendarDate(until) || until < start) return [];
  const dates: string[] = [];
  for (let step = 0; dates.length <= CLUB_SERIES_MAX_OCCURRENCES; step += 1) {
    const date = frequency === "MONTHLY" ? addMonthsClamped(start, step) : addDays(start, step * (frequency === "WEEKLY" ? 7 : 14));
    if (date > until) break;
    dates.push(date);
  }
  return dates;
}

/** A plain sentence for a repeat choice that cannot be used, or null. */
export function seriesProblem(start: string, frequency: ClubSeriesFrequency, until: string): string | null {
  if (!isCalendarDate(until)) return "Enter the date the meetings end.";
  if (until < start) return "The end date can't be before the first meeting.";
  if (until > addDays(start, CLUB_SERIES_MAX_DAYS)) return "A series can run for at most about a year. Choose an earlier end date.";
  if (seriesDates(start, frequency, until).length > CLUB_SERIES_MAX_OCCURRENCES) return `A series can have at most ${CLUB_SERIES_MAX_OCCURRENCES} meetings. Choose an earlier end date.`;
  return null;
}
