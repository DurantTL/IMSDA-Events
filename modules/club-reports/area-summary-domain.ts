import { clubYearMonths, isLockedForClub, monthNotDueForClub, reportMonthLabel, yearToDate } from "@/modules/club-reports/domain";
import { calendarDateIn } from "@/modules/calendar/domain";
import { toCsv } from "@/modules/reporting/csv";
import { firstParam } from "@/lib/search-params";
import type { ClubEventPoints } from "@/modules/event-points/domain";
import { registrationStatusWords } from "@/modules/registrations/status-words";

/**
 * Cross-club monthly report summary for Area Coordinators and the conference
 * office. Pure functions over already-loaded rows: counts and points only.
 * Sterling Volunteers shows counts, never names or notes (#479).
 */

export type MonthStatus = "SUBMITTED" | "LATE" | "DRAFT" | "MISSING" | "DUE" | "FUTURE" | "ADVENTURER";

export const monthStatusLabels: Record<MonthStatus, string> = {
  SUBMITTED: "Submitted",
  LATE: "Late",
  DRAFT: "Draft",
  MISSING: "Missing",
  DUE: "Due",
  FUTURE: "Not yet due",
  ADVENTURER: "Adventurer report",
};

/** `reviewed` (#1246) is true only for a submitted record a Clubs Administrator has marked Reviewed. */
/** `submitted` is set only on an `ADVENTURER` cell whose own report is submitted, so it can be opened. */
export type MonthCell = { month: string; status: MonthStatus; points: number | null; reviewed?: boolean; submitted?: boolean };

export type AreaSummaryInput = {
  id: string;
  name: string;
  church: string;
  /** The club's city, else its church's, for the Overview search (#1551). Optional so older callers keep compiling. */
  city?: string | null;
  directors: string[];
  rosterSize: number;
  /** Active roster members of type Adult or Staff (#1186). Optional so older callers keep compiling; counts only. */
  adultCount?: number;
  registrationOnTime: boolean;
  /** The day the club joined, for a club made through a new-club application (#1410); null or absent keeps every month. */
  joinedOn?: string | null;
  /** First month an Adventurer club reports on its own report instead; null or absent while that is off. */
  replacedFrom?: string | null;
  /** Months with a submitted Adventurer report (#1842-style links). */
  adventurerSubmitted?: readonly string[];
  backgroundChecks: { missing: number; notInCompliance: number; expiringSoon: number };
  reports: ReadonlyArray<{ reportMonth: string; status: "DRAFT" | "SUBMITTED"; totalPoints: number; onTimePoints: number; reviewedAt?: Date | null }>;
  /** Attendance points applied for events in this club year (#1677), with the event as the reason. Optional so older callers keep compiling. */
  attendancePoints?: ClubEventPoints;
};

export type AreaClubSummary = {
  id: string;
  name: string;
  church: string;
  city?: string | null;
  directors: string[];
  rosterSize: number;
  adultCount: number;
  registrationOnTime: boolean;
  backgroundChecks: AreaSummaryInput["backgroundChecks"];
  months: MonthCell[];
  submitted: number;
  late: number;
  drafts: number;
  missing: number;
  lastReportMonth: string | null;
  reportPoints: number;
  /** Attendance points from events (#1677); part of `totalPoints`. Counts only. */
  eventPoints: number;
  eventAwards: ClubEventPoints["awards"];
  totalPoints: number;
};

/** One row per club and event for the points board's "Event points" list (#1677), by club name then event. */
export function eventAwardRows(clubs: ReadonlyArray<Pick<AreaClubSummary, "id" | "name" | "eventAwards">>) {
  return clubs
    .flatMap((club) => club.eventAwards.map((award) => ({ clubId: club.id, clubName: club.name, eventId: award.eventId, eventName: award.eventName, points: award.points })))
    .sort((a, b) => a.clubName.localeCompare(b.clubName) || a.eventName.localeCompare(b.eventName) || a.eventId.localeCompare(b.eventId));
}

/** The yearly registration points: what is left of the total after report points and event points. */
export function registrationPointsOf(club: { totalPoints: number; reportPoints: number; eventPoints?: number }) {
  return club.totalPoints - club.reportPoints - (club.eventPoints ?? 0);
}

/** One month's status for one club. Only submitted reports earn points. */
export function monthCell(
  month: string,
  report: AreaSummaryInput["reports"][number] | undefined,
  now: Date,
  joinedOn: string | null = null,
  replacedFrom: string | null = null,
  ownSubmitted = false,
): MonthCell {
  if (report?.status === "SUBMITTED") {
    return { month, status: report.onTimePoints > 0 ? "SUBMITTED" : "LATE", points: report.totalPoints, reviewed: Boolean(report.reviewedAt) };
  }
  if (report?.status === "DRAFT") return { month, status: "DRAFT", points: null };
  if (ownSubmitted && replacedFrom && month >= replacedFrom) return { month, status: "ADVENTURER", points: null, submitted: true };
  // Before the club joined, with no report: nothing is owed, so it is "not yet due" like a future month (#1410).
  if (monthNotDueForClub(month, joinedOn, false)) return { month, status: "FUTURE", points: null };
  // The club reports this month on the Adventurer report instead, so it is neither due nor missing.
  if (replacedFrom && month >= replacedFrom) return { month, status: "ADVENTURER", points: null };
  if (month > calendarDateIn(now).slice(0, 7)) return { month, status: "FUTURE", points: null };
  return { month, status: isLockedForClub(month, now) ? "MISSING" : "DUE", points: null };
}

export function summarizeClub(input: AreaSummaryInput, clubYear: string, now: Date): AreaClubSummary {
  const byMonth = new Map(input.reports.map((report) => [report.reportMonth, report]));
  const months = clubYearMonths(clubYear).map((month) => monthCell(month, byMonth.get(month), now, input.joinedOn ?? null, input.replacedFrom ?? null, input.adventurerSubmitted?.includes(month) ?? false));
  const submittedReports = input.reports.filter((report) => report.status === "SUBMITTED");
  const submittedMonths = months.filter((cell) => cell.status === "SUBMITTED" || cell.status === "LATE");
  return {
    id: input.id,
    name: input.name,
    church: input.church,
    city: input.city ?? null,
    directors: input.directors,
    rosterSize: input.rosterSize,
    adultCount: input.adultCount ?? 0,
    registrationOnTime: input.registrationOnTime,
    backgroundChecks: input.backgroundChecks,
    months,
    submitted: submittedMonths.length,
    late: months.filter((cell) => cell.status === "LATE").length,
    drafts: months.filter((cell) => cell.status === "DRAFT").length,
    missing: months.filter((cell) => cell.status === "MISSING").length,
    lastReportMonth: submittedMonths.length > 0 ? submittedMonths[submittedMonths.length - 1]!.month : null,
    reportPoints: submittedReports.reduce((sum, report) => sum + report.totalPoints, 0),
    // The same figure the club's own overview shows: reports plus the on-time yearly registration.
    eventPoints: input.attendancePoints?.total ?? 0,
    eventAwards: input.attendancePoints?.awards ?? [],
    totalPoints: yearToDate(submittedReports, input.registrationOnTime, input.attendancePoints?.total ?? 0),
  };
}

/** One club-year month's counts across a set of clubs (#1312). Staff only: it carries Reviewed (#1246). */
export type MonthlyStatusTotals = {
  month: string;
  label: string;
  /** Clubs counted: every club passed in. */
  clubs: number;
  /** Submitted, including late: the same rule as `AreaClubSummary.submitted`. */
  submitted: number;
  /** Late is a subset of submitted. */
  late: number;
  /** Submitted records a Clubs Administrator marked Reviewed. */
  reviewed: number;
  submittedNotReviewed: number;
  drafts: number;
  /** MISSING only; a month still before the 10th is `due`. */
  missing: number;
  due: number;
  future: number;
};

/**
 * Per-month counts for the staff chart and summary band, one entry per club-year month (September to August).
 * Only tallies the cells `summarizeClub` already built, so summing a field over the months equals the same field
 * summed over the clubs (`submitted`, `late`, `drafts`, `missing`). No new counting rule.
 */
export function monthlyStatusTotals(clubs: readonly AreaClubSummary[], clubYear: string): MonthlyStatusTotals[] {
  return clubYearMonths(clubYear).map((month) => {
    const cells = clubs.flatMap((club) => club.months.filter((cell) => cell.month === month));
    const count = (test: (cell: MonthCell) => boolean) => cells.filter(test).length;
    const isSubmitted = (cell: MonthCell) => cell.status === "SUBMITTED" || cell.status === "LATE";
    const reviewed = count((cell) => isSubmitted(cell) && cell.reviewed === true);
    const submitted = count(isSubmitted);
    return {
      month,
      label: reportMonthLabel(month),
      // A club on the Adventurer report that month is not one of the clubs a Monthly Record is expected from.
      clubs: clubs.length - count((cell) => cell.status === "ADVENTURER"),
      submitted,
      late: count((cell) => cell.status === "LATE"),
      reviewed,
      submittedNotReviewed: submitted - reviewed,
      drafts: count((cell) => cell.status === "DRAFT"),
      missing: count((cell) => cell.status === "MISSING"),
      due: count((cell) => cell.status === "DUE"),
      future: count((cell) => cell.status === "FUTURE"),
    };
  });
}

export type LeaderboardSort = "points" | "name";

export function parseLeaderboardSort(value: string | undefined): LeaderboardSort {
  return value === "name" ? "name" : "points";
}

/** Highest points first (ties by name), or by name. Never mutates the input. */
export function sortLeaderboard<T extends { name: string; totalPoints: number }>(clubs: readonly T[], sort: LeaderboardSort) {
  return [...clubs].sort((a, b) =>
    sort === "name" ? a.name.localeCompare(b.name) : b.totalPoints - a.totalPoints || a.name.localeCompare(b.name));
}

/** The club-name search the area-coordinator tabs share (#791): the text typed, trimmed and capped. */
export function parseClubQuery(value: string | string[] | undefined) {
  const text = firstParam(value);
  return (text ?? "").trim().slice(0, 80);
}

const normalizeName = (value: string) => value.toLocaleLowerCase("en-US").replace(/\s+/g, " ").trim();

/**
 * Does the text start a word in `value`? Typing "de" finds "Des Moines" but not "Pathfinder": a search that matched
 * inside words found nearly every club, since most names carry "Pathfinders". Punctuation counts as a word break.
 */
export function startsAWord(value: string, needle: string) {
  const haystack = ` ${normalizeName(value).replace(/[^\p{L}\p{N}]+/gu, " ")}`;
  return haystack.includes(` ${needle}`) || ` ${normalizeName(value)}`.includes(` ${needle}`);
}

/** Keeps clubs with a word in the name that starts with the search text, ignoring case and extra spaces. Blank keeps all. Never mutates the input. */
export function filterClubsByName<T extends { name: string }>(clubs: readonly T[], query: string | undefined) {
  const needle = normalizeName(query ?? "");
  return needle === "" ? [...clubs] : clubs.filter((club) => startsAWord(club.name, needle));
}

/**
 * The All clubs tab's search (#819): keeps clubs whose name, sponsoring church or
 * city has a word starting with the text, ignoring case and extra spaces. Blank keeps all.
 * Never mutates the input.
 */
export function filterClubsByNameChurchOrCity<T extends { name: string; sponsoringChurch?: string | null; city?: string | null }>(
  clubs: readonly T[],
  query: string | undefined,
) {
  const needle = normalizeName(query ?? "");
  if (needle === "") return [...clubs];
  return clubs.filter((club) =>
    [club.name, club.sponsoringChurch ?? "", club.city ?? ""].some((field) => startsAWord(field, needle)));
}

/**
 * The coordinator's club search (#1759): club, church, city or director name, a word starting with the text, ignoring case.
 * A sibling of `filterClubsByNameChurchOrCity`, so Monthly Records, Points and Club events keep their own matching.
 */
export function filterClubsByNameChurchCityOrDirector<T extends { name: string; sponsoringChurch?: string | null; city?: string | null; directors?: readonly string[] }>(
  clubs: readonly T[],
  query: string | undefined,
) {
  const needle = normalizeName(query ?? "");
  if (needle === "") return [...clubs];
  return clubs.filter((club) =>
    [club.name, club.sponsoringChurch ?? "", club.city ?? "", ...(club.directors ?? [])].some((field) => startsAWord(field, needle)));
}

/** The directors whose name matches the search, so a result can say which director matched. Empty for a blank search. */
export function matchingDirectors(directors: readonly string[], query: string | undefined) {
  const needle = normalizeName(query ?? "");
  return needle === "" ? [] : directors.filter((director) => startsAWord(director, needle));
}

/** Plain-language description of a chart, for screen readers. */
export function pointsChartDescription(clubs: ReadonlyArray<{ name: string; totalPoints: number }>, clubYear: string) {
  if (clubs.length === 0) return `No active clubs for ${clubYear}.`;
  const top = clubs.reduce((best, club) => (club.totalPoints > best.totalPoints ? club : best), clubs[0]!);
  return `Bar chart of club year ${clubYear} total points for ${clubs.length} ${clubs.length === 1 ? "club" : "clubs"}. `
    + `Highest: ${top.name} with ${top.totalPoints.toLocaleString("en-US")} points. The same numbers are in the table below.`;
}

function cellText(cell: MonthCell) {
  if (cell.status === "LATE") return `${cell.points} (late)`;
  if (cell.points !== null) return String(cell.points);
  return cell.status === "MISSING" || cell.status === "DRAFT" || cell.status === "DUE" ? monthStatusLabels[cell.status].toLowerCase() : "";
}

/** The monthly summary table: points or status for each month, then club-year totals. An Event points column appears only when a club has some (#1677). */
export function areaSummaryCsv(clubYear: string, clubs: readonly AreaClubSummary[]) {
  const months = clubYearMonths(clubYear);
  const withEvents = clubs.some((club) => club.eventPoints > 0);
  const rows: Array<Array<string | number>> = [[
    "Club", "Sponsoring church", ...months.map(reportMonthLabel),
    "Submitted", "Late", "Draft", "Missing", "Report points", "Yearly registration points", ...(withEvents ? ["Event points"] : []), "Total points",
  ]];
  for (const club of clubs) {
    rows.push([
      club.name, club.church,
      ...club.months.map(cellText),
      club.submitted, club.late, club.drafts, club.missing,
      club.reportPoints, registrationPointsOf(club), ...(withEvents ? [club.eventPoints] : []), club.totalPoints,
    ]);
  }
  return toCsv(rows);
}

/** The points leaderboard: one row per club, highest first. */
export function areaPointsCsv(clubYear: string, clubs: readonly AreaClubSummary[]) {
  const withEvents = clubs.some((club) => club.eventPoints > 0);
  const rows: Array<Array<string | number>> = [["Rank", "Club", "Sponsoring church", "Club year", "Report points", "Yearly registration points", ...(withEvents ? ["Event points"] : []), "Total points"]];
  sortLeaderboard(clubs, "points").forEach((club, index) => {
    rows.push([index + 1, club.name, club.church, clubYear, club.reportPoints, registrationPointsOf(club), ...(withEvents ? [club.eventPoints] : []), club.totalPoints]);
  });
  return toCsv(rows);
}

export type AreaEventClubRow = {
  organizationId: string;
  name: string;
  status: "NOT_REGISTERED" | "REGISTERED" | "WAITLISTED" | "CANCELLED" | "DRAFT";
  headcount: number | null;
};

export const eventStatusLabels: Record<AreaEventClubRow["status"], string> = {
  NOT_REGISTERED: "Not registered",
  DRAFT: registrationStatusWords.DRAFT,
  REGISTERED: "Registered",
  WAITLISTED: registrationStatusWords.WAITLISTED,
  CANCELLED: registrationStatusWords.CANCELLED,
};

/** Headcount across registered clubs only (waitlisted and cancelled clubs don't count). */
export function eventHeadcount(rows: readonly AreaEventClubRow[]) {
  return rows.reduce((sum, row) => sum + (row.status === "REGISTERED" ? row.headcount ?? 0 : 0), 0);
}

export function registrationStatusFor(status: string | null | undefined): AreaEventClubRow["status"] {
  if (!status) return "NOT_REGISTERED";
  if (status === "SUBMITTED" || status === "CONFIRMED") return "REGISTERED";
  if (status === "WAITLISTED") return "WAITLISTED";
  if (status === "CANCELLED") return "CANCELLED";
  return "DRAFT";
}
