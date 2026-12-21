import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { StatTiles, HorizontalBars, TrendChart, type StatTile } from "@/components/analytics-charts";
import { ColumnHeader } from "@/components/column-header";
import { ListPager } from "@/components/list-pager";
import { AreaMembershipBody } from "@/components/area-membership";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { StaffViewStrip } from "@/components/staff-view-strip";
import { cardCell } from "@/components/table-card-labels";
import { SortOrderNote } from "@/components/list-sort";
import { serverSort, sortOrderText, sortRows, type ServerSort, type SortValue } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import { hasClubsAdministration, isActiveYouthAdministrator } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { logError } from "@/lib/logger";
import { getAreaMembership } from "@/modules/area-membership/repository";
import { ALL_CLUB_KINDS } from "@/modules/organizations/area-coordinator-ministries-domain";
import { buildClubAnalytics, CLUB_ANALYTICS_PATH } from "@/modules/club-analytics/page-model";
import { ACTIVE_WINDOW_DAYS, CLUB_MODULES } from "@/modules/club-analytics/domain";
import { resolveAreaClubYear } from "@/modules/club-reports/area-export";
import { clubYearOptions } from "@/modules/club-rosters/domain";
import styles from "./clubs-analytics.module.css";

export const metadata: Metadata = { title: "Club portal usage", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 25;
const number = (value: number) => value.toLocaleString("en-US");
const percent = (value: number | null) => (value === null ? "No data" : `${value}%`);
const day = (value: string | null) => (value ? formatInConferenceTime(new Date(`${value}T12:00:00Z`), { month: "short", day: "numeric", year: "numeric" }) : "No activity in the last 12 months");

type Search = Record<string, string | string[] | undefined>;
type TableRow = { cells: string[]; values?: SortValue[] };

const COLUMN_KEYS = ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"] as const;
type ColumnKey = typeof COLUMN_KEYS[number];

/** One address for this page at another club year, keeping the sort and page of the club table. */
function yearHref(search: Search, year: string, current: string) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    if (name === "year") continue;
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(name, entry);
  }
  if (year !== current) params.set("year", year);
  const query = params.toString();
  return query ? `${CLUB_ANALYTICS_PATH}?${query}` : CLUB_ANALYTICS_PATH;
}

function Table({ caption, head, rows, search, prefix, empty = "Nothing counted yet." }: { caption: string; head: string[]; rows: TableRow[]; search: Search; prefix: string; empty?: string }) {
  const sorting: ServerSort<ColumnKey> = serverSort<ColumnKey>(CLUB_ANALYTICS_PATH, search, COLUMN_KEYS.slice(0, head.length), { key: null, dir: "asc" }, { prefix });
  const accessors = Object.fromEntries(COLUMN_KEYS.map((key, index) => [key, (row: TableRow) => (row.values ? row.values[index] : row.cells[index])])) as Record<ColumnKey, (row: TableRow) => SortValue>;
  const shown = sorting.order.key ? sortRows(rows, sorting.order.key, sorting.order.dir, accessors) : rows;
  const sortedIndex = sorting.order.key ? COLUMN_KEYS.indexOf(sorting.order.key) : -1;
  return (
    <div className={`report-table-wrap ${styles.tableWrap}`}>
      <table role="table" className={`report-table table-cards ${styles.table}`}>
        <caption>{caption}{sorting.order.key && <SortOrderNote>{sortOrderText(head[sortedIndex]!.toLowerCase(), sorting.order.dir, sortedIndex === 0 ? "text" : "number")}</SortOrderNote>}</caption>
        <thead role="rowgroup"><tr role="row">{head.map((label, index) => <ColumnHeader column={COLUMN_KEYS[index]!} key={label} label={label} sorting={sorting} />)}</tr></thead>
        <tbody role="rowgroup">
          {shown.length === 0 ? <tr role="row"><td role="cell" colSpan={head.length}>{empty}</td></tr> : shown.map((row, index) => (
            <tr role="row" key={index}>{row.cells.map((cell, cellIndex) => (cellIndex === 0
              ? <th key={cellIndex} role="rowheader" scope="row">{cell}</th>
              : <td key={cellIndex} {...cardCell(head[cellIndex] ?? null)}>{cell}</td>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** How the club table's address changes for another page, keeping the sort and club year. */
function pageHref(search: Search, page: number) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    if (name === "clubsPage") continue;
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(name, entry);
  }
  if (page > 1) params.set("clubsPage", String(page));
  const query = params.toString();
  return `${query ? `${CLUB_ANALYTICS_PATH}?${query}` : CLUB_ANALYTICS_PATH}#club-table`;
}

/**
 * Club portal usage (#1560): counts of what clubs did in the club portal, by month and club year, read from records the
 * portal already keeps. Conference Clubs Administrators and system administrators. Club names only: no person, no
 * amount of money, nothing a club typed.
 */
export default async function ClubPortalUsagePage({ searchParams }: { searchParams: Promise<Search> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const clubsAdministrator = await hasClubsAdministration(user);
  // Youth Admin sees the membership, honors and event numbers for every club (#2268) and nothing else on this page.
  const youthAdministrator = !clubsAdministrator && (await isActiveYouthAdministrator(user.id));
  if (!clubsAdministrator && !youthAdministrator) redirect("/no-access");
  const search = await searchParams;
  const now = new Date();
  const currentYear = resolveAreaClubYear(undefined, now);
  const clubYear = resolveAreaClubYear(typeof search.year === "string" ? search.year : undefined, now);
  // Every club of every ministry, for Clubs Administrators. Read on its own: a failure says unavailable, never zero (#2268).
  const membership = await getAreaMembership(ALL_CLUB_KINDS, now).catch((error: unknown) => {
    logError("Conference membership numbers read failed", error);
    return null;
  });
  const membershipPanel = (
    <section aria-labelledby="clubs-analytics-membership" className="panel">
      <div className="section-heading"><div><p className="eyebrow">Counts only</p><h2 id="clubs-analytics-membership">Membership, honors and event attendance</h2></div></div>
      <p className={`field-help ${styles.help}`}>These numbers always show the current club year and the three before it. The club year choice further down this page does not change them.</p>
      {membership === null
        ? <CoordinatorUnavailable what="Membership, honors and event numbers" />
        : <AreaMembershipBody data={membership} path={CLUB_ANALYTICS_PATH} scope="conference" search={search} />}
    </section>
  );
  if (youthAdministrator) {
    return (
      <>
        <AdminPageHeader path={CLUB_ANALYTICS_PATH} />
        <div className={styles.page}>{membershipPanel}</div>
      </>
    );
  }
  const model = await buildClubAnalytics(now, clubYear);
  const { totals } = model;

  const tiles: StatTile[] = [
    { label: "Clubs in the conference", value: number(totals.clubs) },
    { label: "Active this month", value: number(model.activeByMonth.at(-1)?.active ?? 0), change: { direction: "none", text: `${percent(model.activeByMonth.at(-1)?.percent ?? null)} of clubs` } },
    { label: `Active in the last ${ACTIVE_WINDOW_DAYS} days`, value: number(totals.activeLast90), change: { direction: "none", text: `${percent(totals.clubs > 0 ? Math.round((totals.activeLast90 / totals.clubs) * 100) : null)} of clubs` } },
    { label: "Not active in 12 months", value: number(totals.inactive12) },
  ];
  const activeSummary = `Line chart of clubs active in each of the last 12 months: ${model.activeByMonth.map((row) => `${row.label}, ${row.active}`).join("; ")}. The same numbers are in the table.`;
  const recordsSummary = `Line chart of Monthly Records for ${clubYear}: ${model.recordsByMonth.map((row) => `${row.label}, ${row.onTime} on time, ${row.late} late`).join("; ")}. The same numbers are in the table.`;
  const leastUsed = model.moduleUsage.map((row) => ({ key: row.key, label: row.label, value: row.clubsLast90 }));
  const clubSorting = serverSort<"c0" | "c1" | "c2" | "c3">(CLUB_ANALYTICS_PATH, search, ["c0", "c1", "c2", "c3"], { key: null, dir: "asc" }, { prefix: "clubs", hash: "#club-table" });
  const clubRows: TableRow[] = model.clubs.map((club) => ({
    cells: [club.name, day(club.lastActivityOn), String(club.modulesLast90.length), club.modulesLast90.length === 0 ? "None" : club.modulesLast90.map((key) => CLUB_MODULES.find((module) => module.key === key)!.label).join(", ")],
    values: [club.name, club.lastActivityOn, club.modulesLast90.length, club.modulesLast90.length],
  }));
  const clubAccessors = { c0: (row: TableRow) => row.values![0]!, c1: (row: TableRow) => row.values![1]!, c2: (row: TableRow) => row.values![2]!, c3: (row: TableRow) => row.values![3]! };
  const orderedClubs = clubSorting.order.key ? sortRows(clubRows, clubSorting.order.key, clubSorting.order.dir, clubAccessors) : clubRows;
  const requestedPage = Number(typeof search.clubsPage === "string" ? search.clubsPage : 1);
  const clubPage = paginate(orderedClubs, Number.isFinite(requestedPage) ? requestedPage : 1, PAGE_SIZE);
  const sortedClubIndex = clubSorting.order.key ? ["c0", "c1", "c2", "c3"].indexOf(clubSorting.order.key) : -1;
  const clubHead = ["Club", "Last activity", "Parts used (90 days)", "Which parts"];

  return (
    <>
      <AdminPageHeader path={CLUB_ANALYTICS_PATH} />
      <div className={styles.page}>
        <section aria-labelledby="clubs-analytics-intro" className="panel">
          <div className="section-heading"><div><p className="eyebrow">Counts only</p><h2 id="clubs-analytics-intro">What is counted</h2></div></div>
          <p className={`field-help ${styles.help}`}>
            These numbers come from records the club portal already keeps. Nothing new is tracked, nobody&apos;s clicks are watched, and no cookie or outside tool is used.
            Clubs are shown by club name. No member, child or family name, no money amount and nothing a club typed appears here. Months are conference (Central) calendar months.
          </p>
          <p className={`field-help ${styles.help}`}>A club counts as active in a month when it did at least one of these in the portal that month:</p>
          <ul className={styles.definitions}>
            {CLUB_MODULES.map((module) => <li key={module.key}><strong>{module.label}:</strong> {module.means}</li>)}
          </ul>
          <p className={`field-help ${styles.help}`}>
            Signing in is not counted: the portal keeps no per-club sign-in record, and adding one would mean tracking people. People added to a roster by conference staff or an import count too; edits to an existing entry do not.
            Only the last 12 months are read, so a club with no activity in that time shows no last activity date. Clubs are the conference&apos;s active clubs of every ministry.
          </p>
          <StatTiles label="Club portal headline numbers" tiles={tiles} />
        </section>

        {membershipPanel}

        <section aria-labelledby="clubs-analytics-active" className="panel">
          <div className="section-heading"><div><h2 id="clubs-analytics-active">Clubs active each month</h2></div></div>
          <div className={styles.charts}>
            <TrendChart
              endLabel={model.activeByMonth.at(-1)!.label}
              pointLabel="Month"
              points={model.activeByMonth.map((row) => ({ label: row.label, values: [row.active] }))}
              series={[{ key: "active", label: "Active clubs" }]}
              startLabel={model.activeByMonth[0]!.label}
              summary={activeSummary}
              tableNote="clubs active in each month"
              title="Clubs active by month, last 12 months"
            />
          </div>
          <Table
            caption="Clubs active in each of the last 12 months"
            head={["Month", "Active clubs", "Share of clubs"]}
            prefix="active"
            rows={model.activeByMonth.map((row) => ({ cells: [row.label, String(row.active), percent(row.percent)], values: [row.month, row.active, row.percent] }))}
            search={search}
          />
          <Table
            caption="Clubs active in each part of the portal, by month"
            head={["Month", ...CLUB_MODULES.map((module) => module.label)]}
            prefix="parts"
            rows={model.activeByMonth.map((row) => ({ cells: [row.label, ...CLUB_MODULES.map((module) => String(row.byModule[module.key]))], values: [row.month, ...CLUB_MODULES.map((module) => row.byModule[module.key])] }))}
            search={search}
          />
        </section>

        <section aria-labelledby="clubs-analytics-records" className="panel">
          <div className="section-heading"><div><h2 id="clubs-analytics-records">Monthly Records: submitted against due</h2></div></div>
          <StaffViewStrip choice label="Club year" views={clubYearOptions(clubYear, now).map((year) => ({ key: year, label: year, href: yearHref(search, year, currentYear), current: year === clubYear }))} />
          <p className={`field-help ${styles.help}`}>
            Due: clubs that owe a record for the month (a club that joined later owes none for earlier months unless it filed one). A record is due on the 10th of the next month and is on time when it was first submitted by then; the same rule that earns the on-time points.
            Late is submitted after the due date. Missing is owed, not submitted and past the due date. A month still open shows how many are not yet due instead.
          </p>
          <div className={styles.charts}>
            {model.recordsByMonth.length > 0 && (
              <TrendChart
                endLabel={model.recordsByMonth.at(-1)!.label}
                pointLabel="Month"
                points={model.recordsByMonth.map((row) => ({ label: row.label, values: [row.onTime, row.late] }))}
                series={[{ key: "onTime", label: "On time" }, { key: "late", label: "Late" }]}
                startLabel={model.recordsByMonth[0]!.label}
                summary={recordsSummary}
                tableNote="Monthly Records submitted on time and late"
                title={`Monthly Records on time and late, ${clubYear}`}
              />
            )}
          </div>
          <Table
            caption={`Monthly Records by month, club year ${clubYear}`}
            empty="No months of this club year have started yet."
            head={["Month", "Due", "Submitted", "On time", "Late", "Missing", "Not yet due", "On time share"]}
            prefix="records"
            rows={model.recordsByMonth.map((row) => ({
              cells: [row.label, String(row.due), String(row.submitted), String(row.onTime), String(row.late), row.missing === null ? "Not due yet" : String(row.missing), row.notYetDue === null ? "None" : String(row.notYetDue), percent(row.onTimePercent)],
              values: [row.month, row.due, row.submitted, row.onTime, row.late, row.missing, row.notYetDue, row.onTimePercent],
            }))}
            search={search}
          />
          <Table
            caption="Monthly Records by club year (months already past their due date)"
            head={["Club year", "Records due", "Submitted", "On time", "Late", "Missing", "On time share"]}
            prefix="years"
            rows={model.recordsByYear.map((row) => ({ cells: [row.clubYear, String(row.due), String(row.submitted), String(row.onTime), String(row.late), String(row.missing), percent(row.onTimePercent)], values: [row.clubYear, row.due, row.submitted, row.onTime, row.late, row.missing, row.onTimePercent] }))}
            search={search}
          />
        </section>

        <section aria-labelledby="clubs-analytics-items" className="panel">
          <div className="section-heading"><div><h2 id="clubs-analytics-items">Forms and orders</h2></div></div>
          <Table
            caption="Forms and orders in each of the last 12 months"
            head={["Month", "Forms submitted", "Clubs submitting forms", "Replies to club-made forms", "Orders placed", "Clubs ordering"]}
            prefix="items"
            rows={model.itemsByMonth.map((row) => ({ cells: [row.label, String(row.formsSubmitted), String(row.clubsSubmittingForms), String(row.madeFormReplies), String(row.ordersPlaced), String(row.clubsOrdering)], values: [row.month, row.formsSubmitted, row.clubsSubmittingForms, row.madeFormReplies, row.ordersPlaced, row.clubsOrdering] }))}
            search={search}
          />
          <p className={`field-help ${styles.help}`}>Forms submitted are the club forms a club sent in. Replies to club-made forms are answers families sent to a form a club built itself. Orders are supply orders a club placed.</p>
        </section>

        <section aria-labelledby="clubs-analytics-parts" className="panel">
          <div className="section-heading"><div><h2 id="clubs-analytics-parts">Features used least</h2></div></div>
          <div className={styles.charts}>
            <HorizontalBars
              empty="No clubs to count."
              nameLabel="Part of the portal"
              order=", fewest clubs first"
              rows={leastUsed.map((row) => ({ key: row.key, label: row.label, value: row.value }))}
              summary={`Bar chart of how many clubs used each part of the portal in the last ${ACTIVE_WINDOW_DAYS} days, fewest first: ${leastUsed.map((row) => `${row.label}, ${row.value}`).join("; ")}. The same numbers are in the table.`}
              title={`Clubs using each part, last ${ACTIVE_WINDOW_DAYS} days`}
              valueLabel="Clubs"
            />
          </div>
          <Table
            caption={`Clubs that used each part of the portal (out of ${number(totals.clubs)} clubs), least used first`}
            head={["Part of the portal", `Clubs in ${ACTIVE_WINDOW_DAYS} days`, "Share of clubs", "Clubs in 12 months", "What counts as use"]}
            prefix="parts90"
            rows={model.moduleUsage.map((row) => ({ cells: [row.label, String(row.clubsLast90), percent(row.percentLast90), String(row.clubsLast12Months), row.means], values: [row.label, row.clubsLast90, row.percentLast90, row.clubsLast12Months, row.means] }))}
            search={search}
          />
        </section>

        <section aria-labelledby="clubs-analytics-clubs" className="panel" id="club-table">
          <div className="section-heading"><div><h2 id="clubs-analytics-clubs">Each club</h2></div></div>
          <ListPager hrefFor={(page) => pageHref(search, page)} label="Club pages" noun="clubs" nounOne="club" part="count" slice={clubPage} />
          <div className={`report-table-wrap ${styles.tableWrap}`}>
            <table role="table" className={`report-table table-cards ${styles.table}`}>
              <caption>Last activity and parts used by each club{clubSorting.order.key && <SortOrderNote>{sortOrderText(clubHead[sortedClubIndex]!.toLowerCase(), clubSorting.order.dir, sortedClubIndex === 0 ? "text" : sortedClubIndex === 1 ? "date" : "number")}</SortOrderNote>}</caption>
              <thead role="rowgroup"><tr role="row">{clubHead.map((label, index) => <ColumnHeader column={(["c0", "c1", "c2", "c3"] as const)[index]!} key={label} label={label} sorting={clubSorting} />)}</tr></thead>
              <tbody role="rowgroup">
                {clubPage.items.length === 0 ? <tr role="row"><td role="cell" colSpan={4}>No active clubs.</td></tr> : clubPage.items.map((row, index) => (
                  <tr role="row" key={`${row.cells[0]}-${index}`}>
                    <th role="rowheader" scope="row">{row.cells[0]}</th>
                    {row.cells.slice(1).map((cell, cellIndex) => <td key={cellIndex} {...cardCell(clubHead[cellIndex + 1] ?? null)}>{cell}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={styles.pager}><ListPager hrefFor={(page) => pageHref(search, page)} label="Club pages" part="pages" slice={clubPage} /></div>
          <p className={`field-help ${styles.help}`}>Last activity is the latest counted action in the portal. Parts used covers the last {ACTIVE_WINDOW_DAYS} days.</p>
        </section>

      </div>
    </>
  );
}
