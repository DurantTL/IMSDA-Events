import type { Metadata } from "next";
import Link from "next/link";
import { Download, Plus } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { ColumnHeader } from "@/components/column-header";
import { ConstituencyDelegateForm, type RegularChoice } from "@/components/constituency-delegate-form";
import { ConstituencySavedNotice } from "@/components/constituency-saved-notice";
import { ConstituencyImport } from "@/components/constituency-import";
import styles from "@/components/constituency-session.module.css";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { ExportLink } from "@/components/export-link";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote } from "@/components/list-sort";
import { PageHeader } from "@/components/page-header";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import { staffPageTitles } from "@/components/staff-navigation";
import { cardCell } from "@/components/table-card-labels";
import { serverSort, sortOrderText } from "@/lib/list-sort";
import { formatPersonName } from "@/lib/person-name";
import { paginate, parsePageParam } from "@/lib/pagination";
import { firstParam } from "@/lib/search-params";
import {
  CONSTITUENCY_MODULE_KEY,
  DEFAULT_DELEGATE_SORT,
  DELEGATE_SORTS,
  DELEGATE_TYPES,
  delegateCounts,
  delegateQueryString,
  delegateTypeLabels,
  filterChoices,
  filterDelegates,
  hasDelegateFilters,
  parseDelegateFilters,
  parseDelegateSort,
  sortDelegates,
} from "@/modules/constituency-session/domain";
import { findDelegate, listDelegates } from "@/modules/constituency-session/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.constituencySession, robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const BASE = "/more/constituency-session";

const sortNote = { name: "last name", church: "church", area: "area", type: "type" } as const;

/**
 * The constituency session delegate list (#2047, slice 1): import the secretary's spreadsheet with a preview, search and filter
 * by church, area and type, and add, edit or remove one delegate. Staff only and only for a system administrator; the module
 * must be on for the event. Every route behind it checks both again. Names and emails are personal data: this page has no
 * public twin, is never indexed, and its audit entries carry ids and counts only.
 */
export default async function ConstituencySessionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { event, user } = await resolveEventContext(firstParam(params.event));
  if (user.globalRole !== "SYSTEM_ADMIN") {
    return (
      <>
        <PageHeader title={staffPageTitles.constituencySession} />
        <AccessRestricted title="The constituency session list is restricted" detail="Delegate names and email addresses are limited to conference system administrators." whoToAsk="a system administrator" />
      </>
    );
  }
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  if (!(await isModuleEnabled(event.id, CONSTITUENCY_MODULE_KEY))) {
    return (
      <>
        <PageHeader description="The delegate list for the conference constituency session." title={staffPageTitles.constituencySession} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The constituency session is off for this event, so there is no delegate list here.</p>
            <Link className="secondary-button" href={`/more/features?${eventQuery}`}>Turn it on in Event features</Link>
          </div>
        </section>
      </>
    );
  }

  const filters = parseDelegateFilters(params);
  const sort = parseDelegateSort(params);
  const search = Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
  const sorting = serverSort(BASE, search, DELEGATE_SORTS, DEFAULT_DELEGATE_SORT);
  const all = await listDelegates(event.id);
  const counts = delegateCounts(all);
  const choices = filterChoices(all);
  const filtered = sortDelegates(filterDelegates(all, filters), sort);
  const slice = paginate(filtered, parsePageParam(firstParam(params.page)), PAGE_SIZE);
  const withEvent = { event: event.id };
  const listHref = `${BASE}${delegateQueryString(filters, sort, withEvent)}`;
  const pageHref = (page: number) => `${BASE}${delegateQueryString(filters, sort, page > 1 ? { ...withEvent, page: String(page) } : withEvent)}`;
  const clearHref = `${BASE}?${eventQuery}`;
  const exportHref = `/api/events/${encodeURIComponent(event.id)}/constituency/delegates/export${delegateQueryString(filters, sort)}`;
  const filtersSet = hasDelegateFilters(filters);

  const editingId = firstParam(params.edit);
  const editing = editingId ? await findDelegate(event.id, editingId) : null;
  const adding = firstParam(params.add) === "1" && !editing;
  const clearedCount = Math.max(0, Math.min(999, Number.parseInt(firstParam(params.cleared) ?? "", 10) || 0));
  const savedWords: Record<string, string> = {
    added: "Added the delegate to the list.",
    updated: `Changed the delegate.${clearedCount > 0 ? ` ${clearedCount} ${clearedCount === 1 ? "alternate" : "alternates"} that stood in for this delegate ${clearedCount === 1 ? "was" : "were"} set to no one, because this delegate is no longer a regular delegate of that church.` : ""}`,
    removed: "The delegate is off the list.",
  };
  const savedKind = firstParam(params.saved);
  const savedNote = savedKind && Object.hasOwn(savedWords, savedKind) ? (savedKind === "removed" ? `Removed. ${savedWords.removed}` : `Saved. ${savedWords[savedKind]}`) : "";
  const regulars: RegularChoice[] = all.filter((row) => row.delegateType === "REGULAR").map((row) => ({ id: row.id, name: formatPersonName(row), church: row.churchName }));

  return (
    <section className="page-stack">
      <PageHeader
        description="Import the delegate list from the secretary's office, then search, filter and correct it. Check in delegates, watch the quorum and print badges on the pages below."
        secondary={all.length > 0 ? <ExportLink className="secondary-button" href={exportHref}><Download aria-hidden="true" size={16} /> Download CSV</ExportLink> : undefined}
        title={staffPageTitles.constituencySession}
      />

      <nav aria-label="Constituency session pages" className={styles.row}>
        <Link className="secondary-button" href={`/more/constituency-session/check-in?${eventQuery}`}>Check-in station</Link>
        <Link className="secondary-button" href={`/more/constituency-session/quorum?${eventQuery}`}>Quorum dashboard</Link>
        <Link className="secondary-button" href={`/more/constituency-session/churches?${eventQuery}`}>Church setup</Link>
        <Link className="secondary-button" href={`/more/constituency-session/submissions?${eventQuery}`}>Church submissions</Link>
        <Link className="secondary-button" href={`/more/constituency-session/badges?${eventQuery}`}>Delegate badges</Link>
      </nav>

      {savedNote && <ConstituencySavedNotice key={`${savedKind}-${clearedCount}`} message={savedNote} />}

      <section aria-label="Delegate counts" className="panel">
        <ul className="choice-filter-counts">
          <li><span className="count-badge"><span>Regular delegates</span><strong>{counts.REGULAR}</strong></span></li>
          <li><span className="count-badge"><span>Delegates at large</span><strong>{counts.AT_LARGE}</strong></span></li>
          <li><span className="count-badge"><span>Alternates</span><strong>{counts.ALTERNATE}</strong></span></li>
          <li><span className="count-badge"><span>Observers</span><strong>{counts.OBSERVER}</strong></span></li>
          <li><span className="count-badge"><span>Everyone on the list</span><strong>{counts.total}</strong></span></li>
        </ul>
        <p className={styles.note}>Regular and at-large delegates are counted apart: only regular delegates count toward a quorum.</p>
      </section>

      {(editing || adding) && (
        <ConstituencyDelegateForm
          key={editing?.id ?? "new"}
          areas={choices.areas}
          churches={choices.churches}
          eventId={event.id}
          initial={editing
            ? { id: editing.id, firstName: editing.firstName, lastName: editing.lastName, churchName: editing.churchName, area: editing.area, delegateType: editing.delegateType, email: editing.email ?? "", alternateForId: editing.alternateForId ?? "" }
            : { id: null, firstName: "", lastName: "", churchName: "", area: "", delegateType: "REGULAR", email: "", alternateForId: "" }}
          listHref={listHref}
          regulars={regulars}
        />
      )}
      {editingId && !editing && <p className="inline-notice error" role="alert">That delegate is not on this list any more.</p>}

      <SearchAsYouTypeForm action={BASE} aria-label="Filter delegates" className={`panel ${styles.filters}`}>
        <input name="event" type="hidden" value={event.id} />
        <label className={styles.searchField}>Search by name
          <input autoComplete="off" defaultValue={filters.q} name="q" placeholder="First or last name" type="search" />
        </label>
        <label>Church
          <select defaultValue={filters.church} name="church">
            <option value="">All churches</option>
            {choices.churches.map((church) => <option key={church} value={church}>{church}</option>)}
          </select>
        </label>
        <label>Area
          <select defaultValue={filters.area} name="area">
            <option value="">All areas</option>
            {choices.areas.map((area) => <option key={area} value={area}>{area}</option>)}
          </select>
        </label>
        <label>Type
          <select defaultValue={filters.type} name="type">
            <option value="">All types</option>
            {DELEGATE_TYPES.map((type) => <option key={type} value={type}>{delegateTypeLabels[type]}</option>)}
          </select>
        </label>
        {/* On a phone the table is cards with no header row to click, so the order is also chosen here. */}
        <label>Sort by
          <select data-default-value={DEFAULT_DELEGATE_SORT.key ?? "name"} defaultValue={sort.key ?? "name"} name="sort">
            {DELEGATE_SORTS.map((key) => <option key={key} value={key}>{sortNote[key][0].toUpperCase() + sortNote[key].slice(1)}</option>)}
          </select>
        </label>
        <label>Direction
          <select data-default-value="asc" defaultValue={sort.dir} name="dir">
            <option value="asc">Ascending</option>
            <option value="desc">Descending</option>
          </select>
        </label>
        <div className="filter-bar-actions">
          <button className="secondary-button" type="submit">Apply</button>
          {filtersSet && <Link className="text-button" href={clearHref}>Clear filters</Link>}
        </div>
      </SearchAsYouTypeForm>
      <SearchResultStatus message={`${filtered.length} ${filtered.length === 1 ? "delegate" : "delegates"} shown`} />

      <div className={styles.row}>
        <Link className="primary-button" href={`${BASE}${delegateQueryString(filters, sort, { ...withEvent, add: "1" })}`}><Plus aria-hidden="true" size={16} /> Add a delegate</Link>
      </div>

      <div className={`table-scroll ${styles.sortScope}`}>
        {sort.key && <SortOrderNote>{sortOrderText(sortNote[sort.key], sort.dir)}</SortOrderNote>}
        <table className="report-table table-cards" role="table">
          <caption className="sr-only">Constituency session delegates</caption>
          <thead role="rowgroup">
            <tr role="row">
              <ColumnHeader column="name" label="Name" sorting={sorting} />
              <ColumnHeader column="church" label="Church" sorting={sorting} />
              <ColumnHeader column="area" label="Area" sorting={sorting} />
              <ColumnHeader column="type" label="Type" sorting={sorting} />
              <th role="columnheader" scope="col">Email</th>
              <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {slice.total === 0 && (
              <tr role="row"><td colSpan={6} role="cell">
                {filtersSet
                  ? <NoMatchesState clear={{ href: clearHref }} className="empty-state" noun="delegates" query={filters.q} />
                  : <EmptyState className="empty-state" title="No delegates yet">Import the delegate list below, or add a delegate by hand.</EmptyState>}
              </td></tr>
            )}
            {slice.items.map((row) => (
              <tr key={row.id} role="row">
                <th role="rowheader" scope="row">
                  <span translate="no">{formatPersonName(row, "sorted")}</span>
                  {row.alternateForName && <span className={styles.help}> Stands in for <span translate="no">{row.alternateForName}</span></span>}
                </th>
                <td {...cardCell("Church")} translate="no">{row.churchName}</td>
                <td {...cardCell("Area")} translate="no">{row.area || "Not set"}</td>
                <td {...cardCell("Type")}>{delegateTypeLabels[row.delegateType]}</td>
                <td {...cardCell("Email")} translate="no">{row.email ?? "Not set"}</td>
                <td {...cardCell("Actions")} className={styles.rowActions}>
                  <Link className="secondary-button" href={`${BASE}${delegateQueryString(filters, sort, { ...withEvent, edit: row.id })}`}>Edit<span className="sr-only"> {formatPersonName(row)}</span></Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListPager hrefFor={pageHref} label="Delegate list pages" noun="delegates" nounOne="delegate" slice={slice} />

      <ConstituencyImport eventId={event.id} />
    </section>
  );
}
