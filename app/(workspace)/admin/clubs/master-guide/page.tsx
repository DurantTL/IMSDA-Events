import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { ColumnHeader } from "@/components/column-header";
import { ExportLink } from "@/components/export-link";
import { GetFilterForm } from "@/components/get-filter-form";
import { ListPager } from "@/components/list-pager";
import { MasterGuideConferenceApprovals } from "@/components/master-guide-conference";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { cardCell } from "@/components/table-card-labels";
import { paginate } from "@/lib/pagination";
import { serverSort, sortOrderText } from "@/lib/list-sort";
import { SortOrderNote } from "@/components/list-sort";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { yearLabel } from "@/modules/club-rosters/home-view";
import {
  DEFAULT_INVESTITURE_SORT,
  INVESTITURE_SORTS,
  filterInvestiture,
  hasInvestitureFilters,
  investitureClubYears,
  investitureDate,
  investitureQueryString,
  parseInvestitureFilters,
  parseInvestitureSort,
  sortInvestiture,
} from "@/modules/master-guide/investiture-domain";
import { listConferenceApprovalQueue, listInvestitureRows } from "@/modules/master-guide/repository";
import { clubKindLabel } from "@/modules/organizations/club-kind";
import styles from "./master-guide-conference.module.css";

export const metadata: Metadata = { title: "Master Guide investiture", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 50;
const BASE = "/admin/clubs/master-guide";

/**
 * Master Guide conference approval and the investiture list (#1698). Only a system administrator or an active Clubs
 * Administrator; anyone else is sent to "no access" and a signed-out visitor to sign in. The first section is the last step of
 * the approval chain; the second lists conference-approved candidates of the clubs that use the feature, with a CSV export.
 * Names, club, ministry, dates, mentor and checklist progress only: never a birth date, health, insurance or guardian detail.
 */
export default async function MasterGuideInvestiturePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");

  const params = await searchParams;
  const filters = parseInvestitureFilters(params);
  const [waiting, all] = await Promise.all([listConferenceApprovalQueue(), listInvestitureRows()]);
  const sort = parseInvestitureSort(params);
  const sorting = serverSort(BASE, Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)), INVESTITURE_SORTS, DEFAULT_INVESTITURE_SORT);
  const filtered = hasInvestitureFilters(filters);
  const sorted = sortInvestiture(filterInvestiture(all, filters), sort);
  const slice = paginate(sorted, Number(typeof params.page === "string" ? params.page : 1), PAGE_SIZE);
  const pageHref = (page: number) => `${BASE}${investitureQueryString(filters, sort, page > 1 ? { page: String(page) } : {})}`;
  const exportHref = `/api/admin/master-guide/investiture/export${investitureQueryString(filters, sort)}`;
  const sortNote = { name: { label: "name", kind: "text" }, club: { label: "club", kind: "text" }, approved: { label: "approval date", kind: "date" } } as const;
  const activeSort = sort.key ? sortNote[sort.key] : null;
  const years = investitureClubYears(all);

  return (
    <>
      <AdminPageHeader path={BASE} />
      <section className={`page-stack ${styles.workspace}`}>
        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Club administration" title="Waiting for the conference" />
          <p className="field-help">
            Candidates a club and an Area Coordinator have approved, in clubs that use Master Guide tracking. Approving is the
            conference&apos;s step, the last in the chain, and puts the candidate on the investiture list.
          </p>
          <MasterGuideConferenceApprovals rows={waiting} />
        </div>

        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Investiture" title="Investiture list" />
          <p className="field-help">
            Candidates the conference approved, in clubs that use Master Guide tracking. Name, club, ministry, approval date,
            mentor and checklist count only. Approved candidates stay on this list even if the club is later made inactive; a club that turns the
            feature off drops off it.
          </p>
          <GetFilterForm key={investitureQueryString(filters, sort)} className={styles.toolbar} action={BASE}>
            {sort.key !== DEFAULT_INVESTITURE_SORT.key || sort.dir !== DEFAULT_INVESTITURE_SORT.dir ? (
              <>
                <input type="hidden" name="sort" value={sort.key ?? DEFAULT_INVESTITURE_SORT.key!} />
                <input type="hidden" name="dir" value={sort.dir} />
              </>
            ) : null}
            <label>
              Club year
              <select name="clubYear" defaultValue={filters.clubYear ?? ""}>
                <option value="">Any club year</option>
                {years.map((year) => <option key={year} value={year}>{yearLabel(year)}</option>)}
              </select>
            </label>
            <label>
              Approved from
              <input name="from" type="date" defaultValue={filters.from ?? ""} />
            </label>
            <label>
              Approved to
              <input name="to" type="date" defaultValue={filters.to ?? ""} />
            </label>
            <button className="secondary-button" type="submit">Apply</button>
            {filtered && <Link className="secondary-button" href={BASE} prefetch={false}>Clear filters</Link>}
          </GetFilterForm>
          <div className={styles.actions}>
            <ExportLink className="secondary-button" href={exportHref}>Download CSV</ExportLink>
          </div>
          {slice.total === 0 ? (
            <p className={styles.note}>{filtered ? "No candidates match these filters." : "No candidates have been approved by the conference yet."}</p>
          ) : (
            <>
              {activeSort && <SortOrderNote>{sortOrderText(activeSort.label, sorting.order.dir, activeSort.kind)}</SortOrderNote>}
              <div className="report-table-wrap">
                <table role="table" className="report-table table-cards">
                  <caption className="sr-only">Master Guide candidates approved by the conference</caption>
                  <thead role="rowgroup">
                    <tr role="row">
                      <ColumnHeader column="name" label="Name" sorting={sorting} />
                      <ColumnHeader column="club" label="Club" sorting={sorting} />
                      <th role="columnheader" scope="col">Ministry</th>
                      <ColumnHeader column="approved" label="Approved" sorting={sorting} />
                      <th role="columnheader" scope="col">Mentor</th>
                      <th role="columnheader" scope="col">Checklist</th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {slice.items.map((row) => (
                      <tr role="row" key={row.id}>
                        <th role="rowheader" scope="row" translate="no">{row.name || "Name not given"}</th>
                        <td {...cardCell("Club")} translate="no">{row.clubName}</td>
                        <td {...cardCell("Ministry")}>{clubKindLabel(row.clubKind)}</td>
                        <td {...cardCell("Approved")}>{investitureDate(row.approvedOn)}</td>
                        <td {...cardCell("Mentor")} translate="no">{row.mentorName ?? "Not set"}</td>
                        <td {...cardCell("Checklist")}>{row.checklist}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ListPager hrefFor={pageHref} label="Investiture list pages" noun="candidates" nounOne="candidate" slice={slice} />
            </>
          )}
        </div>
      </section>
    </>
  );
}
