import { calendarDateIn } from "@/modules/calendar/domain";
import { adventurerClassLevels, CLUB_YEAR_START_MONTH, type AnyClubClassLevel } from "@/modules/club-rosters/domain";
import { normalizeClubKind } from "@/modules/organizations/club-kind";

/**
 * Club monthly reports (#377), replacing the old website's "Pathfinder
 * Monthly Report" (Fluent Forms 114). One report per club per month, due the
 * 10th of the next month in conference time. Every item is picked by the
 * club from the values the old form offered, except "submitted by the 10th",
 * which is worked out from when the report was first submitted.
 */

export type PointItemKey =
  | "staffMeeting"
  | "meetingsOutings"
  | "ratio"
  | "uniformMeetings"
  | "uniformOutside"
  | "devotions"
  | "exercise"
  | "outreach"
  | "guest"
  | "honors"
  | "classLevel"
  | "bonus";

export type PointItem = { key: PointItemKey; label: string; help: string; values: readonly number[] };

export const ON_TIME_POINTS = 25;
export const YEARLY_REGISTRATION_POINTS = 1500;
export const REPORT_DUE_DAY = 10;
export const MAX_HONORS = 3;

export const pointItems: readonly PointItem[] = [
  { key: "staffMeeting", label: "Monthly staff meeting", help: "At least one this month.", values: [25, 0] },
  { key: "meetingsOutings", label: "Meetings and outings", help: "25 points each, up to 125.", values: [0, 25, 50, 75, 100, 125] },
  { key: "ratio", label: "Kept a 10:1 Pathfinder-to-staff ratio", help: "", values: [25, 0] },
  { key: "uniformMeetings", label: "Field uniform at meetings", help: "100% = 25, 80% = 20, 60% = 10.", values: [25, 20, 10, 0] },
  { key: "uniformOutside", label: "Class A or field uniform outside meetings", help: "100% = 50, 80% = 40, 60% = 30.", values: [50, 40, 30, 0] },
  { key: "devotions", label: "Daily devotions and devotional time at each meeting", help: "", values: [50, 0] },
  { key: "exercise", label: "Promoted daily exercise", help: "", values: [50, 0] },
  { key: "outreach", label: "Community outreach or hosted a local church service", help: "", values: [50, 0] },
  { key: "guest", label: "Guest teacher, observer, or helper", help: "", values: [50, 0] },
  { key: "honors", label: "Honors worked on", help: "25 points per honor, up to 3. List them below.", values: [0, 25, 50, 75] },
  { key: "classLevel", label: "Class level worked on", help: "Choose the class levels below.", values: [25, 0] },
  { key: "bonus", label: "Bonus: health-temperance event or Pathfinder Evangelism Award", help: "", values: [50, 0] },
];

export type PickedPoints = Partial<Record<PointItemKey, number>>;
export type ReportHonor = { name: string; participants: number | null };

/** The most a month can earn: every item at its top value, plus on time. */
export const MAX_MONTHLY_POINTS = ON_TIME_POINTS + pointItems.reduce((sum, item) => sum + Math.max(...item.values), 0);

/** Problems that stop a report from saving. Each names the item, so the form can show it there. */
export function reportProblems(input: { points: PickedPoints; honors: readonly ReportHonor[]; classLevels: readonly AnyClubClassLevel[] }) {
  const problems: Array<{ key: PointItemKey | "honorsList"; message: string }> = [];
  for (const item of pointItems) {
    const value = input.points[item.key];
    if (value === undefined) continue;
    if (!item.values.includes(value)) {
      problems.push({ key: item.key, message: `${item.label}: ${value} isn't allowed. Choose ${item.values.join(", ")}.` });
    }
  }
  const namedHonors = input.honors.filter((honor) => honor.name.trim()).length;
  const filledHonors = input.honors.filter((honor) => honor.name.trim() || honor.participants !== null).length;
  if (filledHonors > MAX_HONORS) problems.push({ key: "honorsList", message: `List at most ${MAX_HONORS} honors.` });
  if ((input.points.honors ?? 0) > namedHonors * 25) {
    problems.push({
      key: "honors",
      message: `Honors worked on: ${input.points.honors} points needs ${(input.points.honors ?? 0) / 25} honors listed, but ${namedHonors === 1 ? "1 is" : `${namedHonors} are`} listed.`,
    });
  }
  if ((input.points.classLevel ?? 0) > 0 && input.classLevels.length === 0) {
    problems.push({ key: "classLevel", message: "Class level worked on: choose at least one class level, or pick 0." });
  }
  return problems;
}

export function pickedTotal(points: PickedPoints) {
  return pointItems.reduce((sum, item) => sum + (points[item.key] ?? 0), 0);
}

/** "2026-10" → "2026-11-10": the last day a report counts as on time, in conference time. */
export function reportDueDate(reportMonth: string) {
  const [year, month] = reportMonth.split("-").map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(REPORT_DUE_DAY).padStart(2, "0")}`;
}

export function isOnTime(reportMonth: string, firstSubmittedAt: Date) {
  return calendarDateIn(firstSubmittedAt) <= reportDueDate(reportMonth);
}

export function onTimePoints(reportMonth: string, firstSubmittedAt: Date) {
  return isOnTime(reportMonth, firstSubmittedAt) ? ON_TIME_POINTS : 0;
}

/** After the due date only conference staff may change a report. */
export function isLockedForClub(reportMonth: string, now: Date) {
  return calendarDateIn(now) > reportDueDate(reportMonth);
}

/**
 * The message a club sees when it tries to change a report after the due date (#640). `contactEmail` is the club help
 * address from Platform settings (#2026); without one the message does not name an address.
 */
export function clubReportClosedMessage(reportMonth: string, contactEmail?: string | null) {
  const email = contactEmail?.trim();
  return `This report closed on ${formatDueDate(reportDueDate(reportMonth))}. You can't submit changes now — ${email ? `email ${email}` : "ask the conference youth office"} to request a change.`;
}

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export function isReportMonth(value: string) {
  return MONTH.test(value);
}

/** The twelve months of a club year, September first: "2026-27" → ["2026-09", …, "2027-08"]. */
export function clubYearMonths(clubYear: string) {
  const start = Number(clubYear.slice(0, 4));
  return Array.from({ length: 12 }, (_, index) => {
    const month = ((CLUB_YEAR_START_MONTH - 1 + index) % 12) + 1;
    const year = month >= CLUB_YEAR_START_MONTH ? start : start + 1;
    return `${year}-${String(month).padStart(2, "0")}`;
  });
}

/**
 * Months of the club year a club can report on now: through the current month. For a club created through a
 * new-club application (#1410), pass `joinedOn` to skip months before it joined; `keep` names months it filed
 * anyway, which stay. Every view (Records page, staff overview, club home) reads the months through here.
 */
export function reportableMonths(clubYear: string, now: Date, joined: { joinedOn?: string | null; keep?: ReadonlySet<string> } = {}) {
  const current = calendarDateIn(now).slice(0, 7);
  return clubYearMonths(clubYear).filter((month) =>
    month <= current && (!joined.joinedOn || joined.keep?.has(month) || !reportMonthBeforeJoined(month, joined.joinedOn)));
}

export function reportMonthLabel(reportMonth: string) {
  const [year, month] = reportMonth.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** What an Area Coordinator sees for a real club and month with no submitted report (#703). */
export function noSubmittedReportMessage(reportMonth: string) {
  return `No submitted report for ${reportMonthLabel(reportMonth)} yet.`;
}

export function formatDueDate(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

export type MonthlyReportProgress = {
  filed: number;
  /** Past its own due date and still unfiled — never the current or in-grace month. */
  missing: number;
  /**
   * Unfiled but not yet locked (the current month, or last month before its
   * due date): not "missing", just not due yet. Null when nothing is due
   * soon. `dueDate` is the earliest of these months' own due date.
   */
  dueSoon: { count: number; dueDate: string } | null;
};

/**
 * Filed, missing, and due-soon counts for the club-year dashboard (#488),
 * over the months due so far this club year (`reportableMonths`). A club's
 * own draft isn't "filed" here either (#426) — pass only the months with a
 * submitted report. A month counts as "missing" only once it's past its own
 * due date (`isLockedForClub`, the 10th of the following month) — the
 * current month, and last month before its due date, are "due soon"
 * instead, matching the "What's next" list on the same page.
 */
export function monthlyReportProgress(
  clubYear: string,
  now: Date,
  filedMonths: ReadonlySet<string>,
  joinedOn: string | null = null,
  /** Months with any report, drafts included, which stay listed whatever the join day. Defaults to the filed months. */
  keepMonths: ReadonlySet<string> = filedMonths,
): MonthlyReportProgress {
  const due = reportableMonths(clubYear, now, { joinedOn, keep: keepMonths });
  const unfiled = due.filter((month) => !filedMonths.has(month));
  const missing = unfiled.filter((month) => isLockedForClub(month, now));
  const dueSoon = unfiled.filter((month) => !isLockedForClub(month, now));
  return {
    filed: due.length - unfiled.length,
    missing: missing.length,
    dueSoon: dueSoon.length > 0 ? { count: dueSoon.length, dueDate: reportDueDate(dueSoon[0]!) } : null,
  };
}

/**
 * Year-to-date points: every report's total, plus the yearly registration when it was on time, plus any event attendance
 * points applied to the club (#1677). Monthly Records points are never changed by event points.
 */
export function yearToDate(reports: ReadonlyArray<{ totalPoints: number }>, registrationOnTime: boolean, eventPoints = 0) {
  return reports.reduce((sum, report) => sum + report.totalPoints, 0) + (registrationOnTime ? YEARLY_REGISTRATION_POINTS : 0) + eventPoints;
}

/**
 * Whether a report month ended before the club joined (#1410). Joining is the day the club was created here
 * (`joinedOn`, a calendar date); the month it joined in still counts. Months are "YYYY-MM".
 */
export function reportMonthBeforeJoined(reportMonth: string, joinedOn: string) {
  return reportMonth < joinedOn.slice(0, 7);
}

/** What to select from an organization to know its join day (#1410). */
export const clubJoinSelect = { createdAt: true, newClubApplicationCreated: { select: { id: true } } } as const;

/**
 * The calendar day a club joined, only for a club created through a new-club application (#1410); its
 * creation date. Imported and other clubs return null and keep every period, because their `createdAt` is an
 * import date. One rule for every view, from one row shape, so batch grids need no extra query per club.
 */
export function clubJoinedOn(club: { createdAt: Date; newClubApplicationCreated: { id: string } | null }): string | null {
  return club.newClubApplicationCreated ? calendarDateIn(club.createdAt) : null;
}

/**
 * A month the club owes nothing for because it joined later and has no report for it. A month with any report,
 * draft included, is never hidden: one rule on every page ("keep any month with a report").
 */
export function monthNotDueForClub(month: string, joinedOn: string | null | undefined, hasReport: boolean) {
  return Boolean(joinedOn) && !hasReport && reportMonthBeforeJoined(month, joinedOn!);
}

const pathfinderReportClasses: AnyClubClassLevel[] = ["FRIEND", "COMPANION", "EXPLORER", "RANGER", "VOYAGER", "GUIDE"];

/**
 * The "Class levels worked on" boxes, by the club's kind. A level the record already holds stays listed even when it is
 * not one of the club's, so saving never drops it unless the box is cleared.
 */
export function reportClassOptions(clubKind: string | null | undefined, stored: readonly AnyClubClassLevel[] = []): AnyClubClassLevel[] {
  const offered = normalizeClubKind(clubKind) === "ADVENTURER" ? adventurerClassLevels : pathfinderReportClasses;
  return [...offered, ...stored.filter((level) => !(offered as AnyClubClassLevel[]).includes(level))];
}

/** Why a newly ticked class level can't be saved for this club, or null. Levels already on the record are always kept. */
export function reportClassProblem(
  clubKind: string | null | undefined,
  next: readonly AnyClubClassLevel[],
  stored: readonly AnyClubClassLevel[] = [],
): string | null {
  const adventurer = normalizeClubKind(clubKind) === "ADVENTURER";
  const allowed = (level: AnyClubClassLevel) => (adventurerClassLevels as AnyClubClassLevel[]).includes(level) === adventurer;
  return next.every((level) => stored.includes(level) || allowed(level))
    ? null
    : `Class levels worked on must be ${adventurer ? "Adventurer" : "Pathfinder"} classes. Reload the page and choose again.`;
}
