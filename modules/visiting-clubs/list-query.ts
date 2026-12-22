import { parseSortParams, type SortState } from "@/lib/list-sort";
import { VISITING_CLUB_STATUSES, type VisitingClubStatusValue } from "@/modules/visiting-clubs/domain";

/** The staff requests list's address (#2292): search, status filter, order and page. The server filters and pages. */
export const VISITING_REQUEST_PAGE_SIZE = 25;
export const VISITING_SORT_COLUMNS = ["club", "director", "event", "submitted", "status"] as const;
export type VisitingSortColumn = (typeof VISITING_SORT_COLUMNS)[number];
/** Waiting first: the status column's own order is waiting, approved, declined. */
export const VISITING_DEFAULT_SORT: SortState<VisitingSortColumn> = { key: "status", dir: "asc" };

export type VisitingRequestQuery = {
  search: string;
  state: VisitingClubStatusValue | "ALL";
  sort: SortState<VisitingSortColumn>;
  page: number;
};

export const DEFAULT_VISITING_REQUEST_QUERY: VisitingRequestQuery = { search: "", state: "ALL", sort: VISITING_DEFAULT_SORT, page: 1 };

export function parseVisitingRequestQuery(raw: Record<string, string | string[] | undefined>): VisitingRequestQuery {
  const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : "");
  const state = one(raw.state);
  const page = Number.parseInt(one(raw.page), 10);
  return {
    search: one(raw.q).trim().slice(0, 100),
    state: (VISITING_CLUB_STATUSES as readonly string[]).includes(state) ? (state as VisitingClubStatusValue) : "ALL",
    sort: parseSortParams({ sort: raw.sort, dir: raw.dir }, VISITING_SORT_COLUMNS, VISITING_DEFAULT_SORT),
    page: Number.isSafeInteger(page) && page > 0 ? page : 1,
  };
}

/** The requests list's address for a query; defaults are left out. */
export function visitingListHref(query: VisitingRequestQuery): string {
  const params = new URLSearchParams({ status: "visiting" });
  if (query.search) params.set("q", query.search);
  if (query.state !== "ALL") params.set("state", query.state);
  if (query.sort.key && (query.sort.key !== VISITING_DEFAULT_SORT.key || query.sort.dir !== VISITING_DEFAULT_SORT.dir)) {
    params.set("sort", query.sort.key);
    params.set("dir", query.sort.dir);
  }
  if (query.page > 1) params.set("page", String(query.page));
  return `/admin/clubs/applications?${params.toString()}`;
}
