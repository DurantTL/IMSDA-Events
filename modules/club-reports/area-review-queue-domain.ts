import { sortRows, type SortDirection, type SortState, type SortValue } from "@/lib/list-sort";
import { pointItems } from "@/modules/club-reports/domain";

/**
 * The Area Coordinator's "to review" list (#1701), the pure side. A submitted record still waits for a decision while
 * at least one of its point items has no current decision (OK or Returned). Client-safe: no data access.
 */

export const REVIEW_QUEUE_PATH = "/account/area-clubs/reports/to-review";
export const REVIEW_QUEUE_PAGE_SIZE = 25;

export type ReviewQueueRow = {
  organizationId: string;
  clubName: string;
  reportMonth: string;
  /** Items with no current decision, out of `itemCount`. */
  waiting: number;
  itemCount: number;
};

/** How many point items have no current decision. A decision on an unknown item key never counts. */
export function itemsWaiting(decidedItemKeys: readonly string[]): number {
  const decided = new Set(decidedItemKeys);
  return pointItems.filter((item) => !decided.has(item.key)).length;
}

export const REVIEW_QUEUE_SORT_COLUMNS = ["club", "month", "waiting"] as const;
export type ReviewQueueSortColumn = typeof REVIEW_QUEUE_SORT_COLUMNS[number];
export const REVIEW_QUEUE_DEFAULT_SORT: SortState<ReviewQueueSortColumn> = { key: "month", dir: "asc" };
export const reviewQueueAccessors: Record<ReviewQueueSortColumn, (row: ReviewQueueRow) => SortValue> = {
  club: (row) => row.clubName,
  month: (row) => row.reportMonth,
  waiting: (row) => row.waiting,
};

const FIXED_ORDER_ACCESSORS = {
  club: reviewQueueAccessors.club,
  month: reviewQueueAccessors.month,
  id: (row: ReviewQueueRow) => row.organizationId,
};

/**
 * Sorts the rows by the chosen column. `sortRows` keeps input order for equal values, so the rows are first put in a
 * fixed order (club name, then month, then club id); equal values then always come back in the same order.
 */
export function sortReviewQueueRows(rows: readonly ReviewQueueRow[], key: ReviewQueueSortColumn | null, dir: SortDirection): ReviewQueueRow[] {
  const fixed = sortRows(sortRows(sortRows(rows, "id", "asc", FIXED_ORDER_ACCESSORS), "month", "asc", FIXED_ORDER_ACCESSORS), "club", "asc", FIXED_ORDER_ACCESSORS);
  return sortRows(fixed, key, dir, reviewQueueAccessors);
}

/** "3 records waiting for item review", "1 record waiting for item review". */
export function reviewQueueCountText(count: number): string {
  return `${count} ${count === 1 ? "record" : "records"} waiting for item review`;
}
