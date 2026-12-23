import { ClipboardCheck } from "lucide-react";
import { ColumnHeader } from "@/components/column-header";
import { EmptyState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote } from "@/components/list-sort";
import { NavigationLink as Link } from "@/components/navigation-link";
import { cardCell } from "@/components/table-card-labels";
import styles from "@/components/area-review-queue.module.css";
import { sortOrderText, type ServerSort } from "@/lib/list-sort";
import type { PageSlice } from "@/lib/pagination";
import type { AdventurerQueueSortColumn, AdventurerReviewQueueRow } from "@/modules/adventurer-reports/area-review";
import { reportMonthLabel } from "@/modules/club-reports/domain";
import { reviewQueueCountText, type ReviewQueueRow, type ReviewQueueSortColumn } from "@/modules/club-reports/area-review-queue-domain";

/** A link with the count, for Overview and Monthly Records. Drawn only while there is something to review. */
export function ReviewQueueCountLink({ count, adventurerCount = 0 }: { count: number; adventurerCount?: number }) {
  if (count <= 0 && adventurerCount <= 0) return null;
  return (
    <p className={styles.toReview}>
      <ClipboardCheck aria-hidden="true" size={14} />
      {count > 0 && <span>{reviewQueueCountText(count)}.</span>}
      {adventurerCount > 0 && <span>{adventurerCount} Adventurer {adventurerCount === 1 ? "report" : "reports"} waiting for review.</span>}
      <Link className="text-button" href="/account/area-clubs/reports/to-review">Open the to-review list</Link>
    </p>
  );
}

const SORT_LABELS: Record<ReviewQueueSortColumn, { label: string; kind: "text" | "date" | "number" }> = {
  club: { label: "club name", kind: "text" },
  month: { label: "month", kind: "date" },
  waiting: { label: "items waiting", kind: "number" },
};

/** The to-review table. Each row opens the existing record page, where the decisions are made (read only for staff acting as a coordinator). */
export function ReviewQueueTable({ slice, sorting, pageHref, readOnly = false }: { slice: PageSlice<ReviewQueueRow>; sorting: ServerSort<ReviewQueueSortColumn>; pageHref: (page: number) => string; readOnly?: boolean }) {
  const sortLabel = sorting.order.key ? SORT_LABELS[sorting.order.key] : null;
  return (
    <div className="report-table-wrap">
      {sorting.order.key && sortLabel && <SortOrderNote>{sortOrderText(sortLabel.label, sorting.order.dir, sortLabel.kind)}</SortOrderNote>}
      <table className="report-table table-cards" role="table">
        <caption className="sr-only">Submitted Monthly Records with items waiting for a decision</caption>
        <thead role="rowgroup">
          <tr role="row">
            <ColumnHeader column="club" label="Club" sorting={sorting} />
            <ColumnHeader column="month" label="Month" sorting={sorting} />
            <ColumnHeader column="waiting" label="Items waiting" sorting={sorting} />
            <th role="columnheader" scope="col"><span className="sr-only">Open</span></th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {slice.items.map((row) => (
            <tr key={`${row.organizationId}-${row.reportMonth}`} role="row">
              <th role="rowheader" scope="row"><span translate="no">{row.clubName}</span></th>
              <td {...cardCell("Month")}>{reportMonthLabel(row.reportMonth)}</td>
              <td {...cardCell("Items waiting")}>{row.waiting} of {row.itemCount}</td>
              <td {...cardCell(null)}>
                <Link className="text-button" href={`/account/area/${encodeURIComponent(row.organizationId)}/reports/${row.reportMonth}`}>
                  {readOnly ? "View record" : "Review record"}<span className="sr-only">: {row.clubName}, {reportMonthLabel(row.reportMonth)}</span>
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ListPager hrefFor={pageHref} label="Records shown" noun="records" nounOne="record" slice={slice} />
    </div>
  );
}

/** Submitted Adventurer reports with no decision yet. Each row opens the record page, where the decision is made. */
export function AdventurerReviewQueue({ slice, sorting, pageHref, readOnly = false }: { slice: PageSlice<AdventurerReviewQueueRow>; sorting: ServerSort<AdventurerQueueSortColumn>; pageHref: (page: number) => string; readOnly?: boolean }) {
  return (
    <section aria-labelledby="adventurer-review-heading" className="page-stack">
      <h2 id="adventurer-review-heading">Adventurer reports</h2>
      {slice.total === 0 ? (
        <EmptyState icon={<ClipboardCheck aria-hidden="true" size={20} />} title="No Adventurer reports are waiting">
          Every submitted Adventurer report of your clubs has a decision, or none has been submitted yet.{" "}
          <Link className="text-button" href="/account/area-clubs/reports">Open Monthly Records</Link>
        </EmptyState>
      ) : (
        <div className="report-table-wrap">
          {sorting.order.key && <SortOrderNote>{sortOrderText(SORT_LABELS[sorting.order.key].label, sorting.order.dir, SORT_LABELS[sorting.order.key].kind)}</SortOrderNote>}
          <table className="report-table table-cards" role="table">
            <caption className="sr-only">Submitted Adventurer reports waiting for a decision</caption>
            <thead role="rowgroup">
              <tr role="row">
                <ColumnHeader column="club" label="Club" sorting={sorting} />
                <ColumnHeader column="month" label="Month" sorting={sorting} />
                <th role="columnheader" scope="col"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {slice.items.map((row) => (
                <tr key={`${row.organizationId}-${row.reportMonth}`} role="row">
                  <th role="rowheader" scope="row"><span translate="no">{row.clubName}</span></th>
                  <td {...cardCell("Month")}>{reportMonthLabel(row.reportMonth)}</td>
                  <td {...cardCell(null)}>
                    <Link className="text-button" href={`/account/area/${encodeURIComponent(row.organizationId)}/reports/${row.reportMonth}`}>
                      {readOnly ? "View report" : "Review report"}<span className="sr-only">: {row.clubName}, {reportMonthLabel(row.reportMonth)}</span>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ListPager hrefFor={pageHref} label="Adventurer reports shown" noun="reports" nounOne="report" slice={slice} />
        </div>
      )}
    </section>
  );
}

/** Why the list is empty, and where to go next. */
export function ReviewQueueEmpty({ switchOn }: { switchOn: boolean }) {
  return switchOn ? (
    <EmptyState icon={<ClipboardCheck aria-hidden="true" size={20} />} title="Nothing is waiting for item review">
      Every submitted Monthly Record of your clubs has a decision on each item, or none has been submitted yet. Open Monthly Records to see which clubs have filed.{" "}
      <Link className="text-button" href="/account/area-clubs/reports">Open Monthly Records</Link>
    </EmptyState>
  ) : (
    <EmptyState icon={<ClipboardCheck aria-hidden="true" size={20} />} title="Item review is off">
      The conference has not turned on item-by-item review for this club year, so no records are listed here. Ask the Clubs Administrator if you expected it to be on.{" "}
      <Link className="text-button" href="/account/area-clubs/reports">Open Monthly Records</Link>
    </EmptyState>
  );
}
