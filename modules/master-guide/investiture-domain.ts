/**
 * The Master Guide investiture list (#1698), pure: candidates the conference approved, who they are, their club and ministry,
 * when they were approved and their mentor. Filters are a club year or an approval date range. No birth date, health,
 * insurance or guardian detail is ever part of a row.
 */

import { parseSortParams, sortRows, type SortState } from "@/lib/list-sort";
import { parseCalendarDate } from "@/modules/club-rosters/domain";
import { clubKindLabel } from "@/modules/organizations/club-kind";
import { formatMasterGuideDate } from "@/modules/master-guide/domain";

export type InvestitureRow = {
  id: string;
  name: string;
  organizationId: string;
  clubName: string;
  clubKind: string | null;
  /** The club year the conference approval fell in, e.g. "2026-27". */
  clubYear: string;
  /** Calendar date, YYYY-MM-DD. */
  approvedOn: string;
  startedOn: string;
  mentorName: string | null;
  /** How many of the card's requirements are recorded, like "12 of 27". Shown on the page, not exported. */
  checklist: string;
};

export type InvestitureFilters = { clubYear: string | null; from: string | null; to: string | null };

type Params = Record<string, string | string[] | undefined>;

const CLUB_YEAR = /^\d{4}-\d{2}$/;

function first(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}

/** Reads the filters from search params. Anything that is not a club year or a real calendar date is ignored, never trusted. */
export function parseInvestitureFilters(params: Params): InvestitureFilters {
  const clubYear = first(params.clubYear);
  const from = first(params.from);
  const to = first(params.to);
  return {
    clubYear: CLUB_YEAR.test(clubYear) ? clubYear : null,
    from: parseCalendarDate(from) ? from : null,
    to: parseCalendarDate(to) ? to : null,
  };
}

export function hasInvestitureFilters(filters: InvestitureFilters) {
  return Object.values(filters).some(Boolean);
}

/** The query string for the filters (only what is set), for links and the export. */
export function investitureQueryString(filters: InvestitureFilters, sort: SortState<InvestitureSort> = DEFAULT_INVESTITURE_SORT, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
  if (sort.key !== DEFAULT_INVESTITURE_SORT.key || sort.dir !== DEFAULT_INVESTITURE_SORT.dir) {
    params.set("sort", sort.key ?? DEFAULT_INVESTITURE_SORT.key!);
    params.set("dir", sort.dir);
  }
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  const text = params.toString();
  return text ? `?${text}` : "";
}

export function filterInvestiture(rows: readonly InvestitureRow[], filters: InvestitureFilters): InvestitureRow[] {
  return rows.filter((row) =>
    (!filters.clubYear || row.clubYear === filters.clubYear)
    && (!filters.from || row.approvedOn >= filters.from)
    && (!filters.to || row.approvedOn <= filters.to));
}

export const INVESTITURE_SORTS = ["name", "club", "approved"] as const;
export type InvestitureSort = (typeof INVESTITURE_SORTS)[number];
/** Oldest approval first: the order an investiture program reads in. */
export const DEFAULT_INVESTITURE_SORT: SortState<InvestitureSort> = { key: "approved", dir: "asc" };

export function parseInvestitureSort(params: Params): SortState<InvestitureSort> {
  return parseSortParams({ sort: params.sort, dir: params.dir }, INVESTITURE_SORTS, DEFAULT_INVESTITURE_SORT);
}

const byName = (a: InvestitureRow, b: InvestitureRow) => a.name.localeCompare(b.name);

/** Name, then club, then the approval date break ties, so the order is stable. Rows with no value sort last. */
export function sortInvestiture(rows: readonly InvestitureRow[], sort: SortState<InvestitureSort> = DEFAULT_INVESTITURE_SORT): InvestitureRow[] {
  const settled = [...rows].sort((a, b) => a.approvedOn.localeCompare(b.approvedOn) || a.clubName.localeCompare(b.clubName) || byName(a, b));
  return sortRows(settled, sort.key ?? DEFAULT_INVESTITURE_SORT.key, sort.dir, {
    name: (row) => row.name,
    club: (row) => row.clubName,
    approved: (row) => row.approvedOn,
  });
}

/** The club years that appear in the list, newest first, for the filter's choices. */
export function investitureClubYears(rows: readonly InvestitureRow[]): string[] {
  return [...new Set(rows.map((row) => row.clubYear))].sort().reverse();
}

export const INVESTITURE_CSV_HEADER = ["Name", "Club", "Ministry", "Club year", "Conference approved", "Started", "Mentor"] as const;

/** The export: the header, then one line per candidate with exactly the page's columns. Text cells are guarded against spreadsheet formulas by `toCsv`. */
export function investitureCsvRows(rows: readonly InvestitureRow[]): Array<Array<string | number>> {
  return [
    [...INVESTITURE_CSV_HEADER],
    ...rows.map((row) => [row.name, row.clubName, clubKindLabel(row.clubKind), row.clubYear, row.approvedOn, row.startedOn, row.mentorName ?? ""]),
  ];
}

export const investitureDate = formatMasterGuideDate;
