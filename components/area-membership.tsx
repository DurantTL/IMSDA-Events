import { HorizontalBars, StatTiles, TrendChart, type StatTile } from "@/components/analytics-charts";
import { AnalyticsTable, analyticsSorting, sortAnalyticsRows, type AnalyticsRow } from "@/components/analytics-table";
import { EmptyState } from "@/components/empty-state";
import { ListPager } from "@/components/list-pager";
import { sortParamNames } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import {
  AGE_GROUP_COLUMNS,
  summarizeAgeGroups,
  summarizeEvents,
  summarizeHonors,
  summarizeMembership,
} from "@/modules/area-membership/domain";
import type { EventTotals } from "@/modules/area-membership/domain";
import type { AreaMembershipData } from "@/modules/area-membership/repository";
import { summarizeCounts } from "@/modules/club-roster-charts/domain";
import styles from "./area-membership.module.css";

/**
 * Membership, honors and event numbers (#2268) for one viewer's clubs: a coordinator's own ministries, or every club for
 * conference staff. Presentation only: every number comes from `getAreaMembership`, which starts from the viewer's clubs,
 * and nothing here reads. Counts and club and event names only. A section that could not be read says so and shows no
 * number. Every chart is a figure with a title, a text summary and a table alternative.
 */

export const AREA_MEMBERSHIP_PAGE_SIZE = 25;

type Search = Record<string, string | string[] | undefined>;
const number = (value: number) => value.toLocaleString("en-US");

/** The address for one paged table at another page: every other parameter stays, and so does this table's sort. */
function pageHref(path: string, search: Search, prefix: string, page: number) {
  const pageParam = sortParamNames(prefix).page;
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    if (name === pageParam) continue;
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(name, entry);
  }
  if (page > 1) params.set(pageParam, String(page));
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function PagedTable({ path, search, prefix, caption, head, rows, noun, nounOne, empty }: {
  path: string;
  search: Search;
  prefix: string;
  caption: string;
  head: readonly string[];
  rows: readonly AnalyticsRow[];
  noun: string;
  nounOne: string;
  empty: string;
}) {
  const sorting = analyticsSorting(path, search, prefix, head.length);
  const requested = Number(typeof search[sortParamNames(prefix).page] === "string" ? search[sortParamNames(prefix).page] : 1);
  const slice = paginate(sortAnalyticsRows(rows, sorting), Number.isFinite(requested) ? requested : 1, AREA_MEMBERSHIP_PAGE_SIZE);
  return (
    <div className={styles.table}>
      <AnalyticsTable caption={caption} empty={empty} head={head} rows={slice.items} sorting={sorting} />
      {rows.length > 0 && <ListPager hrefFor={(next) => pageHref(path, search, prefix, next)} label={`${caption}: pages`} noun={noun} nounOne={nounOne} slice={slice} />}
    </div>
  );
}

/** A section that could not be read: said plainly, with no number, never a zero. */
export function SectionUnavailable({ id, what }: { id: string; what: string }) {
  return (
    <section aria-labelledby={id} className={styles.unavailable} role="alert">
      <p className={styles.unavailableTitle} id={id}>{what} is unavailable</p>
      <p>This could not be read just now, so no counts are shown. Nothing here means there is no one or nothing to count. Try again in a moment; if it stays unavailable, ask the conference office.</p>
    </section>
  );
}

export function AreaMembershipBody({ data, path, search, scope }: {
  data: AreaMembershipData;
  /** The page's own address, for sorting and paging. */
  path: string;
  search: Search;
  /** Who is looking, for the wording: a coordinator's own clubs, or every club in the conference. */
  scope: "area" | "conference";
}) {
  const own = scope === "area" ? "your area" : "the conference";
  const clubsWord = scope === "area" ? "your clubs" : "all clubs";
  const { membership, honors, events } = data;

  return (
    <div className={styles.stack}>
      <p className="field-help">
        Counts of members, honors earned and event attendance for {clubsWord}. {data.clubsInArea} {data.clubsInArea === 1 ? "club" : "clubs"} in {own}.
        Counts and club or event names only: no member, birthday, child or health detail is shown.
      </p>

      <section aria-labelledby="area-membership" className={styles.section}>
        <h3 id="area-membership">Membership</h3>
        {membership.status === "unavailable" ? <SectionUnavailable id="area-membership-unavailable" what="Membership" /> : <MembershipSection data={membership.data} path={path} search={search} />}
      </section>

      <section aria-labelledby="area-honors" className={styles.section}>
        <h3 id="area-honors">Honors earned</h3>
        {honors.status === "unavailable" ? <SectionUnavailable id="area-honors-unavailable" what="Honors earned" /> : <HonorsSection clubsWord={clubsWord} data={honors.data} path={path} search={search} />}
      </section>

      <section aria-labelledby="area-events" className={styles.section}>
        <h3 id="area-events">Event attendance</h3>
        {events.status === "unavailable" ? <SectionUnavailable id="area-events-unavailable" what="Event attendance" /> : <EventsSection events={events.data} />}
      </section>
    </div>
  );
}

function MembershipSection({ data, path, search }: { data: Extract<AreaMembershipData["membership"], { status: "ready" }>["data"]; path: string; search: Search }) {
  const [current, ...earlier] = data.years;
  const oldestFirst = [...data.years].reverse();
  if (!current) return null;
  const tiles: StatTile[] = [
    { label: `Active members, ${current.clubYear}`, value: number(current.total) },
    ...(earlier[0] ? [{ label: `Active members, ${earlier[0].clubYear}`, value: number(earlier[0].total) }] : []),
  ];
  const yearHead = ["Club", ...data.years.map((year) => year.clubYear)];
  const yearRows: AnalyticsRow[] = data.clubs.map((club) => ({
    cells: [club.name, ...data.years.map((year) => number(club.years[year.clubYear] ?? 0))],
    values: [club.name, ...data.years.map((year) => club.years[year.clubYear] ?? 0)],
  }));
  const ageHead = ["Club", ...AGE_GROUP_COLUMNS.map((column) => column.label)];
  const ageRows: AnalyticsRow[] = data.clubs.map((club) => ({
    cells: [club.name, ...AGE_GROUP_COLUMNS.map((column) => number(club.ageGroups?.[column.key] ?? 0))],
    values: [club.name, ...AGE_GROUP_COLUMNS.map((column) => club.ageGroups?.[column.key] ?? 0)],
  }));
  const ageByYearRows: AnalyticsRow[] = data.years.map((year) => ({
    cells: [year.clubYear, ...AGE_GROUP_COLUMNS.map((column) => number(year.ageGroups?.find((row) => row.key === column.key)?.value ?? 0))],
  }));
  return (
    <>
      <StatTiles label="Active members on club rosters" tiles={tiles} />
      <TrendChart
        endLabel={oldestFirst[oldestFirst.length - 1]!.clubYear}
        pointLabel="Club year"
        points={oldestFirst.map((year) => ({ label: year.clubYear, values: [year.total] }))}
        series={[{ key: "members", label: "Active members" }]}
        startLabel={oldestFirst[0]!.clubYear}
        summary={`${summarizeMembership(data.years)} The same numbers are in the table.`}
        tableNote="active members for each club year"
        title="Active members, by club year"
      />
      {data.ageLocked ? (
        <SectionUnavailable id="area-age-unavailable" what="Age groups" />
      ) : (
        <>
          <HorizontalBars
            empty="Nobody is on the roster yet."
            nameLabel="Age group"
            order=", in age order"
            rows={current.ageGroups ?? []}
            summary={`${summarizeAgeGroups(current)} ${current.ageGroups ? summarizeCounts("by age group", current.ageGroups) : ""}`.trim()}
            title={`Members by age group, ${current.clubYear}`}
            valueLabel="People"
          />
          <AnalyticsTable
            caption="Members by age group for each club year (age on September 1 of the year; counts only)"
            head={["Club year", ...AGE_GROUP_COLUMNS.map((column) => column.label)]}
            rows={ageByYearRows}
          />
        </>
      )}
      {data.clubs.length === 0 ? (
        <EmptyState title="No clubs">There are no active clubs to count.</EmptyState>
      ) : (
        <>
          <PagedTable caption="Active members in each club, by club year" empty="No clubs." head={yearHead} noun="clubs" nounOne="club" path={path} prefix="membershipYears" rows={yearRows} search={search} />
          {!data.ageLocked && (
            <PagedTable caption={`Active members in each club, by age group, ${current.clubYear}`} empty="No clubs." head={ageHead} noun="clubs" nounOne="club" path={path} prefix="membershipAges" rows={ageRows} search={search} />
          )}
        </>
      )}
      <p className={`field-help ${styles.help}`}>
        A member counts in a club year when they are on that year&apos;s roster as active. Age groups use each person&apos;s age on September 1 of the club year, from birth dates that are used only to place a person in a group and are never shown.
        {data.ageLocked ? " Age groups are unavailable right now because birth dates are locked; the totals above are not affected." : ""}
      </p>
    </>
  );
}

function HonorsSection({ data, clubsWord, path, search }: { data: Extract<AreaMembershipData["honors"], { status: "ready" }>["data"]; clubsWord: string; path: string; search: Search }) {
  const rows: AnalyticsRow[] = data.clubs.map((club) => ({ cells: [club.name, number(club.count)], values: [club.name, club.count] }));
  return (
    <>
      <StatTiles label={`Honors earned in ${clubsWord}, last 12 months`} tiles={[{ label: "Honors earned, last 12 months", value: number(data.total) }]} />
      {data.months.length === 0 ? (
        <p className="field-help">No honors were recorded as earned in the last 12 months. {summarizeHonors(data)}</p>
      ) : (
        <TrendChart
          endLabel={data.months[data.months.length - 1]!.label}
          pointLabel="Month"
          points={data.months.map((month) => ({ label: month.label, values: [month.count] }))}
          series={[{ key: "honors", label: "Honors earned" }]}
          startLabel={data.months[0]!.label}
          summary={`${summarizeHonors(data)} The same numbers are in the table.`}
          tableNote="honors earned for each month"
          title="Honors earned, by month"
        />
      )}
      {data.clubs.length > 0 && <PagedTable caption="Honors earned by each club in the last 12 months" empty="No clubs." head={["Club", "Honors earned"]} noun="clubs" nounOne="club" path={path} prefix="honorsClubs" rows={rows} search={search} />}
      <p className={`field-help ${styles.help}`}>An honor counts once for a person when its latest record is &quot;completed&quot; and the completion date falls in the last 12 months, credited to the club that recorded it. Only counts are shown: no person or honor name.</p>
    </>
  );
}

function EventsSection({ events }: { events: EventTotals[] }) {
  if (events.length === 0) {
    return <EmptyState title="No events yet">No event in the last 12 months has a registration from these clubs.</EmptyState>;
  }
  return (
    <>
      <HorizontalBars
        empty="No events."
        nameLabel="Event"
        order=", newest event first"
        rows={events.map((event) => ({ key: event.id, label: event.name, value: event.registered }))}
        summary={summarizeEvents(events)}
        title="People registered, by event"
        valueLabel="People registered"
      />
      <AnalyticsTable
        caption="Event attendance totals (events that have started, last 12 months)"
        head={["Event", "Date", "Clubs registered", "People registered", "People checked in"]}
        rows={events.map((event) => ({ cells: [event.name, event.startsOn, number(event.clubs), number(event.registered), number(event.checkedIn)] }))}
      />
      <p className={`field-help ${styles.help}`}>People registered are those these clubs registered on the event (cancelled and draft registrations are left out). People checked in are counted only where the event used check-in.</p>
    </>
  );
}
