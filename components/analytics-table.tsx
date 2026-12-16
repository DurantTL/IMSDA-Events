import { ColumnHeader } from "@/components/column-header";
import { SortOrderNote } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { serverSort, sortOrderText, sortRows, type ServerSort, type SortValue } from "@/lib/list-sort";
import styles from "./analytics-table.module.css";

/**
 * A table of counts for the analytics pages (#1560): the first column names the row (a club, a ministry, a year) and the
 * others are numbers or rates. Sortable from its headers (#1458) when the page passes its address and search; a table that
 * is a fixed list of a few rows passes neither. Each cell carries its column name for the phone cards (#686). Data in,
 * markup out: nothing here counts or reads.
 */

export type AnalyticsRow = {
  /** What shows in each column. */
  cells: string[];
  /** What each column sorts by (the same numbers the cells show); the cell text is used where this is left out. */
  values?: SortValue[];
};

const COLUMN_KEYS = ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"] as const;
export type AnalyticsColumn = (typeof COLUMN_KEYS)[number];

/** The sort of one table, read from the address: only the table's own column positions are ever accepted. */
export function analyticsSorting(path: string, search: Record<string, string | string[] | undefined>, prefix: string, columns: number): ServerSort<AnalyticsColumn> {
  return serverSort<AnalyticsColumn>(path, search, COLUMN_KEYS.slice(0, columns), { key: null, dir: "asc" }, { prefix });
}

/** The rows in the chosen order (the given order when no column is chosen). Equal values keep the given order. */
export function sortAnalyticsRows(rows: readonly AnalyticsRow[], sorting: ServerSort<AnalyticsColumn>): AnalyticsRow[] {
  const accessors = Object.fromEntries(COLUMN_KEYS.map((key, index) => [key, (row: AnalyticsRow) => (row.values ? row.values[index] : row.cells[index])])) as Record<AnalyticsColumn, (row: AnalyticsRow) => SortValue>;
  return sorting.order.key ? sortRows(rows, sorting.order.key, sorting.order.dir, accessors) : [...rows];
}

export function AnalyticsTable({ caption, head, rows, empty = "Nothing counted yet.", sorting }: {
  caption: string;
  head: readonly string[];
  /** Already in the order to show: the page sorts with `sortAnalyticsRows`, so a paged table sorts before it pages. */
  rows: readonly AnalyticsRow[];
  empty?: string;
  /** From `analyticsSorting`; leave it out for a table that is a short fixed list. */
  sorting?: ServerSort<AnalyticsColumn>;
}) {
  const sortedIndex = sorting?.order.key ? COLUMN_KEYS.indexOf(sorting.order.key) : -1;
  return (
    <div className={`report-table-wrap ${styles.wrap}`}>
      <table className={`report-table table-cards ${styles.table}`} role="table">
        <caption>{caption}{sorting?.order.key && <SortOrderNote>{sortOrderText(head[sortedIndex]!.toLowerCase(), sorting.order.dir, sortedIndex === 0 ? "text" : "number")}</SortOrderNote>}</caption>
        <thead role="rowgroup"><tr role="row">{head.map((label, index) => <ColumnHeader column={COLUMN_KEYS[index]!} key={label} label={label} sorting={sorting} />)}</tr></thead>
        <tbody role="rowgroup">
          {rows.length === 0
            ? <tr role="row"><td colSpan={head.length} role="cell">{empty}</td></tr>
            : rows.map((row, index) => (
              <tr key={index} role="row">
                {row.cells.map((cell, cellIndex) => (cellIndex === 0
                  ? <th key={cellIndex} role="rowheader" scope="row">{cell}</th>
                  : <td key={cellIndex} {...cardCell(head[cellIndex] ?? null)}>{cell}</td>))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
