import Link from "next/link";
import { ColumnHeader } from "@/components/column-header";
import { cardCell } from "@/components/table-card-labels";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote } from "@/components/list-sort";
import { formatApplicationDate } from "@/components/new-club-application-details";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import styles from "@/components/staff-visiting-clubs.module.css";
import { serverSort, sortOrderText, type SortKind } from "@/lib/list-sort";
import { sliceFromCount } from "@/lib/pagination";
import { VISITING_CLUB_STATUSES, VISITING_PATH, visitingClubTypeLabels, visitingRequestHref } from "@/modules/visiting-clubs/domain";
import {
  VISITING_DEFAULT_SORT,
  VISITING_REQUEST_PAGE_SIZE,
  VISITING_SORT_COLUMNS,
  visitingListHref,
  type VisitingRequestQuery,
  type VisitingSortColumn,
} from "@/modules/visiting-clubs/list-query";
import type { VisitingRequestPage } from "@/modules/visiting-clubs/repository";

export const visitingStatusLabels = { PENDING: "Pending approval", APPROVED: "Confirmed", DECLINED: "Cancelled" } as const;
export const visitingStatusTone = { PENDING: "gold", APPROVED: "green", DECLINED: "coral" } as const;

const SORT_LABELS: Record<VisitingSortColumn, { label: string; kind: SortKind }> = {
  club: { label: "Club", kind: "text" },
  director: { label: "Director", kind: "text" },
  event: { label: "Event", kind: "text" },
  submitted: { label: "Submitted", kind: "date" },
  status: { label: "Status", kind: "state" },
};

/** The visiting club requests (#835, #2292): searched, filtered, ordered and paged in the database from the address. */
export function StaffVisitingRequests({ requests, query }: { requests: VisitingRequestPage; query: VisitingRequestQuery }) {
  const { rows, total, counts, page } = requests;
  const totalAll = counts.PENDING + counts.APPROVED + counts.DECLINED;
  const filtersSet = query.state !== "ALL" || query.search !== "";
  const address = Object.fromEntries(new URLSearchParams(visitingListHref({ ...query, page: 1 }).split("?")[1]));
  const sorting = serverSort<VisitingSortColumn>("/admin/clubs/applications", address, VISITING_SORT_COLUMNS, VISITING_DEFAULT_SORT);
  const sort = query.sort.key ?? "status";
  return (
    <section aria-labelledby="visiting-requests-title" className={styles.stack}>
      <h2 className={styles.heading} id="visiting-requests-title">Visiting club requests</h2>
      {totalAll === 0 ? (
        <EmptyState action={{ label: "Set up a sign-up link", href: "#visiting-shared-title" }} actionClass="secondary-button" canCreate className="report-empty" title="No visiting club has asked to register yet">
          Share an event&apos;s sign-up link, or email a director a private link.
        </EmptyState>
      ) : (
        <>
          <SearchAsYouTypeForm action="/admin/clubs/applications" aria-label="Filter visiting club requests" className={styles.form}>
            <input name="status" type="hidden" value="visiting" />
            <input name="sort" type="hidden" value={sort} />
            <input name="dir" type="hidden" value={query.sort.dir} />
            <label>
              Search
              <input defaultValue={query.search} name="q" placeholder="Club, director, church or event" type="search" />
            </label>
            <label>
              Status
              <select data-default-value="ALL" defaultValue={query.state} name="state">
                <option value="ALL">All statuses ({totalAll})</option>
                {VISITING_CLUB_STATUSES.map((status) => <option key={status} value={status}>{visitingStatusLabels[status]} ({counts[status]})</option>)}
              </select>
            </label>
            {filtersSet && <Link className={styles.emptyLink} href={VISITING_PATH}>Clear filters</Link>}
          </SearchAsYouTypeForm>
          <SearchResultStatus message={query.search === "" ? "" : `${total} ${total === 1 ? "request matches" : "requests match"}.`} />
          {rows.length === 0 ? (
            <NoMatchesState className="report-empty" clear={{ href: VISITING_PATH }} known={`This list has ${totalAll} ${totalAll === 1 ? "request" : "requests"}.`} noun="requests" query={query.search} />
          ) : (
            <div className="report-table-wrap card-box">
              <SortOrderNote>{sortOrderText(SORT_LABELS[sort].label.toLowerCase(), query.sort.dir, SORT_LABELS[sort].kind)}</SortOrderNote>
              <table className={`report-table table-cards ${styles.table}`} role="table">
                <caption className="sr-only">Visiting club requests</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    <ColumnHeader column="club" label="Club" sorting={sorting} />
                    <ColumnHeader column="director" label="Director" sorting={sorting} />
                    <ColumnHeader column="event" label="Event" sorting={sorting} />
                    <ColumnHeader column="submitted" label="Submitted" sorting={sorting} />
                    <ColumnHeader column="status" label="Status" sorting={sorting} />
                    <th role="columnheader" scope="col"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {rows.map((request) => (
                    <tr data-request={request.id} key={request.id} role="row">
                      <th role="rowheader" scope="row">
                        <strong translate="no">{request.clubName}</strong><br />
                        <span className="field-help">{visitingClubTypeLabels[request.clubType]}</span>
                      </th>
                      <td {...cardCell("Director")} translate="no">{request.director.name}</td>
                      <td {...cardCell("Event")} translate="no">{request.event.name}</td>
                      <td {...cardCell("Submitted")}>{formatApplicationDate(request.submittedAt)}</td>
                      <td {...cardCell("Status")}><span className={`status-chip ${visitingStatusTone[request.status]}`}>{visitingStatusLabels[request.status]}</span></td>
                      <td {...cardCell(null)}>
                        <Link className={`secondary-button ${styles.open}`} href={visitingRequestHref(request.id)}>
                          Open request<span className="sr-only">{` for ${request.clubName}`}</span>
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <ListPager
            hrefFor={(target) => visitingListHref({ ...query, page: target })}
            label="Visiting club request pages"
            noun="requests"
            nounOne="request"
            slice={sliceFromCount(rows, page, total, VISITING_REQUEST_PAGE_SIZE)}
          />
        </>
      )}
    </section>
  );
}
