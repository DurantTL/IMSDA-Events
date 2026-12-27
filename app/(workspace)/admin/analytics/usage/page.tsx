import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { PageHeader } from "@/components/page-header";
import { StaffViewStrip } from "@/components/staff-view-strip";
import { cardCell } from "@/components/table-card-labels";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { formatDateRange } from "@/modules/calendar/domain";
import { conferenceToday } from "@/modules/calendar/repository";
import { minimumShownUse, otherPageRoute, pageUseRetentionMonths, roleGroupLabels, type UsageRow } from "@/modules/page-use/domain";
import { getPageUseSummary } from "@/modules/page-use/repository";
import { analyticsPeriods, parseAnalyticsPeriod, type AnalyticsPeriod } from "@/modules/public-metrics/domain";
import styles from "../analytics.module.css";

export const metadata: Metadata = { title: "Signed-in page use" };
export const dynamic = "force-dynamic";

const listLength = 15;
const periodLabels: Record<AnalyticsPeriod, string> = { 30: "Last 30 days", 90: "Last 90 days", 365: "Last 12 months" };
const periodText: Record<AnalyticsPeriod, string> = { 30: "30 days", 90: "90 days", 365: "12 months" };
const areaLabels = { staff: "Staff", portal: "Account and club portal" } as const;
const number = (value: number | null) => (value === null ? "Not shown" : value.toLocaleString("en-US"));
const pageName = (route: string) => (route === otherPageRoute ? "Other or unknown addresses" : route);
const head = ["Page", "Where", "Views", "Slow loads", "Errors"];

function Table({ caption, rows }: { caption: string; rows: UsageRow[] }) {
  return (
    <div className={`report-table-wrap ${styles.tableWrap}`}>
      <table className={`report-table table-cards ${styles.table}`} role="table">
        <caption>{caption}</caption>
        <thead role="rowgroup"><tr role="row">{head.map((label) => <th key={label} role="columnheader" scope="col">{label}</th>)}</tr></thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={`${row.area}|${row.route}`} role="row">
              <th role="rowheader" scope="row">{pageName(row.route)}</th>
              {[areaLabels[row.area], number(row.views), number(row.slowLoads), number(row.errors)].map((cell, index) => <td key={index} {...cardCell(head[index + 1]!)}>{cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Which signed-in pages are used most and least, by broad role group. System administrators only; totals only, never people. */
export default async function PageUsePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");
  const days = parseAnalyticsPeriod((await searchParams).days);
  const summary = await getPageUseSummary(conferenceToday(), days);

  return (
    <>
      <AdminSectionHeaderFor path="/admin/analytics" section="system" />
      <div className={styles.page}>
        <PageHeader description={`Which signed-in pages are used most and least, for the last ${periodText[days]}. Page use only, never what a person did.`} title="Signed-in page use" />
        <section aria-labelledby="use-intro" className="panel">
          <div className="section-heading"><div><p className="eyebrow">{formatDateRange(summary.from, summary.to)}</p><h2 id="use-intro">What is counted</h2></div></div>
          <StaffViewStrip choice label="Time period" views={analyticsPeriods.map((period) => ({ key: String(period), label: periodLabels[period], href: period === 30 ? "/admin/analytics/usage" : `/admin/analytics/usage?days=${period}`, current: period === days }))} />
          <p className={`field-help ${styles.help}`}>
            Daily counts for each kind of page and broad role group. No names, accounts, clubs, events or devices are kept. Pages mainly about health,
            emergencies, Sterling Volunteers and similar subjects are not counted. A page where such a detail is one field among others, such as
            your own profile, counts as a visit only. Administrator pages are one line, and so are the pages only a few role holders open.
            Numbers under {minimumShownUse} are not shown.
            A slow load is a full page load that took 1 second or more to start arriving. Errors are pages that showed &quot;This page couldn&apos;t load&quot;.
            Visitors who send a Global Privacy Control or Do Not Track signal are not counted. Counts are kept {pageUseRetentionMonths} months.
          </p>
        </section>
        {summary.groups.map((group) => (
          <section aria-labelledby={`use-${group.roleGroup}`} className="panel" key={group.roleGroup}>
            <div className="section-heading"><div><h2 id={`use-${group.roleGroup}`}>{roleGroupLabels[group.roleGroup]}</h2></div></div>
            {group.rows.length === 0
              ? <p>No page has {minimumShownUse} or more views in this period. {days === 365 ? "Counts appear as people use these pages." : "Choose a longer time period, or check back after these pages have been used."}</p>
              : <>
                  <Table caption="Most used pages" rows={group.rows.slice(0, listLength)} />
                  {group.rows.length > listLength && <Table caption="Least used pages, fewest views first" rows={group.rows.slice(listLength).slice(-listLength).reverse()} />}
                </>}
          </section>
        ))}
        <section aria-labelledby="use-little" className="panel">
          <div className="section-heading"><div><h2 id="use-little">Pages with fewer than {minimumShownUse} views</h2></div></div>
          <p className={`field-help ${styles.help}`}>No role group viewed these {minimumShownUse} times in this period. Some may not have been opened at all.</p>
          {(["staff", "portal"] as const).map((area) => summary.littleUsed[area].length > 0 && (
            <details key={area}>
              <summary className={styles.summary}>{areaLabels[area]}: {summary.littleUsed[area].length} pages</summary>
              <ul className={styles.pageList}>{summary.littleUsed[area].map((route) => <li key={route}>{route}: fewer than {minimumShownUse} views</li>)}</ul>
            </details>
          ))}
        </section>
      </div>
    </>
  );
}
