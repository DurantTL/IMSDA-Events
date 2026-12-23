import { clubYearMonths, isLockedForClub, isOnTime, monthNotDueForClub } from "@/modules/club-reports/domain";
import { CLUB_KINDS, clubKindLabel, type ClubKindValue } from "@/modules/organizations/club-kind";

/**
 * Community health (#1560, ADR 0022), the pure side: how club participation is counted for a club year and compared with
 * the year before. Counts only. A club is a club, never a person; roster figures are totals and never name anyone.
 * Client-safe: no data access.
 */

/** "Area" on this page means a ministry (Pathfinder or Adventurer) and, separately, the church district a club is filed under. */
export const NO_DISTRICT = "District not set";

export type CommunityClub = { id: string; kind: ClubKindValue; district: string | null; joinedOn: string | null; replacedFrom?: string | null };
export type RosterCount = { organizationId: string; attendeeType: string; count: number };
export type ReportFact = { organizationId: string; reportMonth: string; status: string; firstSubmittedAt: Date | null };

/** Everything read for one club year. `clubs` holds only the clubs registered that year (see `isRegistered`). */
export type YearInput = {
  clubYear: string;
  clubs: readonly CommunityClub[];
  roster: readonly RosterCount[];
  reports: readonly ReportFact[];
  /** One entry for each submitted or confirmed club event registration in the year. */
  eventRegistrations: ReadonlyArray<{ organizationId: string }>;
};

/**
 * A club is "registered" for a club year when it has at least one active member on that year's roster. The roster is the
 * year's registration: it is what a club fills in to start the year (and what the Monthly Record and events draw on).
 */
export const REGISTERED_DEFINITION = "A club counts as registered for a club year when it has at least one active member on that year's roster.";

export type Figures = {
  clubs: number;
  members: number;
  youth: number;
  adultsAndStaff: number;
  eventRegistrations: number;
  clubsRegisteringForEvents: number;
  /** Club months already past their due date (the 10th of the next month), for clubs registered that year. */
  recordsDue: number;
  recordsSubmitted: number;
  recordsOnTime: number;
};

export const rate = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null);
export const percentText = (value: number | null) => (value === null ? "No data" : `${Math.round(value * 100)}%`);

/** The figures for the clubs that pass `include` (every club when it is left out). */
export function figuresFor(input: YearInput, now: Date, include: (club: CommunityClub) => boolean = () => true): Figures {
  const clubs = input.clubs.filter(include);
  const ids = new Set(clubs.map((club) => club.id));
  let youth = 0;
  let adultsAndStaff = 0;
  for (const row of input.roster) {
    if (!ids.has(row.organizationId)) continue;
    if (row.attendeeType === "YOUTH") youth += row.count;
    else if (row.attendeeType === "ADULT" || row.attendeeType === "STAFF") adultsAndStaff += row.count;
  }
  // Underage rows (a leader's own small children) are counted in the total only, never split out.
  const members = input.roster.filter((row) => ids.has(row.organizationId)).reduce((sum, row) => sum + row.count, 0);
  const registering = new Set<string>();
  let eventRegistrations = 0;
  for (const entry of input.eventRegistrations) {
    if (!ids.has(entry.organizationId)) continue;
    eventRegistrations += 1;
    registering.add(entry.organizationId);
  }
  let recordsDue = 0;
  let recordsSubmitted = 0;
  let recordsOnTime = 0;
  const months = clubYearMonths(input.clubYear).filter((month) => isLockedForClub(month, now));
  for (const club of clubs) {
    const own = input.reports.filter((report) => report.organizationId === club.id);
    const submitted = new Map(own.filter((report) => report.status === "SUBMITTED").map((report) => [report.reportMonth, report]));
    const withAny = new Set(own.map((report) => report.reportMonth));
    for (const month of months) {
      if (monthNotDueForClub(month, club.joinedOn, withAny.has(month), club.replacedFrom)) continue;
      recordsDue += 1;
      const report = submitted.get(month);
      if (!report) continue;
      recordsSubmitted += 1;
      if (report.firstSubmittedAt && isOnTime(month, report.firstSubmittedAt)) recordsOnTime += 1;
    }
  }
  return { clubs: clubs.length, members, youth, adultsAndStaff, eventRegistrations, clubsRegisteringForEvents: registering.size, recordsDue, recordsSubmitted, recordsOnTime };
}

export const submissionRate = (figures: Figures) => rate(figures.recordsSubmitted, figures.recordsDue);
export const onTimeRate = (figures: Figures) => rate(figures.recordsOnTime, figures.recordsDue);

export type Retention = { previous: number; returned: number; notReturned: number; newOrReturning: number; rate: number | null };

/** Of the clubs registered the year before, how many are registered this year; and how many registered this year that were not. */
export function retentionOf(previous: YearInput | null, current: YearInput, include: (club: CommunityClub) => boolean = () => true): Retention | null {
  if (!previous) return null;
  const before = new Set(previous.clubs.filter(include).map((club) => club.id));
  const now = new Set(current.clubs.filter(include).map((club) => club.id));
  let returned = 0;
  for (const id of before) if (now.has(id)) returned += 1;
  return { previous: before.size, returned, notReturned: before.size - returned, newOrReturning: now.size - returned, rate: rate(returned, before.size) };
}

export type Change = { direction: "up" | "down" | "same"; text: string };

/** "Up 4 from last year (20 to 24)": counts, so the plain difference is the honest figure. */
export function countChange(current: number, previous: number | null, previousYear: string | null): Change | null {
  if (previous === null || previousYear === null) return null;
  const diff = current - previous;
  if (diff === 0) return { direction: "same", text: `Same as ${previousYear} (${previous}).` };
  return { direction: diff > 0 ? "up" : "down", text: `${diff > 0 ? "Up" : "Down"} ${Math.abs(diff)} from ${previousYear} (${previous} to ${current}).` };
}

/** A rate's change in percentage points. */
export function rateChange(current: number | null, previous: number | null, previousYear: string | null): Change | null {
  if (current === null || previous === null || previousYear === null) return null;
  const points = Math.round(current * 100) - Math.round(previous * 100);
  if (points === 0) return { direction: "same", text: `Same as ${previousYear}.` };
  return { direction: points > 0 ? "up" : "down", text: `${points > 0 ? "Up" : "Down"} ${Math.abs(points)} percentage ${Math.abs(points) === 1 ? "point" : "points"} from ${previousYear}.` };
}

export const previousClubYear = (clubYear: string, back = 1) => {
  const start = Number(clubYear.slice(0, 4)) - back;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
};

/** A `?year=` value: a real club year ("2026-27": the second part follows the first), else null. */
export function parseCommunityYear(value: string | string[] | undefined): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}$/.test(value)) return null;
  const start = Number(value.slice(0, 4));
  return start >= 2000 && start <= 2100 && previousClubYear(`${start + 1}-00`) === value ? value : null;
}

export type GroupRow = {
  group: string;
  clubs: number;
  previousClubs: number | null;
  retained: number | null;
  retentionRate: number | null;
  members: number;
  eventRegistrations: number;
  submissionRate: number | null;
};

function groupRow(group: string, current: YearInput, previous: YearInput | null, now: Date, include: (club: CommunityClub) => boolean): GroupRow {
  const figures = figuresFor(current, now, include);
  const retention = retentionOf(previous, current, include);
  return {
    group,
    clubs: figures.clubs,
    previousClubs: retention ? retention.previous : null,
    retained: retention ? retention.returned : null,
    retentionRate: retention ? retention.rate : null,
    members: figures.members,
    eventRegistrations: figures.eventRegistrations,
    submissionRate: submissionRate(figures),
  };
}

/** One row for each ministry that has a club in either year, in the fixed Pathfinder, Adventurer order. */
export function byMinistry(current: YearInput, previous: YearInput | null, now: Date): GroupRow[] {
  return CLUB_KINDS
    .filter((kind) => current.clubs.some((club) => club.kind === kind) || previous?.clubs.some((club) => club.kind === kind))
    .map((kind) => groupRow(clubKindLabel(kind), current, previous, now, (club) => club.kind === kind));
}

const districtOf = (club: CommunityClub) => club.district?.trim() || NO_DISTRICT;

/** One row for each church district with a club in either year, by name; clubs with no district are last. */
export function byDistrict(current: YearInput, previous: YearInput | null, now: Date): GroupRow[] {
  const names = new Set([...current.clubs, ...(previous?.clubs ?? [])].map(districtOf));
  return [...names]
    .sort((a, b) => (a === NO_DISTRICT ? 1 : b === NO_DISTRICT ? -1 : a.localeCompare(b)))
    .map((name) => groupRow(name, current, previous, now, (club) => districtOf(club) === name));
}

export type YearRow = { clubYear: string; figures: Figures; byKind: Record<ClubKindValue, number>; retention: Retention | null };

/** The year-by-year rows, oldest first. Each year's retention compares with the year before it in the list. */
export function yearRows(inputs: readonly YearInput[], now: Date): YearRow[] {
  return inputs.map((input, index) => ({
    clubYear: input.clubYear,
    figures: figuresFor(input, now),
    byKind: { PATHFINDER: input.clubs.filter((club) => club.kind === "PATHFINDER").length, ADVENTURER: input.clubs.filter((club) => club.kind === "ADVENTURER").length },
    retention: retentionOf(index > 0 ? inputs[index - 1]! : null, input),
  }));
}

export type KindEventRow = { kind: ClubKindValue; label: string; registrations: number; clubs: number; clubsRegistered: number };

/** Event registrations for each club type: how many registrations, and how many of that type's registered clubs made at least one. */
export function eventRegistrationsByKind(input: YearInput): KindEventRow[] {
  return CLUB_KINDS.map((kind) => {
    const include = (club: CommunityClub) => club.kind === kind;
    const figures = figuresFor(input, new Date(0), include);
    return { kind, label: clubKindLabel(kind), registrations: figures.eventRegistrations, clubs: figures.clubsRegisteringForEvents, clubsRegistered: figures.clubs };
  });
}
