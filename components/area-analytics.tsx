import { BarChart3 } from "lucide-react";
import { NavigationLink as Link } from "@/components/navigation-link";
import { StatTiles, TrendChart, type StatTile } from "@/components/analytics-charts";
import { AnalyticsTable, analyticsSorting, sortAnalyticsRows, type AnalyticsRow } from "@/components/analytics-table";
import { EmptyState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { paginate } from "@/lib/pagination";
import { sortParamNames } from "@/lib/list-sort";
import {
  FOLLOW_UP_DEFINITIONS,
  FOLLOW_UP_KINDS,
  clubOutstanding,
  daysText,
  monthLabel,
  type AnswerMonthRow,
} from "@/modules/area-analytics/domain";
import type { AreaAnalytics } from "@/modules/area-analytics/repository";
import styles from "./area-analytics.module.css";

/**
 * Area Coordinator numbers (#1560): what is still outstanding in the coordinator's own area, how quickly follow-ups are
 * answered, and one row for each club with something outstanding (the club's name and counts only). Presentation only:
 * every number comes from the rows the area query returned for this coordinator's ministries, and nothing here reads.
 */

export const AREA_ANALYTICS_PATH = "/account/area-clubs/analytics";
export const AREA_CLUB_SORT_PREFIX = "clubs";
export const AREA_ANALYTICS_PAGE_SIZE = 25;
/** The address value that carries the clubs table's page, named by its sort prefix like every paged table (#1458). */
export const PAGE_PARAM = sortParamNames(AREA_CLUB_SORT_PREFIX).page;

const number = (value: number) => value.toLocaleString("en-US");

function monthRows(rows: readonly AnswerMonthRow[]): AnalyticsRow[] {
  return rows.map((row) => ({
    cells: [monthLabel(row.month), number(row.count), row.count ? daysText(row.medianDays) : "None answered", row.count ? daysText(row.slowestDays) : "None answered"],
    values: [row.month, row.count, row.medianDays, row.slowestDays],
  }));
}

function AnswerTimesSection({ id, title, startsWhen, answeredWhen, data, search }: {
  id: string;
  title: string;
  startsWhen: string;
  answeredWhen: string;
  data: AreaAnalytics["recordReview"];
  search: Record<string, string | string[] | undefined>;
}) {
  const { overall, byMonth } = data;
  const monthSorting = analyticsSorting(AREA_ANALYTICS_PATH, search, ({ "area-record-review": "recordReview", "area-master-guide": "masterGuide" } as Record<string, string>)[id] ?? "answered", 4);
  const summary = overall.count === 0
    ? `${title}: nothing was answered in the last 12 months.`
    : `${title}: ${number(overall.count)} answered in the last 12 months. The middle time was ${daysText(overall.medianDays)} and the slowest was ${daysText(overall.slowestDays)}.`;
  const points = byMonth.map((row) => ({ label: monthLabel(row.month), values: [row.medianDays ?? 0, row.slowestDays ?? 0] }));
  return (
    <section aria-labelledby={id} className={styles.section}>
      <h3 id={id}>{title}</h3>
      <p className="field-help">Waiting time starts {startsWhen} and ends {answeredWhen}. Grouped by the month it was answered, in Central time. Days are counted to a tenth of a day.</p>
      <StatTiles
        label={`${title}, last 12 months`}
        tiles={[
          { label: "Answered", value: number(overall.count) },
          { label: "Middle time (median)", value: daysText(overall.medianDays) },
          { label: "Slowest", value: daysText(overall.slowestDays) },
        ] satisfies StatTile[]}
      />
      {overall.count > 0 && (
        <TrendChart
          endLabel={monthLabel(byMonth[byMonth.length - 1]!.month)}
          pointLabel="Month"
          points={points}
          series={[{ key: "median", label: "Middle time (days)" }, { key: "slowest", label: "Slowest (days)" }]}
          startLabel={monthLabel(byMonth[0]!.month)}
          summary={`${summary} A month with nothing answered shows 0 on the chart and "None answered" in the month table. The same numbers are in the table.`}
          tableNote="days for each month"
          title={`${title}: days to answer, by month`}
        />
      )}
      <AnalyticsTable
        caption={`${title}: answered in each month`}
        head={["Month", "Answered", "Middle time", "Slowest"]}
        rows={sortAnalyticsRows(monthRows(byMonth), monthSorting)}
        sorting={monthSorting}
      />
    </section>
  );
}

/** The page of the clubs table for the address: the other tables' sorts stay, and so does this table's sort. */
function clubsPageHref(search: Record<string, string | string[] | undefined>, page: number) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    if (name === PAGE_PARAM) continue;
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(name, entry);
  }
  if (page > 1) params.set(PAGE_PARAM, String(page));
  const query = params.toString();
  return query ? `${AREA_ANALYTICS_PATH}?${query}` : AREA_ANALYTICS_PATH;
}

/** The whole page body for one coordinator's area. */
export function AreaAnalyticsBody({ data, page, search }: {
  data: AreaAnalytics;
  page: number;
  search: Record<string, string | string[] | undefined>;
}) {
  const { totals } = data;
  const tiles: StatTile[] = [
    { label: "Follow-ups outstanding", value: number(totals.all) },
    ...FOLLOW_UP_KINDS.map((kind) => ({ label: FOLLOW_UP_DEFINITIONS[kind].label, value: number(totals[kind]) })),
    { label: "Clubs with something outstanding", value: `${number(totals.clubsWithAny)} of ${number(data.clubsInArea)}` },
  ];
  const clubSorting = analyticsSorting(AREA_ANALYTICS_PATH, search, AREA_CLUB_SORT_PREFIX, 5);
  const clubRows: AnalyticsRow[] = data.clubs.map((row) => ({
    cells: [row.clubName, String(row.recordsToReview), String(row.masterGuideWaiting), String(row.recordsOverdue), String(clubOutstanding(row))],
    values: [row.clubName, row.recordsToReview, row.masterGuideWaiting, row.recordsOverdue, clubOutstanding(row)],
  }));
  const slice = paginate(sortAnalyticsRows(clubRows, clubSorting), page, AREA_ANALYTICS_PAGE_SIZE);
  return (
    <div className={styles.stack}>
      <section aria-labelledby="area-outstanding" className={styles.section}>
        <h3 id="area-outstanding">Still outstanding in your area</h3>
        <StatTiles label="Follow-ups still outstanding in your area, as of now" tiles={tiles} />
        <ul className={styles.definitions}>
          {FOLLOW_UP_KINDS.map((kind) => (
            <li key={kind}><strong>{FOLLOW_UP_DEFINITIONS[kind].label}</strong><span>{FOLLOW_UP_DEFINITIONS[kind].definition}</span></li>
          ))}
        </ul>
        {!data.reviewSwitchOn && <p className={`field-help ${styles.help}`}>Item review of Monthly Records is off for this club year, so no records are counted as waiting for review.</p>}
      </section>

      <AnswerTimesSection
        answeredWhen="at your first decision on any item of the record"
        data={data.recordReview}
        id="area-record-review"
        search={search}
        startsWhen="when the club first submitted the Monthly Record"
        title="How quickly Monthly Records are reviewed"
      />
      <AnswerTimesSection
        answeredWhen="when you approved the candidate"
        data={data.masterGuide}
        id="area-master-guide"
        search={search}
        startsWhen="when the club approved the Master Guide candidate"
        title="How quickly Master Guide approvals are answered"
      />

      <section aria-labelledby="area-clubs" className={styles.section}>
        <h3 id="area-clubs">Clubs with something outstanding</h3>
        {totals.clubsWithAny === 0 ? (
          <EmptyState title="Nothing is outstanding">No club in your area has a follow-up outstanding right now.</EmptyState>
        ) : (
          <>
            <AnalyticsTable
              caption="Outstanding follow-ups for each club (club names and counts only)"
              head={["Club", FOLLOW_UP_DEFINITIONS.recordsToReview.label, FOLLOW_UP_DEFINITIONS.masterGuideWaiting.label, FOLLOW_UP_DEFINITIONS.recordsOverdue.label, "Total"]}
              rows={slice.items}
              sorting={clubSorting}
            />
            <ListPager hrefFor={(next) => clubsPageHref(search, next)} label="Clubs shown" noun="clubs" nounOne="club" slice={slice} />
          </>
        )}
        <p className={`field-help ${styles.help}`}>Counts come from the clubs in your ministries only. No member, child or note is shown here.</p>
      </section>
    </div>
  );
}

/** The link to the numbers page, for Overview. Always shown: the page itself says when nothing is outstanding. */
export function AreaAnalyticsLink() {
  return (
    <p className={styles.numbersLink}>
      <BarChart3 aria-hidden="true" size={14} />
      <span>Follow-ups outstanding in your area and how quickly they are answered.</span>
      <Link className="text-button" href={AREA_ANALYTICS_PATH}>Open area numbers</Link>
    </p>
  );
}
