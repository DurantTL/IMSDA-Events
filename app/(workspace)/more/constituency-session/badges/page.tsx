import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import styles from "@/components/constituency-session.module.css";
import { EmptyState } from "@/components/empty-state";
import { ExportLink } from "@/components/export-link";
import { PageHeader } from "@/components/page-header";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import { staffPageTitles } from "@/components/staff-navigation";
import { firstParam } from "@/lib/search-params";
import { CONSTITUENCY_MODULE_KEY, DELEGATE_TYPES, delegateCounts, delegateTypeLabels, filterChoices } from "@/modules/constituency-session/domain";
import { badgeQueryString, filterBadgeRows, hasBadgeFilters, MAX_BADGES_PER_SHEET, parseBadgeFilters } from "@/modules/constituency-session/badges-domain";
import { listDelegates } from "@/modules/constituency-session/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.constituencyBadges, robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/more/constituency-session/badges";
const LIST = "/more/constituency-session";

/**
 * The delegate badge sheet (#2047, slice 3): choose a delegate type (and, if wanted, one church), see how many badges that
 * makes, and download them as a PDF. Each badge has a QR code the check-in station reads. System administrator only and only
 * where the module is on; the PDF route checks both again and audits every download. Names are personal data: this page lists
 * counts, not names, has no public twin and is never indexed.
 */
export default async function ConstituencyBadgesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { event, user } = await resolveEventContext(firstParam(params.event));
  if (user.globalRole !== "SYSTEM_ADMIN") {
    return (
      <>
        <PageHeader title={staffPageTitles.constituencyBadges} />
        <AccessRestricted title="Delegate badges are restricted" detail="Delegate names are limited to conference system administrators." whoToAsk="a system administrator" />
      </>
    );
  }
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  if (!(await isModuleEnabled(event.id, CONSTITUENCY_MODULE_KEY))) {
    return (
      <>
        <PageHeader description="Printable delegate badges for the conference constituency session." title={staffPageTitles.constituencyBadges} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The constituency session is off for this event, so there are no badges here.</p>
            <Link className="secondary-button" href={`/more/features?${eventQuery}`}>Turn it on in Event features</Link>
          </div>
        </section>
      </>
    );
  }

  const filters = parseBadgeFilters(params);
  const all = await listDelegates(event.id);
  const counts = delegateCounts(all);
  const churches = filterChoices(all).churches;
  const selected = filterBadgeRows(all, filters);
  const filtersSet = hasBadgeFilters(filters);
  const tooMany = selected.length > MAX_BADGES_PER_SHEET;
  const pdfHref = `/api/events/${encodeURIComponent(event.id)}/constituency/badges/pdf${badgeQueryString(filters)}`;
  const noun = selected.length === 1 ? "badge" : "badges";

  return (
    <section className="page-stack">
      <PageHeader
        description="Print a badge with a QR code for each delegate. The check-in station reads the code to find the delegate. Choose a type or a church, then download the PDF."
        title={staffPageTitles.constituencyBadges}
      />

      <nav aria-label="Constituency session pages" className={styles.row}>
        <Link className="secondary-button" href={`${LIST}?${eventQuery}`}>Delegate list</Link>
        <Link className="secondary-button" href={`${LIST}/check-in?${eventQuery}`}>Check-in station</Link>
        <Link className="secondary-button" href={`${LIST}/quorum?${eventQuery}`}>Quorum dashboard</Link>
      </nav>

      <SearchAsYouTypeForm action={BASE} aria-label="Choose the badges to print" className={`panel ${styles.filters}`}>
        <input name="event" type="hidden" value={event.id} />
        <label>Type
          <select defaultValue={filters.type} name="type">
            <option value="">All types</option>
            {DELEGATE_TYPES.map((type) => <option key={type} value={type}>{delegateTypeLabels[type]} ({counts[type]})</option>)}
          </select>
        </label>
        <label>Church
          <select defaultValue={filters.church} name="church">
            <option value="">All churches</option>
            {churches.map((church) => <option key={church} value={church}>{church}</option>)}
          </select>
        </label>
        <div className="filter-bar-actions">
          <button className="secondary-button" type="submit">Apply</button>
          {filtersSet && <Link className="text-button" href={`${BASE}?${eventQuery}`}>Clear filters</Link>}
        </div>
      </SearchAsYouTypeForm>
      <SearchResultStatus message={`${selected.length} ${noun} selected`} />

      <section aria-label="Badge sheet" className="panel page-stack">
        {all.length === 0 ? (
          <EmptyState className="empty-state" title="No delegates yet">Import the delegate list first, on the delegate list page.</EmptyState>
        ) : selected.length === 0 ? (
          <p role="status">No delegates match those filters, so there are no badges to print.</p>
        ) : tooMany ? (
          <p className="inline-notice error" role="alert">That is too many badges for one file. Choose a delegate type or a church.</p>
        ) : (
          <>
            <p role="status"><strong>{selected.length}</strong> {noun} on {Math.ceil(selected.length / 6)} {Math.ceil(selected.length / 6) === 1 ? "page" : "pages"}, six to a page.</p>
            <div className={styles.row}>
              <ExportLink className="primary-button" href={pdfHref}><Download aria-hidden="true" size={16} /> Download badges PDF</ExportLink>
            </div>
          </>
        )}
        <p className={styles.note}>Print at actual size (100%), on plain or badge paper. Each download is recorded in the audit log with its count, never the names. A badge is not a ticket to anything: it only opens a delegate for staff at the check-in station. If the list changes, download the sheet again.</p>
      </section>
    </section>
  );
}
