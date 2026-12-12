import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ListPager } from "@/components/list-pager";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PageHeader } from "@/components/page-header";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import { staffPageResultEntry, staffRecordSearch, type RecordGroupView } from "@/components/destination-search-model";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { checkStaffSearchRateLimit } from "@/modules/rate-limit/service";
import { STAFF_SEARCH_REQUESTS_PER_MINUTE, emptyStaffSearchResult, pageStaffSearchGroup, staffSearchChipLabel, staffSearchPageHref } from "@/modules/staff-search/domain";
import {
  STAFF_SEARCH_PAGE_LIMIT_NOTE,
  matchStaffSearchPages,
  resolveStaffSearchPage,
  staffSearchChipHref,
  staffSearchPagerLinks,
  staffSearchShortWordNotes,
  type StaffSearchPageParams,
} from "@/modules/staff-search/page-model";
import { loadStaffSearchDestinations } from "@/modules/staff-search/pages";
import { searchStaffRecords, visibleStaffSearchGroups } from "@/modules/staff-search/service";
import styles from "./search.module.css";

export const metadata: Metadata = { title: "Search" };
// Answers are never cached: what a viewer may see is decided on every request.
export const dynamic = "force-dynamic";

/**
 * Search (#2109): every group the header search has, with the filter chips and paging the dropdown's five rows cannot give.
 * Signed-in staff only, like `/api/staff/search`. The server calls the same service with the same viewer, so a group the viewer
 * may not search is never read here either (`visibleStaffSearchGroups`). The rows are the dropdown's own (`staffRecordSearch`),
 * so each group shows the same fields, and a club member or attendee still opens through its audited open route. Pages and
 * tasks come first, from the header's own destination list and matcher (`modules/staff-search/pages.ts`).
 */
export default async function StaffSearchPage({ searchParams }: { searchParams: Promise<StaffSearchPageParams> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());

  const params = await searchParams;
  const visible = await visibleStaffSearchGroups(user);
  const state = resolveStaffSearchPage(params, visible);
  const outcome = state.query ? await checkStaffSearchRateLimit(user.id, STAFF_SEARCH_REQUESTS_PER_MINUTE) : null;
  const limited = outcome ? !outcome.allowed : false;
  const reading = Boolean(state.query) && !limited;
  const result = reading && state.groups.length > 0
    ? await searchStaffRecords(user, state.query, new Date(), { includePast: state.includePast, includeCancelled: state.includeCancelled, groups: state.groups, paging: state.paging })
    : emptyStaffSearchResult(state.query);
  const recordViews: RecordGroupView[] = staffRecordSearch.groups(result).filter((view) => state.groups.some((key) => key === view.key));
  const pageEntries = reading && state.pages ? matchStaffSearchPages(await loadStaffSearchDestinations(user, state.event || null), state.query).map(staffPageResultEntry) : [];
  const pagesGroup = pageStaffSearchGroup(pageEntries, null, state.paging);
  const views: RecordGroupView[] = [
    ...(state.pages ? [{ key: "pages", heading: "Pages", singular: "page", plural: "pages", entries: pagesGroup.items, more: pagesGroup.more, seeAllHref: null }] : []),
    ...recordViews,
  ];
  const shown = views.filter((view) => view.entries.length > 0);
  const notes = staffSearchShortWordNotes(state.query, state.groups);
  const chosen = state.type ? views[0] : null;
  const pager = staffSearchPagerLinks(state, Boolean(chosen?.more));
  const pastTheEnd = Boolean(state.type) && state.page > 1 && reading && Boolean(chosen) && chosen!.entries.length === 0;
  const statusMessage = !state.query ? "" : shown.length > 0 ? `${shown.map((view) => `${view.entries.length} ${view.entries.length === 1 ? view.singular : view.plural}`).join(", ")}.` : notes.length > 0 ? "" : pastTheEnd ? "No more results." : "Nothing matches.";
  const resultTotal = shown.reduce((sum, view) => sum + view.entries.length, 0);
  const resultsMayContinue = views.some((view) => view.more);
  const countLine = state.query && !state.type && !limited && !pastTheEnd && resultTotal > 0 ? `${resultTotal}${resultsMayContinue ? "+" : ""} ${resultTotal === 1 && !resultsMayContinue ? "result" : "results"} for \u201c${state.query}\u201d` : "";
  const hrefFor = (page: number) => staffSearchPageHref({ query: state.query, type: state.type, page, includePast: state.includePast, includeCancelled: state.includeCancelled, event: state.event });

  return (
    <section className="page-stack" data-page-template="list">
      <PageHeader title="Search" description="Pages, clubs, events, people and more, with the same access as the search box at the top of every page." />
      <SearchAsYouTypeForm action="/search" aria-label="Search records" className={styles.form} role="search">
        {state.type ? <input name="type" type="hidden" value={state.type} /> : null}
        {state.event ? <input name="event" type="hidden" value={state.event} /> : null}
        <div className={styles.field}>
          <label className={styles.label} htmlFor="staff-search-q">Search</label>
          <div className={styles.row}>
            <input autoComplete="off" className={styles.input} defaultValue={state.query} id="staff-search-q" maxLength={80} name="q" placeholder="A page, name, club, event, church or invoice number" type="search" />
            <button className="primary-button" type="submit">Search</button>
          </div>
        </div>
        {visible.includes("members") || visible.includes("attendees") ? (
          <div className={styles.choices}>
            {visible.includes("members") ? <label className="checkbox-label"><input defaultChecked={state.includePast} name="past" type="checkbox" value="1" /> Include past members</label> : null}
            {visible.includes("attendees") ? <label className="checkbox-label"><input defaultChecked={state.includeCancelled} name="cancelled" type="checkbox" value="1" /> Include cancelled</label> : null}
          </div>
        ) : null}
      </SearchAsYouTypeForm>
      <SearchResultStatus message={statusMessage} />

      <nav aria-label="Filter results" className={styles.chips}>
        <Link aria-current={state.type === null ? "page" : undefined} className={styles.chip} href={staffSearchChipHref(state, null)} prefetch={false}>All</Link>
        {(["pages", ...visible] as const).map((key) => (
          <Link aria-current={state.type === key ? "page" : undefined} className={styles.chip} href={staffSearchChipHref(state, key)} key={key} prefetch={false}>{staffSearchChipLabel(key)}</Link>
        ))}
      </nav>

      {countLine ? <p className={styles.count}>{countLine}</p> : null}
      {limited ? <p className={styles.notice} role="status">Too many searches. Wait a moment and try again.</p> : null}
      {!state.query ? <p className={styles.empty}>Type a page, name, club, event, church or invoice number to search.</p> : null}
      {notes.map((note) => <p className={styles.notice} key={note}>{note}</p>)}
      {pastTheEnd ? <><p className={styles.empty}>No more results.</p><Link className={`${styles.more} ${styles.backLink}`} href={hrefFor(1)} prefetch={false}>Back to page 1</Link></> : null}
      {state.query && !limited && !pastTheEnd && shown.length === 0 && (notes.length === 0 || state.pages) ? <p className={styles.empty}>Nothing matches. Try a different word{state.type ? ", or choose All" : ""}.</p> : null}

      {shown.map((view) => (
        <section aria-labelledby={`search-group-${view.key}`} className={styles.group} key={view.key}>
          <h2 className={styles.groupTitle} id={`search-group-${view.key}`}>{view.heading}</h2>
          <ul className={styles.list}>
            {view.entries.map((entry) => (
              <li key={entry.key}>
                <Link className={styles.card} href={entry.href} prefetch={false}>
                  <span className={styles.badge}><span className="sr-only">{entry.badgeSpoken}: </span><span aria-hidden="true">{entry.badge}</span></span>
                  <span className={styles.cardTitle} translate={entry.labelIsCode ? "no" : undefined}>{entry.label}</span>
                  <span className={styles.cardText}>{entry.description}</span>
                </Link>
              </li>
            ))}
          </ul>
          {!state.type && view.more ? <Link className={styles.more} href={staffSearchChipHref(state, view.key as "pages")} prefetch={false}>Show all {view.heading.toLowerCase()}</Link> : null}
        </section>
      ))}

      {state.type && chosen && chosen.entries.length > 0 ? (
        <>
          <ListPager
            announce={false}
            hrefFor={hrefFor}
            label="Pages of results"
            slice={{ from: pager.from, to: pager.from + chosen.entries.length - 1, total: pager.from + chosen.entries.length - 1, page: state.page, pageCount: pager.next ? state.page + 1 : state.page }}
            unknownTotal
          />
          {pager.atLimit ? <p className={styles.notice}>{STAFF_SEARCH_PAGE_LIMIT_NOTE}</p> : null}
        </>
      ) : null}
    </section>
  );
}
