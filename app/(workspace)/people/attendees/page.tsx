import { ExportLink } from "@/components/export-link";
import { PageHeader } from "@/components/page-header";
import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { SearchAsYouTypeForm } from "@/components/search-as-you-type";
import { AccessRestricted } from "@/components/access-restricted";
import { staffPageTitles } from "@/components/staff-navigation";
import { resolveEventContext } from "@/modules/events/selection";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote, SortableHeader } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { sortOrderText } from "@/lib/list-sort";
import { paginate, parsePageParam } from "@/lib/pagination";
import { isBilledLaterEvent, isClubAudienceEvent } from "@/modules/events/repository";
import { listRegistrations } from "@/modules/registrations/repository";
import {
  defaultListingStatuses,
  DEFAULT_LISTING_VIEW,
  LISTING_COLUMNS,
  LISTING_STATUSES,
  LISTING_VIEWS,
  MEAL_CATEGORIES,
  attendeeListingParams,
  canViewDietaryDetails,
  buildAttendeeListingRows,
  attendeeFiltersSet,
  filterAttendeeListing,
  mealTotals,
  parseAttendeeListingQuery,
  visibleListingColumns,
  type AttendeeListingQuery,
} from "@/modules/registrations/attendee-listing";
import { firstParam } from "@/lib/search-params";
import styles from "./attendee-list.module.css";
import { registrationStatusWordOrRaw } from "@/modules/registrations/status-words";

export const metadata: Metadata = { title: staffPageTitles.attendeeList };

const ATTENDEE_PAGE_SIZE = 50;

export default async function AttendeeListingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const requestedEvent = firstParam(params.event);
  const { event, permissions } = await resolveEventContext(requestedEvent);
  // Same gate as the registrations list.
  if (!permissions.includes("VIEW_SENSITIVE_DATA")) {
    return (
      <>
        <PageHeader title={staffPageTitles.attendeeList} />
        <AccessRestricted title="The Attendees page is restricted" detail="Your event role does not include access to attendee names, meal and dietary answers, or contact details." whoToAsk="your event administrator" />
      </>
    );
  }
  const clubEvent = await isClubAudienceEvent(event.id);
  // Billed-later registrations stay Submitted (billed to the church or school), so those events start with Submitted too (#2017, #2031).
  const defaultStatuses = defaultListingStatuses(await isBilledLaterEvent(event.id));
  const query = parseAttendeeListingQuery(params, defaultStatuses);
  const registrations = await listRegistrations(event.id, { statuses: query.statuses });
  // Free-text dietary answers are health-type: the same function gates the CSV.
  const showDietaryDetails = canViewDietaryDetails({ permissions, clubEvent });
  const allRows = buildAttendeeListingRows(registrations, { showDietaryDetails });
  const rows = filterAttendeeListing(allRows, query);
  const totals = mealTotals(rows);
  // Paged after the filter and the sort, so a page is a slice of the whole sorted list, never the other way round (#1458).
  const slice = paginate(rows, parsePageParam(firstParam(params.page)), ATTENDEE_PAGE_SIZE);
  // Every column is viewable by VIEW_SENSITIVE_DATA holders (dietary content is gated above, in the rows).
  // The Club / team column only on an event with club registrations (#2038); the CSV always has it, so its header is stable.
  const hasClubTeams = allRows.some((row) => row.clubTeam);
  const columns = visibleListingColumns(query.view).filter((column) => hasClubTeams || column.key !== "clubTeam");
  const activeView = LISTING_VIEWS.find((view) => view.id === query.view) ?? LISTING_VIEWS[0]!;
  const canExport = permissions.includes("VIEW_REPORTS");

  // Anything narrowing the list beyond its defaults (view and sort only change columns and order).
  const filtersSet = attendeeFiltersSet(query, defaultStatuses);
  const clearHref = `/people/attendees?event=${encodeURIComponent(event.id)}`;

  const href = (next: Partial<AttendeeListingQuery>) => {
    const urlParams = attendeeListingParams({ ...query, ...next }, defaultStatuses);
    urlParams.set("event", event.id);
    return `/people/attendees?${urlParams.toString()}`;
  };
  const pageHref = (page: number) => `${href({})}${page > 1 ? `&page=${page}` : ""}`;
  // The CSV always has every permitted column, so the view is not passed on.
  const exportParams = attendeeListingParams({ ...query, view: DEFAULT_LISTING_VIEW }, defaultStatuses).toString();
  const exportHref = `/api/events/${encodeURIComponent(event.id)}/exports/attendees${exportParams ? `?${exportParams}` : ""}`;

  return (
    <section className="page-stack">
      <PageHeader title={staffPageTitles.attendeeList}
        description={<>One row per person on a registration{query.view === DEFAULT_LISTING_VIEW ? ", with meal, dietary, childcare and volunteer answers" : ""}.{query.view !== DEFAULT_LISTING_VIEW ? <> This is the {activeView.label} view.</> : null} For whole sign-ups, see <Link className={styles.registrationsLink} href={`/people?event=${encodeURIComponent(event.id)}`}>Registrations</Link>.</>}
        secondary={canExport ? <ExportLink className="secondary-button" href={exportHref}><Download aria-hidden="true" size={16} /> Download CSV (all columns)</ExportLink> : undefined} />

      {!showDietaryDetails && <p className="choice-filter-note" role="note">Dietary details are limited to staff with health access. This list shows only whether an attendee has dietary needs.</p>}

      <section className="panel" aria-label="Meal totals">
        <ul className="choice-filter-counts">
          {totals.filter((total) => (total.value !== "other" && total.value !== "none") || total.count > 0).map((total) => (
            <li key={total.value}><span className="count-badge"><span>{total.label}</span><strong>{total.count}</strong></span></li>
          ))}
        </ul>
      </section>

      {/* Never keyed (#1431): a header sort link or Reset keeps this form mounted, and SearchAsYouTypeForm
          refreshes its text, selects (`data-default-value` when left out of the URL) and checkboxes from the URL, so
          typing and select changes keep their focus. */}
      <SearchAsYouTypeForm action="/people/attendees" className={`panel choice-filter-form filter-bar ${styles.form}`} aria-label="Filter attendees">
        <input type="hidden" name="event" value={event.id} />
        {/* Sort and Direction: on a phone the card list has no header row to click (docs/RESPONSIVE.md),
            so these are shown at 600px and under. They always submit, which also keeps the current sort
            when a filter is applied on a wider screen. */}
        <div className="attendee-sort-phone">
          <label>Sort by
            <select name="sort" defaultValue={query.sort ?? ""}>
              <option value="">Default order</option>
              {columns.map((column) => <option key={column.key} value={column.key}>{column.label}</option>)}
            </select>
          </label>
          <label>Direction
            <select name="dir" data-default-value="asc" defaultValue={query.direction === "desc" ? "desc" : "asc"}>
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
        </div>
        <label className={styles.viewField}>View
          <select name="view" data-default-value={DEFAULT_LISTING_VIEW} defaultValue={query.view}>
            {LISTING_VIEWS.map((view) => <option key={view.id} value={view.id}>{view.label}</option>)}
          </select>
        </label>
        <label className={styles.searchField}>Search<input type="search" name="q" defaultValue={query.search} placeholder="Name, team or confirmation code" /></label>
        <label className={styles.mealField}>Meal preference
          <select name="meal" defaultValue={query.meal ?? ""}>
            <option value="">All meals</option>
            {MEAL_CATEGORIES.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}
          </select>
        </label>
        <label className="checkbox-label"><input type="checkbox" name="dietary" value="1" defaultChecked={query.dietaryOnly} /> Has dietary needs</label>
        <fieldset className="filter-group">
          <legend>Registration status</legend>
          {LISTING_STATUSES.map((status) => (
            <label className="checkbox-label" key={status}><input type="checkbox" name="statuses" value={status} data-default-checked={defaultStatuses.includes(status) ? "" : undefined} defaultChecked={query.statuses.includes(status)} /> {registrationStatusWordOrRaw(status)}</label>
          ))}
        </fieldset>
        <div className="filter-bar-actions">
          <button className="secondary-button" type="submit">Apply</button>
          {filtersSet && <Link className="text-button" href={clearHref}>Clear filters</Link>}
        </div>
      </SearchAsYouTypeForm>

      <div className="table-scroll">
        {query.sort && <SortOrderNote>{sortOrderText(LISTING_COLUMNS.find((column) => column.key === query.sort)?.label.toLowerCase() ?? "default order", query.direction)}</SortOrderNote>}
        <table role="table" className={`report-table table-cards table-cards-max attendee-listing-table ${styles.list}`}>
          <caption className="sr-only">Attendees</caption>
          <thead role="rowgroup">
            <tr role="row">
              {columns.map((column) => {
                const active = query.sort === column.key;
                const nextDirection = active && query.direction === "asc" ? "desc" : "asc";
                // No page in the link: a new order starts at page 1.
                return <SortableHeader key={column.key} active={active} dataCol={column.key} direction={query.direction} href={href({ sort: column.key, direction: nextDirection })} label={column.label} />;
              })}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.length === 0 && <tr role="row"><td role="cell" colSpan={columns.length}>
              {filtersSet
                ? <NoMatchesState clear={{ href: clearHref }} className="empty-state" noun="attendees" query={query.search} />
                : <EmptyState className="empty-state" title="No attendees yet">Attendees appear here once people register for this event.</EmptyState>}
            </td></tr>}
            {slice.items.map((row) => (
              <tr role="row" key={row.attendeeId}>
                {columns.map((column) => {
                  const value = column.key === "confirmationCode"
                    ? <Link href={`/people?event=${encodeURIComponent(event.id)}&registration=${encodeURIComponent(row.registrationId)}`}>{row.confirmationCode}</Link>
                    : column.key === "status" ? row.statusLabel : row[column.key];
                  // The attendee's name is the card's title on a phone (table-cards).
                  return column.key === "name"
                    ? <th key={column.key} data-col={column.key} role="rowheader" scope="row">{value}</th>
                    : <td key={column.key} data-col={column.key} {...cardCell(column.label)}>{value}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListPager hrefFor={pageHref} label="Attendees list pages" noun="attendees" nounOne="attendee" slice={slice} />
    </section>
  );
}
