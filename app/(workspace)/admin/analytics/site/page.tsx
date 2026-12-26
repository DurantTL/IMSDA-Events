import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { PageHeader } from "@/components/page-header";
import { StaffViewStrip } from "@/components/staff-view-strip";
import { cardCell } from "@/components/table-card-labels";
import { StatTiles, TrendChart } from "@/components/analytics-charts";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { formatDateRange } from "@/modules/calendar/domain";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { conferenceToday } from "@/modules/calendar/repository";
import { analyticsPeriods, parseAnalyticsPeriod, type AnalyticsPeriod } from "@/modules/public-metrics/domain";
import { minimumUnmatchedCount, pageRetentionDays, speedBuckets } from "@/modules/public-metrics/pages-domain";
import { getPageAnalyticsSummary, type PageRow } from "@/modules/public-metrics/pages-repository";
import styles from "../analytics.module.css";

export const metadata: Metadata = { title: "Public site pages and problems" };
export const dynamic = "force-dynamic";

const number = (value: number) => value.toLocaleString("en-US");
const longDate = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const shortDate = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const seen = (date: Date | null) => (date ? formatInConferenceTime(date, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "Never");
const percent = (rate: number | null) => (rate === null ? "No data" : `${Math.round(rate * 100)}%`);
const periodLabels: Record<AnalyticsPeriod, string> = { 30: "Last 30 days", 90: "Last 90 days", 365: "Last 12 months" };
const periodText: Record<AnalyticsPeriod, string> = { 30: "30 days", 90: "90 days", 365: "12 months" };

function Table({ caption, head, rows, empty }: { caption: string; head: string[]; rows: string[][]; empty: string }) {
  return (
    <div className={`report-table-wrap ${styles.tableWrap}`}>
      <table className={`report-table table-cards ${styles.table}`} role="table">
        <caption>{caption}</caption>
        <thead role="rowgroup"><tr role="row">{head.map((label) => <th key={label} role="columnheader" scope="col">{label}</th>)}</tr></thead>
        <tbody role="rowgroup">
          {rows.length === 0 ? <tr role="row"><td colSpan={head.length} role="cell">{empty}</td></tr> : rows.map((row, index) => (
            <tr key={index} role="row">{row.map((cell, cellIndex) => (cellIndex === 0
              ? <th key={cellIndex} role="rowheader" scope="row">{cell}</th>
              : <td key={cellIndex} {...cardCell(head[cellIndex] ?? null)}>{cell}</td>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Public pages and what goes wrong on them, as counts of the last 30 days, 90 days or 12 months (#1560). System administrators only; the same people as /admin/analytics. */
export default async function PublicSitePagesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");
  const days = parseAnalyticsPeriod((await searchParams).days);
  const summary = await getPageAnalyticsSummary(conferenceToday(), days);
  const weekly = days === 365;
  const { totals } = summary;
  const problems: PageRow[] = summary.pages.filter((row) => row.notFound > 0 || row.serverErrors > 0);
  const timedPages = summary.pages.filter((row) => row.timed > 0).sort((a, b) => (b.slowShare ?? 0) - (a.slowShare ?? 0) || b.timed - a.timed);
  const peak = summary.daily.reduce((best, bucket) => (bucket.views > best.views ? bucket : best), summary.daily[0]!);
  const trendSummary = `Line chart of public page views by people, visits and views by bots, ${weekly ? "added up for each week" : "for each day"}, from ${longDate(summary.from)} to ${longDate(summary.to)}. `
    + `Over the period: ${number(totals.views)} page views, ${number(totals.visits)} visits, ${number(totals.botViews)} bot views. `
    + (peak.views > 0 ? `The highest ${weekly ? "week" : "day"} was ${peak.days === 1 ? longDate(peak.start) : `${shortDate(peak.start)} to ${longDate(peak.end)}`} with ${number(peak.views)} page views. ` : "No page views were counted in this period. ")
    + "The same numbers are in the table.";

  return (
    <>
      <AdminSectionHeaderFor path="/admin/analytics" section="system" />
      <div className={styles.page}>
        <PageHeader description={`Which public pages are read, and which ones break or load slowly, for the last ${periodText[days]}. Nothing here identifies a person.`} title="Public site pages and problems" />
        <section aria-labelledby="site-intro" className="panel">
          <div className="section-heading"><div><p className="eyebrow">{formatDateRange(summary.from, summary.to)}</p><h2 id="site-intro">What is counted</h2></div></div>
          <StaffViewStrip choice label="Time period" views={analyticsPeriods.map((period) => ({ key: String(period), label: periodLabels[period], href: period === 30 ? "/admin/analytics/site" : `/admin/analytics/site?days=${period}`, current: period === days }))} />
          <p className={`field-help ${styles.help}`}>
            Daily counts for each kind of page, such as /events/[slug], never a person, a device, a web address or a link with a private code.
            A visit is one full page load (not a reload or back and forward), not a person, so one person can make several; most moves between pages inside the site add page views only, but some links (such as the calendar) load a full page and count as another visit.
            Bot views are the obvious crawlers and tools that run the page&apos;s script, counted apart. Ones that do not run it are not counted at all, and ones that look like an ordinary browser are counted as people.
            Visits to an event website&apos;s own address record nothing.
            Visitors who send a Global Privacy Control or Do Not Track signal are not counted, and the staff workspace and the signed-in club area are not broken down. Counts are kept {Math.round(pageRetentionDays / 30.4)} months.
            Referring sites, searches with no results and the registration funnel for each event are on <Link href="/admin/analytics">Public analytics</Link>.
          </p>
        </section>

        <section aria-labelledby="site-glance" className="panel">
          <div className="section-heading"><div><h2 id="site-glance">At a glance</h2></div></div>
          <StatTiles label={`Public site numbers for the last ${periodText[days]}`} tiles={[
            { label: "Page views", value: number(totals.views) },
            { label: "Visits", value: number(totals.visits) },
            { label: "Bot views (counted apart)", value: number(totals.botViews) },
            { label: "Pages not found", value: number(totals.notFound) },
            { label: "Server errors", value: number(totals.serverErrors) },
          ]} />
          <div className={styles.charts}>
            <TrendChart
              endLabel={longDate(summary.to)}
              points={summary.daily.map((bucket) => ({ label: bucket.days === 1 ? longDate(bucket.start) : `${shortDate(bucket.start)} to ${longDate(bucket.end)} (${bucket.days} days)`, values: [bucket.views, bucket.visits, bucket.botViews] }))}
              series={[{ key: "views", label: "Page views" }, { key: "visits", label: "Visits" }, { key: "bots", label: "Bot views" }]}
              startLabel={longDate(summary.from)}
              summary={trendSummary}
              title={weekly ? "Public page views by week" : "Public page views by day"}
            />
          </div>
        </section>

        <section aria-labelledby="site-pages" className="panel">
          <div className="section-heading"><div><h2 id="site-pages">Pages read</h2></div></div>
          <Table
            caption="Views and visits for each kind of public page, most viewed first"
            empty="No page views counted yet."
            head={["Page", "Views", "Visits", "Bot views"]}
            rows={summary.pages.filter((row) => row.views + row.botViews > 0).map((row) => [row.route, number(row.views), number(row.visits), number(row.botViews)])}
          />
          <p className={`field-help ${styles.help}`}>Every event page is one line, /events/[slug]. Views for each event, with its registrations started and finished, are in the Events table on Public analytics.</p>
        </section>

        <section aria-labelledby="site-bad" className="panel">
          <div className="section-heading"><div><h2 id="site-bad">Pages that are broken</h2></div></div>
          <Table
            caption="Missing pages and server errors for each kind of page, most problems first"
            empty="No missing pages or server errors counted in this period."
            head={["Page", "Not found", "Last not found", "Server errors", "Last server error"]}
            rows={[...problems].sort((a, b) => b.serverErrors + b.notFound - (a.serverErrors + a.notFound) || a.route.localeCompare(b.route)).map((row) => [row.route, number(row.notFound), seen(row.lastNotFoundAt), number(row.serverErrors), seen(row.lastErrorAt)])}
          />
          <Table
            caption="Addresses that matched no page, by first word only"
            empty="Nothing counted."
            head={["Starts with", "Hits"]}
            rows={summary.unmatched.shown.map((row) => [row.route, number(row.count)])}
          />
          {summary.unmatched.hiddenCount > 0 && <p className={`field-help ${styles.help}`}>Other first words, each fewer than {minimumUnmatchedCount} times: {number(summary.unmatched.hiddenTotal)} in total.</p>}
          <Table
            caption="Most common server error messages (type and first line, with anything personal removed)"
            empty="No server errors counted in this period."
            head={["Message", "Page", "Times", "Last seen"]}
            rows={summary.errors.map((row) => [row.message, row.route, number(row.count), seen(row.lastSeenAt)])}
          />
        </section>

        <section aria-labelledby="site-slow" className="panel">
          <div className="section-heading"><div><h2 id="site-slow">Slow pages</h2></div></div>
          <Table
            caption="How long the first byte took to arrive for each kind of page, slowest first"
            empty="No page loads were timed in this period."
            head={["Page", "Timed loads", ...speedBuckets.map((bucket) => bucket.label), "1 s or more"]}
            rows={timedPages.map((row) => [row.route, number(row.timed), ...speedBuckets.map((bucket) => number(row.speed[bucket.key])), percent(row.slowShare)])}
          />
          <p className={`field-help ${styles.help}`}>Measured in the visitor&apos;s browser on the first page of a visit, as the time until the first byte of the page arrived. Bots are not timed.</p>
        </section>
      </div>
    </>
  );
}
