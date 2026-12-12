import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { ConstituencyBadgeScanner } from "@/components/constituency-badge-scanner";
import { ConstituencyCheckInForm } from "@/components/constituency-check-in-form";
import { ConstituencySavedNotice } from "@/components/constituency-saved-notice";
import { ConstituencyUndoCheckIn } from "@/components/constituency-undo-check-in";
import styles from "@/components/constituency-session.module.css";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { ExportLink } from "@/components/export-link";
import { ListPager } from "@/components/list-pager";
import { PageHeader } from "@/components/page-header";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import { staffPageTitles } from "@/components/staff-navigation";
import { cardCell } from "@/components/table-card-labels";
import { dateTimeInZone } from "@/lib/format-date-time";
import { paginate, parsePageParam } from "@/lib/pagination";
import { formatPersonName } from "@/lib/person-name";
import { firstParam } from "@/lib/search-params";
import { CONSTITUENCY_MODULE_KEY, DELEGATE_TYPES, delegateTypeLabels, filterChoices } from "@/modules/constituency-session/domain";
import { filterSeats, freeSeatsFor, hasSeatFilters, modeLabel, parseSeatFilters, seatStatus, validSeatPairs, SEAT_STATUS_FILTERS } from "@/modules/constituency-session/checkin-domain";
import { getSessionSettings, listSeats } from "@/modules/constituency-session/checkin-repository";
import { findDelegate } from "@/modules/constituency-session/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.constituencyCheckIn, robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const BASE = "/more/constituency-session/check-in";
const LIST = "/more/constituency-session";

const savedWords: Record<string, string> = {
  "checked-in": "Saved. The delegate is checked in.",
  already: "Saved. That delegate was already checked in, so nothing changed.",
  "already-clicker": "That delegate was already checked in, so nothing changed. The clicker number you entered was not saved. To change it, undo the check-in and check in again.",
  undone: "Saved. The check-in is undone.",
};

/**
 * The delegate check-in station (#2047, slice 2): search by name or church, confirm a check-in with its options, and undo it.
 * System administrator only and only where the module is on; every route behind it checks both again. Names are personal data:
 * the page is never indexed and its audit entries carry ids only.
 */
export default async function ConstituencyCheckInPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { event, user } = await resolveEventContext(firstParam(params.event));
  if (user.globalRole !== "SYSTEM_ADMIN") {
    return (
      <>
        <PageHeader title={staffPageTitles.constituencyCheckIn} />
        <AccessRestricted title="Delegate check-in is restricted" detail="Delegate names are limited to conference system administrators." whoToAsk="a system administrator" />
      </>
    );
  }
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  if (!(await isModuleEnabled(event.id, CONSTITUENCY_MODULE_KEY))) {
    return (
      <>
        <PageHeader description="Check delegates in to the conference constituency session." title={staffPageTitles.constituencyCheckIn} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The constituency session is off for this event, so there is no check-in here.</p>
            <Link className="secondary-button" href={`/more/features?${eventQuery}`}>Turn it on in Event features</Link>
          </div>
        </section>
      </>
    );
  }

  const filters = parseSeatFilters(params);
  const [rows, settings] = await Promise.all([listSeats(event.id), getSessionSettings(event.id)]);
  const pairs = validSeatPairs(rows);
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Only a pairing that still holds counts: the alternate is checked in and the seat is a free regular delegate of the same church.
  const seatOfAlternate = new Map([...pairs].map(([seatId, alternate]) => [alternate.id, byId.get(seatId)!]));
  const churches = filterChoices(rows).churches;
  const filtered = filterSeats(rows, filters);
  const slice = paginate(filtered, parsePageParam(firstParam(params.page)), PAGE_SIZE);
  const queryFor = (extra: Record<string, string>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
    query.set("event", event.id);
    for (const [key, value] of Object.entries(extra)) query.set(key, value);
    return `?${query.toString()}`;
  };
  const listHref = `${BASE}${queryFor({})}`;
  const pageHref = (page: number) => `${BASE}${queryFor(page > 1 ? { page: String(page) } : {})}`;
  const clearHref = `${BASE}?${eventQuery}`;
  const filtersSet = hasSeatFilters(filters);

  const checkInId = firstParam(params.checkin);
  const target = checkInId ? rows.find((row) => row.id === checkInId) ?? null : null;
  const targetRecord = target ? await findDelegate(event.id, target.id) : null;
  const targetStatus = target ? seatStatus(target, pairs) : null;
  const savedKind = firstParam(params.saved);
  const savedNote = savedKind && Object.hasOwn(savedWords, savedKind) ? savedWords[savedKind] : "";
  const checkedInCount = rows.filter((row) => row.checkedInAt).length;

  return (
    <section className="page-stack">
      <PageHeader
        description="Scan a delegate's badge or search for them by name, confirm their check-in, and undo it if it was a mistake. The quorum page shows the running totals."
        secondary={checkedInCount > 0 ? <ExportLink className="secondary-button" href={`/api/events/${encodeURIComponent(event.id)}/constituency/check-in/export`}><Download aria-hidden="true" size={16} /> Download checked-in CSV</ExportLink> : undefined}
        title={staffPageTitles.constituencyCheckIn}
      />

      {savedNote && <ConstituencySavedNotice key={savedKind} message={savedNote} />}

      <nav aria-label="Constituency session pages" className={styles.row}>
        <Link className="secondary-button" href={`${LIST}?${eventQuery}`}>Delegate list</Link>
        <Link className="secondary-button" href={`${LIST}/quorum?${eventQuery}`}>Quorum dashboard</Link>
        <Link className="secondary-button" href={`${LIST}/badges?${eventQuery}`}>Delegate badges</Link>
      </nav>

      <ConstituencyBadgeScanner checkInHref={`${BASE}?${eventQuery}`} eventId={event.id} />

      {checkInId && !target && <p className="inline-notice error" role="alert">That delegate is not on this list any more.</p>}
      {target && targetRecord && targetStatus === "PENDING" && (
        <ConstituencyCheckInForm
          key={target.id}
          church={target.churchName}
          defaultSeatId={targetRecord.alternateForId ?? ""}
          delegateId={target.id}
          eventId={event.id}
          listHref={listHref}
          name={formatPersonName(target)}
          seats={freeSeatsFor(rows, target).map((seat) => ({ id: seat.id, name: formatPersonName(seat) }))}
          type={target.delegateType}
          virtualAllowed={settings.virtualAllowed}
        />
      )}
      {target && targetStatus && targetStatus !== "PENDING" && (
        <p className="inline-notice" role="status"><span translate="no">{formatPersonName(target)}</span> is already {targetStatus === "REPRESENTED" ? "represented by an alternate" : "checked in"}. Undo that first to change it.</p>
      )}

      <SearchAsYouTypeForm action={BASE} aria-label="Find a delegate" className={`panel ${styles.filters}`}>
        <input name="event" type="hidden" value={event.id} />
        <label className={styles.searchField}>Search by name or church
          <input autoComplete="off" defaultValue={filters.q} name="q" placeholder="First name, last name or church" type="search" />
        </label>
        <label>Church
          <select defaultValue={filters.church} name="church">
            <option value="">All churches</option>
            {churches.map((church) => <option key={church} value={church}>{church}</option>)}
          </select>
        </label>
        <label>Type
          <select defaultValue={filters.type} name="type">
            <option value="">All types</option>
            {DELEGATE_TYPES.map((type) => <option key={type} value={type}>{delegateTypeLabels[type]}</option>)}
          </select>
        </label>
        <label>Status
          <select defaultValue={filters.status} name="status">
            <option value="">Everyone</option>
            {SEAT_STATUS_FILTERS.map((status) => <option key={status} value={status}>{status === "pending" ? "Not checked in" : "Checked in"}</option>)}
          </select>
        </label>
        <div className="filter-bar-actions">
          <button className="secondary-button" type="submit">Apply</button>
          {filtersSet && <Link className="text-button" href={clearHref}>Clear filters</Link>}
        </div>
      </SearchAsYouTypeForm>
      <SearchResultStatus message={`${filtered.length} ${filtered.length === 1 ? "delegate" : "delegates"} shown`} />

      <div className="table-scroll">
        <table className="report-table table-cards" role="table">
          <caption className="sr-only">Delegates and their check-in status</caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Name</th>
              <th role="columnheader" scope="col">Church</th>
              <th role="columnheader" scope="col">Type</th>
              <th role="columnheader" scope="col">Status</th>
              <th role="columnheader" scope="col">Clicker</th>
              <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {slice.total === 0 && (
              <tr role="row"><td colSpan={6} role="cell">
                {filtersSet
                  ? <NoMatchesState clear={{ href: clearHref }} className="empty-state" noun="delegates" query={filters.q} />
                  : <EmptyState className="empty-state" title="No delegates yet">Import the delegate list first, on the delegate list page.</EmptyState>}
              </td></tr>
            )}
            {slice.items.map((row) => {
              const status = seatStatus(row, pairs);
              const name = formatPersonName(row);
              const stoodInBy = status === "REPRESENTED" ? pairs.get(row.id) ?? null : null;
              const stoodInFor = seatOfAlternate.get(row.id) ?? null;
              return (
                <tr key={row.id} role="row">
                  <th role="rowheader" scope="row"><span translate="no">{formatPersonName(row, "sorted")}</span></th>
                  <td {...cardCell("Church")} translate="no">{row.churchName}</td>
                  <td {...cardCell("Type")}>{delegateTypeLabels[row.delegateType]}</td>
                  <td {...cardCell("Status")}>
                    {status === "PENDING" && "Not checked in"}
                    {status === "CHECKED_IN" && (
                      <>
                        Checked in, {modeLabel(row.attendanceMode).toLowerCase()}
                        <span className={styles.help}> {dateTimeInZone(row.checkedInAt?.toISOString() ?? null, event.timezone)}</span>
                        {stoodInFor && <span className={styles.help}> In place of <span translate="no">{formatPersonName(stoodInFor)}</span></span>}
                        {row.delegateType === "ALTERNATE" && !stoodInFor && <span className={styles.help}> Not in anyone&apos;s seat, so not counted toward the quorum</span>}
                        {row.delegateType === "OBSERVER" && <span className={styles.help}> Observers never count toward the quorum</span>}
                      </>
                    )}
                    {status === "REPRESENTED" && stoodInBy && <>Represented by alternate <span translate="no">{formatPersonName(stoodInBy)}</span></>}
                  </td>
                  <td {...cardCell("Clicker")}>{row.clickerNumber ?? "None"}</td>
                  <td {...cardCell("Actions")} className={styles.rowActions}>
                    {status === "PENDING" && <Link className="primary-button" href={`${BASE}${queryFor({ ...(slice.page > 1 ? { page: String(slice.page) } : {}), checkin: row.id })}`}>Check in<span className="sr-only"> {name}</span></Link>}
                    {status === "CHECKED_IN" && <ConstituencyUndoCheckIn delegateId={row.id} eventId={event.id} listHref={listHref} name={name} />}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ListPager hrefFor={pageHref} label="Check-in list pages" noun="delegates" nounOne="delegate" slice={slice} />
    </section>
  );
}
