import { calendarDateIn } from "@/modules/calendar/domain";
import { clubYearMonths, formatDueDate, monthNotDueForClub } from "@/modules/club-reports/domain";

/**
 * The Adventurer clubs' own monthly report: the pure rules. Off unless conference staff turn it on, and then only for
 * Adventurer clubs from the chosen first month. A month that already has a Pathfinder Monthly Record (draft or
 * submitted) keeps the Pathfinder one. The due day only labels a report Due or Late; it never locks anything.
 */

export type AdventurerReportSetting = { enabled: boolean; startMonth: string | null; dueDay: number | null; areaReview: boolean };

export const ADVENTURER_REPORTS_OFF: AdventurerReportSetting = { enabled: false, startMonth: null, dueDay: null, areaReview: false };

export type MonthlyReportKind = "ADVENTURER" | "PATHFINDER";

/**
 * The first month from which a club owes no Pathfinder Monthly Record because it reports on the Adventurer report
 * instead; null when the switch is off or the club is not an Adventurer club.
 */
export function replacedFromFor(setting: AdventurerReportSetting, clubKind: string | null | undefined): string | null {
  return setting.enabled && clubKind === "ADVENTURER" ? setting.startMonth : null;
}

/** Which report one club and month uses. The one rule pages and APIs share. */
export function reportKindFor(input: {
  setting: AdventurerReportSetting;
  clubKind: string | null | undefined;
  reportMonth: string;
  hasPathfinderRecord: boolean;
  hasAdventurerReport: boolean;
}): MonthlyReportKind {
  const from = replacedFromFor(input.setting, input.clubKind);
  if (!from || input.hasPathfinderRecord) return "PATHFINDER";
  return input.hasAdventurerReport || input.reportMonth >= from ? "ADVENTURER" : "PATHFINDER";
}

/** "2026-10" with day 10 gives "2026-11-10"; null with no due day. */
export function adventurerDueDate(reportMonth: string, dueDay: number | null): string | null {
  if (dueDay === null) return null;
  const [year, month] = reportMonth.split("-").map(Number) as [number, number];
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(dueDay).padStart(2, "0")}`;
}

/** Whether a report came in (or, unfiled, now is) after its due date. Never true with no due day. */
export function isAdventurerLate(reportMonth: string, dueDay: number | null, at: Date): boolean {
  const due = adventurerDueDate(reportMonth, dueDay);
  return due !== null && calendarDateIn(at) > due;
}

/** The words a month in a list shows. */
export function adventurerStatusText(
  reportMonth: string,
  report: { status: "DRAFT" | "SUBMITTED"; firstSubmittedAt: Date | string | null } | null | undefined,
  dueDay: number | null,
  now: Date,
): string {
  if (report?.status === "SUBMITTED") {
    const first = report.firstSubmittedAt ? new Date(report.firstSubmittedAt) : null;
    return first && isAdventurerLate(reportMonth, dueDay, first) ? "Submitted late" : "Submitted";
  }
  const due = adventurerDueDate(reportMonth, dueDay);
  const state = due === null ? "Not submitted" : isAdventurerLate(reportMonth, dueDay, now) ? `Late · was due ${formatDueDate(due)}` : `Due ${formatDueDate(due)}`;
  return report ? `Draft · ${state}` : state;
}

/** What a covered club's pages need to know about its own reports for one club year. */
export type AdventurerCoverage = {
  dueDay: number | null;
  reports: ReadonlyArray<{ reportMonth: string; status: "DRAFT" | "SUBMITTED"; firstSubmittedAt: Date | string | null }>;
};

/**
 * The club year's months through this one that are on the Adventurer report, oldest first. A month with a Monthly Record
 * stays a Monthly Record month, and a month before the club joined is left out unless it has a report.
 */
export function adventurerMonths(input: {
  clubYear: string;
  now: Date;
  replacedFrom: string | null;
  joinedOn: string | null;
  recordMonths: ReadonlySet<string>;
  coverage: AdventurerCoverage;
}): string[] {
  const { replacedFrom } = input;
  if (!replacedFrom) return [];
  const current = calendarDateIn(input.now).slice(0, 7);
  const filed = new Set(input.coverage.reports.map((report) => report.reportMonth));
  return clubYearMonths(input.clubYear).filter((month) =>
    month >= replacedFrom && month <= current && !input.recordMonths.has(month) && !monthNotDueForClub(month, input.joinedOn, filed.has(month)));
}

/** Area Coordinators review reports only while the report itself is on and the review switch is on too. */
export function adventurerReviewOn(setting: AdventurerReportSetting) {
  return setting.enabled && setting.areaReview;
}

export type AdventurerReviewOutcome = "OK" | "RETURNED";

export const ADVENTURER_REVIEW_NOTE_MAX_LENGTH = 500;

/** The checked decision on a whole report. A note goes only with a return, where it is required; OK has none. */
export function checkReportDecision(input: { outcome: string; note?: string | null }): { ok: true; outcome: AdventurerReviewOutcome; note: string } | { ok: false; message: string } {
  if (input.outcome !== "OK" && input.outcome !== "RETURNED") return { ok: false, message: "Choose OK or Return." };
  const note = input.outcome === "RETURNED" ? (input.note ?? "").trim() : "";
  if (note.length > ADVENTURER_REVIEW_NOTE_MAX_LENGTH) return { ok: false, message: `Keep the note to ${ADVENTURER_REVIEW_NOTE_MAX_LENGTH} characters or fewer.` };
  if (input.outcome === "RETURNED" && note.length === 0) return { ok: false, message: "Add a note telling the club what to change." };
  return { ok: true, outcome: input.outcome, note };
}
