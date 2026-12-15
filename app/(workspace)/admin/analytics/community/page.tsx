import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { AnalyticsTable, analyticsSorting, sortAnalyticsRows, type AnalyticsRow } from "@/components/analytics-table";
import { HorizontalBars, StatTiles, TrendChart, type StatTile } from "@/components/analytics-charts";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { PageHeader } from "@/components/page-header";
import { StaffViewStrip } from "@/components/staff-view-strip";
import { logError } from "@/lib/logger";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { areaReviewSwitchClubYear } from "@/modules/club-reports/area-review";
import { clubYearOptions } from "@/modules/club-rosters/domain";
import { yearLabel } from "@/modules/club-rosters/home-view";
import {
  REGISTERED_DEFINITION,
  byDistrict,
  byMinistry,
  countChange,
  eventRegistrationsByKind,
  figuresFor,
  onTimeRate,
  parseCommunityYear,
  percentText,
  previousClubYear,
  rateChange,
  retentionOf,
  submissionRate,
  yearRows,
  type GroupRow,
} from "@/modules/community-analytics/domain";
import { getCommunityData } from "@/modules/community-analytics/repository";
import styles from "./community.module.css";

export const metadata: Metadata = { title: "Community health" };
export const dynamic = "force-dynamic";

const PATH = "/admin/analytics/community";
const number = (value: number) => value.toLocaleString("en-US");

/** The same page for another club year: the tables' own sorts stay; the current year is the default, so it drops `year`. */
function yearHref(search: Record<string, string | string[] | undefined>, year: string, current: string) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    if (name === "year") continue;
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(name, entry);
  }
  if (year !== current) params.set("year", year);
  const query = params.toString();
  return query ? `${PATH}?${query}` : PATH;
}

function groupRows(rows: readonly GroupRow[], previousYear: string): { head: string[]; rows: AnalyticsRow[] } {
  return {
    head: ["Group", "Clubs", `Clubs in ${previousYear}`, "Clubs that returned", "Retention", "Members on rosters", "Event registrations", "Monthly Records submitted"],
    rows: rows.map((row) => ({
      cells: [row.group, String(row.clubs), row.previousClubs === null ? "No data" : String(row.previousClubs), row.retained === null ? "No data" : String(row.retained), percentText(row.retentionRate), number(row.members), number(row.eventRegistrations), percentText(row.submissionRate)],
      values: [row.group, row.clubs, row.previousClubs, row.retained, row.retentionRate, row.members, row.eventRegistrations, row.submissionRate],
    })),
  };
}

/**
 * Community health (#1560, ADR 0022): how club participation is trending from one club year to the next. System
 * administrators only. Counts of clubs, roster totals and rates: no club is named and no person is shown.
 */
export default async function CommunityHealthPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");
  const search = await searchParams;
  const now = new Date();
  const currentYear = areaReviewSwitchClubYear(now);
  const clubYear = parseCommunityYear(search.year) ?? currentYear;
  const previousYear = previousClubYear(clubYear);
  const data = await getCommunityData(clubYear).catch((error: unknown) => {
    // Logged without club or person data; the page says "unavailable" and never shows zeros.
    logError("Community health read failed", error);
    return null;
  });

  const header = (
    <>
      <AdminSectionHeaderFor path={PATH} section="system" />
      <PageHeader description="How club participation is trending from one club year to the next. Counts only: no person and no club is named." title="Community health" />
    </>
  );
  if (!data) {
    return (
      <>
        {header}
        <div className={styles.page}><CoordinatorUnavailable what="Community health" /></div>
      </>
    );
  }

  const { selected, previous, years } = data;
  const figures = figuresFor(selected, now);
  const before = figuresFor(previous, now);
  const retention = retentionOf(previous, selected);
  const hasPrevious = previous.clubs.length > 0;
  const tiles: StatTile[] = [
    { label: "Clubs registered", value: number(figures.clubs), change: countChange(figures.clubs, hasPrevious ? before.clubs : null, previousYear) ?? { direction: "none", text: `No clubs were registered in ${previousYear}, so there is no comparison.` } },
    { label: "Members on rosters", value: number(figures.members), change: countChange(figures.members, hasPrevious ? before.members : null, previousYear) ?? { direction: "none", text: "No comparison." } },
    { label: "Clubs that returned", value: retention && retention.previous > 0 ? `${percentText(retention.rate)}` : "No data", change: retention && retention.previous > 0 ? { direction: "none", text: `${retention.returned} of the ${retention.previous} clubs registered in ${previousYear} are registered again.` } : { direction: "none", text: `No clubs were registered in ${previousYear}.` } },
    { label: "Monthly Records submitted", value: percentText(submissionRate(figures)), change: rateChange(submissionRate(figures), hasPrevious ? submissionRate(before) : null, previousYear) ?? { direction: "none", text: "No comparison." } },
  ];

  const rows = yearRows(years, now);
  const trendPoints = rows.map((row) => ({ label: yearLabel(row.clubYear), values: [row.byKind.PATHFINDER, row.byKind.ADVENTURER, row.figures.clubs] }));
  const trendSummary = `Line chart of clubs registered in each of the last ${rows.length} club years: ${rows.map((row) => `${yearLabel(row.clubYear)}, ${row.figures.clubs} (${row.byKind.PATHFINDER} Pathfinder, ${row.byKind.ADVENTURER} Adventurer)`).join("; ")}.`;
  const kindRows = eventRegistrationsByKind(selected);
  const kindSummary = kindRows.every((row) => row.registrations === 0)
    ? `No club event registrations were counted for ${yearLabel(clubYear)}.`
    : `Bar chart of club event registrations in ${yearLabel(clubYear)} by club type: ${kindRows.map((row) => `${row.label}, ${number(row.registrations)}`).join("; ")}. The same numbers are in the table.`;

  const ministry = groupRows(byMinistry(selected, previous, now), previousYear);
  const district = groupRows(byDistrict(selected, previous, now), previousYear);
  const ministrySorting = analyticsSorting(PATH, search, "ministry", ministry.head.length);
  const districtSorting = analyticsSorting(PATH, search, "district", district.head.length);
  const yearTable: AnalyticsRow[] = rows.map((row) => ({
    cells: [yearLabel(row.clubYear), String(row.figures.clubs), number(row.figures.members), number(row.figures.youth), number(row.figures.adultsAndStaff), number(row.figures.eventRegistrations), percentText(submissionRate(row.figures)), percentText(onTimeRate(row.figures)), row.retention && row.retention.previous > 0 ? percentText(row.retention.rate) : "No data"],
    values: [row.clubYear, row.figures.clubs, row.figures.members, row.figures.youth, row.figures.adultsAndStaff, row.figures.eventRegistrations, submissionRate(row.figures), onTimeRate(row.figures), row.retention?.rate ?? null],
  }));
  const yearSorting = analyticsSorting(PATH, search, "years", 9);
  const kindTable: AnalyticsRow[] = kindRows.map((row) => ({
    cells: [row.label, number(row.registrations), String(row.clubs), String(row.clubsRegistered)],
    values: [row.label, row.registrations, row.clubs, row.clubsRegistered],
  }));
  const kindSorting = analyticsSorting(PATH, search, "kinds", 4);
  const yearViews = clubYearOptions(clubYear, now).map((year) => ({ key: year, label: yearLabel(year), href: yearHref(search, year, currentYear), current: year === clubYear }));

  return (
    <>
      {header}
      <div className={styles.page}>
        <section aria-labelledby="community-intro" className="panel">
          <div className="section-heading"><div><p className="eyebrow">Club year {yearLabel(clubYear)}</p><h2 id="community-intro">What is counted</h2></div></div>
          <StaffViewStrip choice label="Club year" views={yearViews} />
          <p className={`field-help ${styles.help}`}>
            Read {formatInConferenceTime(now, { dateStyle: "medium", timeStyle: "short" })}. {clubYear === currentYear ? "The current club year is not finished, so its Monthly Record rate counts only the months already past their due date." : ""}
            {" "}Everything comes from information already stored; nothing new is tracked. Visiting clubs of a single event are left out. A club that has since closed still counts for the years it was registered.
          </p>
          <ul className={styles.definitions}>
            <li><strong>Clubs registered.</strong> {REGISTERED_DEFINITION}</li>
            <li><strong>Members on rosters.</strong> Active roster members of those clubs, as one total (and youth, adults and staff). No names.</li>
            <li><strong>Clubs that returned.</strong> Of the clubs registered the year before, the share that are registered this year.</li>
            <li><strong>Event registrations.</strong> Submitted or confirmed club registrations for published club events that start in the club year (September 1 to August 31).</li>
            <li><strong>Monthly Records submitted.</strong> Submitted records out of the months already past their due date (the 10th of the next month) for registered clubs, skipping months before a new club joined. On time means first submitted by that due date.</li>
            <li><strong>Area.</strong> Each club&apos;s ministry (Pathfinder or Adventurer) and the church district filed with it.</li>
          </ul>
        </section>

        <section aria-labelledby="community-glance" className="panel">
          <div className="section-heading"><div><h2 id="community-glance">At a glance</h2></div></div>
          <StatTiles label={`Headline numbers for club year ${yearLabel(clubYear)}, with the change from ${previousYear}`} tiles={tiles} />
          <div className={styles.charts}>
            <TrendChart endLabel={yearLabel(rows[rows.length - 1]!.clubYear)} pointLabel="Club year" points={trendPoints} series={[{ key: "pathfinder", label: "Pathfinder clubs" }, { key: "adventurer", label: "Adventurer clubs" }, { key: "all", label: "All clubs" }]} startLabel={yearLabel(rows[0]!.clubYear)} summary={trendSummary} tableNote="clubs for each club year" title="Clubs registered, year by year" />
            <HorizontalBars empty={`No club event registrations were counted for ${yearLabel(clubYear)}.`} nameLabel="Club type" order="" rows={kindRows.map((row) => ({ key: row.kind, label: row.label, value: row.registrations }))} summary={kindSummary} title={`Event registrations by club type, ${yearLabel(clubYear)}`} valueLabel="Registrations" />
          </div>
        </section>

        <section aria-labelledby="community-years" className="panel">
          <div className="section-heading"><div><h2 id="community-years">Year over year</h2></div></div>
          <AnalyticsTable
            caption="Club participation in each of the last four club years"
            head={["Club year", "Clubs", "Members on rosters", "Youth", "Adults and staff", "Event registrations", "Monthly Records submitted", "Submitted on time", "Clubs that returned"]}
            rows={sortAnalyticsRows(yearTable, yearSorting)}
            sorting={yearSorting}
          />
          <p className={`field-help ${styles.help}`}>
            Clubs that returned compares each year with the one before it; the oldest year has no earlier year here, so it shows no data. Rates can only be worked out where a club had a month due.
          </p>
          <AnalyticsTable
            caption={`Club event registrations by club type, ${yearLabel(clubYear)}`}
            head={["Club type", "Event registrations", "Clubs that registered for an event", "Clubs registered"]}
            rows={sortAnalyticsRows(kindTable, kindSorting)}
            sorting={kindSorting}
          />
        </section>

        <section aria-labelledby="community-areas" className="panel">
          <div className="section-heading"><div><h2 id="community-areas">By area</h2></div></div>
          <AnalyticsTable caption={`By ministry, ${yearLabel(clubYear)}, with retention from ${previousYear}`} head={ministry.head} rows={sortAnalyticsRows(ministry.rows, ministrySorting)} sorting={ministrySorting} />
          <AnalyticsTable caption={`By church district, ${yearLabel(clubYear)}, with retention from ${previousYear}`} empty="No clubs were registered in this club year." head={district.head} rows={sortAnalyticsRows(district.rows, districtSorting)} sorting={districtSorting} />
          <p className={`field-help ${styles.help}`}>A district is the text filed on the club&apos;s record; clubs with none are grouped as &quot;District not set&quot;. A club&apos;s district is the one on file now, so a club that moved shows under its current district in every year.</p>
        </section>
      </div>
    </>
  );
}
