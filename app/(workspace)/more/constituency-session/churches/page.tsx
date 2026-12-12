import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { ConstituencyAddChurch, ConstituencyLinkActions, ConstituencyMemberForm } from "@/components/constituency-churches-admin";
import styles from "@/components/constituency-church.module.css";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { PageHeader } from "@/components/page-header";
import { SearchAsYouTypeForm, SearchResultStatus } from "@/components/search-as-you-type";
import { staffPageTitles } from "@/components/staff-navigation";
import { cardCell } from "@/components/table-card-labels";
import { dateTimeInZone } from "@/lib/format-date-time";
import { paginate, parsePageParam } from "@/lib/pagination";
import { makeSearchMatcher } from "@/lib/search-match";
import { firstParam } from "@/lib/search-params";
import { allotmentSentence, majorFractionSentence } from "@/modules/constituency-session/church-domain";
import { directoryChurchNames, getMajorFractionFrom, listChurchOverview } from "@/modules/constituency-session/church-repository";
import { CONSTITUENCY_MODULE_KEY } from "@/modules/constituency-session/domain";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.constituencyChurches, robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const BASE = "/more/constituency-session/churches";
const LIST = "/more/constituency-session";

/**
 * Church setup for the constituency session (#2047, slice 4): each church's number of members (the allotment is worked out from
 * it), and the private link a church's own person uses to name its delegates and alternates. System administrator only, module
 * on. The links are made and sent by the office; nothing is emailed from here and a link is shown only once.
 */
export default async function ConstituencyChurchesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const { event, user } = await resolveEventContext(firstParam(params.event));
  if (user.globalRole !== "SYSTEM_ADMIN") {
    return (
      <>
        <PageHeader title={staffPageTitles.constituencyChurches} />
        <AccessRestricted title="Church setup is restricted" detail="Church links and delegate names are limited to conference system administrators." whoToAsk="a system administrator" />
      </>
    );
  }
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  if (!(await isModuleEnabled(event.id, CONSTITUENCY_MODULE_KEY))) {
    return (
      <>
        <PageHeader description="Churches and their delegate allotments for the conference constituency session." title={staffPageTitles.constituencyChurches} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The constituency session is off for this event, so there is no church setup here.</p>
            <Link className="secondary-button" href={`/more/features?${eventQuery}`}>Turn it on in Event features</Link>
          </div>
        </section>
      </>
    );
  }

  const q = (firstParam(params.q) ?? "").trim().slice(0, 120);
  const [all, directory, majorFractionFrom] = await Promise.all([listChurchOverview(event.id), directoryChurchNames(), getMajorFractionFrom(event.id)]);
  const matches = makeSearchMatcher(q);
  const filtered = all.filter((row) => matches([row.churchName]));
  const slice = paginate(filtered, parsePageParam(firstParam(params.page)), PAGE_SIZE);
  const clearHref = `${BASE}?${eventQuery}`;
  const pageHref = (page: number) => `${BASE}?${eventQuery}${q ? `&q=${encodeURIComponent(q)}` : ""}${page > 1 ? `&page=${page}` : ""}`;
  const choices = [...new Set([...all.map((row) => row.churchName), ...directory])].sort((a, b) => a.localeCompare(b, "en-US", { numeric: true }));
  const withoutMembers = all.filter((row) => row.memberCount === null).length;

  return (
    <section className="page-stack">
      <PageHeader
        description="Enter each church's number of members and make the private link its own person uses to name delegates and alternates. Names a church sends wait on the Church submissions page until you accept them."
        title={staffPageTitles.constituencyChurches}
      />

      <nav aria-label="Constituency session pages" className={styles.row}>
        <Link className="secondary-button" href={`${LIST}?${eventQuery}`}>Delegate list</Link>
        <Link className="secondary-button" href={`${LIST}/submissions?${eventQuery}`}>Church submissions</Link>
      </nav>

      <section aria-labelledby="church-rule-heading" className="panel page-stack">
        <h2 id="church-rule-heading">How the allotment is worked out</h2>
        <p>A church sends 1 regular delegate, plus 1 for each 25 members. {majorFractionSentence(majorFractionFrom)} A system administrator sets that rule in the session settings on the <Link href={`${LIST}/quorum?${eventQuery}`}>Quorum page</Link>; it can stay blank until the conference decides. The number of members is typed here: it is not in the delegate import. {withoutMembers > 0 ? `${withoutMembers} ${withoutMembers === 1 ? "church has" : "churches have"} no number yet, so ${withoutMembers === 1 ? "its" : "their"} allotment is not worked out.` : ""}</p>
        <p className={styles.note}>Each link works for 60 days. It is shown only once, when you make it: copy it and send it to the church&apos;s own contact yourself. Making a new link stops the old one.</p>
      </section>

      <ConstituencyAddChurch choices={choices} eventId={event.id} />

      <SearchAsYouTypeForm action={BASE} aria-label="Filter churches" className={`panel ${styles.row}`}>
        <input name="event" type="hidden" value={event.id} />
        <label className={styles.field}>Search by church
          <input autoComplete="off" defaultValue={q} name="q" placeholder="Church name" type="search" />
        </label>
        <div className="filter-bar-actions">
          <button className="secondary-button" type="submit">Apply</button>
          {q && <Link className="text-button" href={clearHref}>Clear filters</Link>}
        </div>
      </SearchAsYouTypeForm>
      <SearchResultStatus message={`${filtered.length} ${filtered.length === 1 ? "church" : "churches"} shown`} />

      <div className="table-scroll">
        <table className="report-table table-cards" role="table">
          <caption className="sr-only">Churches and their delegate allotments</caption>
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader" scope="col">Church</th>
              <th role="columnheader" scope="col">Members</th>
              <th role="columnheader" scope="col">Allotment</th>
              <th role="columnheader" scope="col">Private link</th>
            </tr>
          </thead>
          <tbody role="rowgroup">
            {slice.total === 0 && (
              <tr role="row"><td colSpan={4} role="cell">
                {q
                  ? <NoMatchesState clear={{ href: clearHref }} className="empty-state" noun="churches" query={q} />
                  : <EmptyState className="empty-state" title="No churches yet">Import the delegate list, or add a church above.</EmptyState>}
              </td></tr>
            )}
            {slice.items.map((row) => (
              <tr key={row.key} role="row">
                <th role="rowheader" scope="row">
                  <span translate="no">{row.churchName}</span>
                  {row.waiting > 0 && <span className={styles.entryMeta}> {row.waiting} {row.waiting === 1 ? "name is" : "names are"} waiting for review</span>}
                </th>
                <td {...cardCell(null)}><ConstituencyMemberForm churchName={row.churchName} eventId={event.id} memberCount={row.memberCount} /></td>
                <td {...cardCell("Allotment")}>{allotmentSentence(row.allotment)}{row.allotment.over ? " Over the allotment: check it with the church." : ""}</td>
                <td {...cardCell("Private link")}>
                  <p className={styles.entryMeta}>{row.link.active && row.link.expiresAt ? `On until ${dateTimeInZone(row.link.expiresAt.toISOString(), event.timezone)}` : row.link.expiresAt ? "Expired" : "No link yet"}</p>
                  <ConstituencyLinkActions churchName={row.churchName} eventId={event.id} linkActive={row.link.active} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListPager hrefFor={pageHref} label="Church list pages" noun="churches" nounOne="church" slice={slice} />
    </section>
  );
}
