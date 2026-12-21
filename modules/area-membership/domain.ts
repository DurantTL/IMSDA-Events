import { AGE_BANDS, completionsByMonth, countByAgeBand, type CompletionMonth, type CountRow } from "@/modules/club-roster-charts/domain";

/**
 * Area membership, honors and event numbers (#2268), the pure side. Counts only: nothing here holds a person. A club row
 * carries the club's name and counts, never a member, a birth date, a child or a note. Client-safe: no data access.
 */

/** How many club years the membership table and chart cover, newest first. */
export const MEMBERSHIP_YEARS = 4;
/** The most events listed; the newest are kept. */
export const EVENTS_SHOWN = 12;

/** A section that could not be read says so; it is never an empty list or a zero. */
export type Section<T> = { status: "ready"; data: T } | { status: "unavailable" };

export type AreaClub = { id: string; name: string };

/** One active roster member as the counts need it: where, when, and a birth date only to place the person in an age group. */
export type MemberFact = {
  clubId: string;
  clubYear: string;
  birthDate: string | null;
  /** Tells people apart across clubs: the person's id, or the roster row's own id when the member has no person record. Never shown. */
  personKey: string;
};

/** The date age groups are worked out on for a club year: its first day, so every year is counted the same way. */
export const ageDateForClubYear = (clubYear: string) => `${clubYear.slice(0, 4)}-09-01`;

export type MembershipYear = { clubYear: string; total: number; ageGroups: CountRow[] | null };
export type MembershipClub = { id: string; name: string; total: number; ageGroups: Record<string, number> | null; years: Record<string, number> };
export type Membership = {
  /** Newest first. */
  years: MembershipYear[];
  clubs: MembershipClub[];
  /** True when a birth date could not be opened: age groups are then not shown anywhere, and totals still are. */
  ageLocked: boolean;
};

/** The age group keys in the order the table lists them, with the "no birth date" bucket last. */
export const AGE_GROUP_COLUMNS: ReadonlyArray<{ key: string; label: string }> = [
  ...AGE_BANDS.map((band) => ({ key: band.key as string, label: band.label as string })),
  { key: "NOT_SET", label: "No birth date on file" },
];

function distinctPeople(facts: readonly MemberFact[]): MemberFact[] {
  const seen = new Set<string>();
  return facts.filter((fact) => (seen.has(fact.personKey) ? false : (seen.add(fact.personKey), true)));
}

/**
 * Membership for each club year and each club. `clubYears` is newest first and the first is the one the club table shows.
 * Members of a club that is not in `clubs` are ignored. Age groups are null when `ageLocked`. The year totals and age groups
 * count each person once, however many clubs they are on; each club's own row counts its own members.
 */
export function buildMembership(clubs: readonly AreaClub[], facts: readonly MemberFact[], clubYears: readonly string[], ageLocked: boolean): Membership {
  const inScope = new Set(clubs.map((club) => club.id));
  const scoped = facts.filter((fact) => inScope.has(fact.clubId));
  const current = clubYears[0];
  const years: MembershipYear[] = clubYears.map((clubYear) => {
    // One person on two clubs is one person in the area and conference numbers; the club rows below stay per club.
    const members = distinctPeople(scoped.filter((fact) => fact.clubYear === clubYear));
    return { clubYear, total: members.length, ageGroups: ageLocked ? null : countByAgeBand(members.map((fact) => fact.birthDate), ageDateForClubYear(clubYear)) };
  });
  const rows: MembershipClub[] = clubs.map((club) => {
    const own = scoped.filter((fact) => fact.clubId === club.id);
    const perYear = Object.fromEntries(clubYears.map((clubYear) => [clubYear, own.filter((fact) => fact.clubYear === clubYear).length]));
    let ageGroups: Record<string, number> | null = null;
    if (!ageLocked && current) {
      const rowsNow = countByAgeBand(own.filter((fact) => fact.clubYear === current).map((fact) => fact.birthDate), ageDateForClubYear(current));
      ageGroups = Object.fromEntries(AGE_GROUP_COLUMNS.map((column) => [column.key, rowsNow.find((row) => row.key === column.key)?.value ?? 0]));
    }
    return { id: club.id, name: club.name, total: current ? perYear[current] ?? 0 : 0, ageGroups, years: perYear };
  });
  rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { years, clubs: rows, ageLocked };
}

/** The club year and the ones before it, newest first. */
export function membershipClubYears(currentClubYear: string, count = MEMBERSHIP_YEARS): string[] {
  const start = Number(currentClubYear.slice(0, 4));
  return Array.from({ length: count }, (_, back) => `${start - back}-${String((start - back + 1) % 100).padStart(2, "0")}`);
}

// ---------------------------------------------------------------------------
// Honors

/** One honor entry as read: what is needed to tell whether the person's current status is "completed", and when. */
export type HonorFact = { personId: string; honorId: string; status: string; completionDate: string; clubId: string };

/**
 * The honors currently completed that an in-scope club recorded, one per person and honor, as club and date. `entries` are
 * non-voided entries, newest first: the first one seen for a person and honor is the current status whichever club recorded
 * it, so an honor reopened later is not counted. The same rule as the club's year-end report. Counts only; the person and
 * honor ids are used to tell entries apart and are not returned.
 */
export function currentCompletedHonors(entries: readonly HonorFact[], clubIds: ReadonlySet<string>): Array<{ clubId: string; date: string }> {
  const seen = new Set<string>();
  const completed: Array<{ clubId: string; date: string }> = [];
  for (const entry of entries) {
    const key = `${entry.personId}:${entry.honorId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (entry.status === "COMPLETED" && entry.completionDate && clubIds.has(entry.clubId)) completed.push({ clubId: entry.clubId, date: entry.completionDate });
  }
  return completed;
}

export type HonorsEarned = { total: number; months: CompletionMonth[]; clubs: Array<{ id: string; name: string; count: number }> };

/** Honors earned inside `range` (YYYY-MM-DD, inclusive): by month, and for each club (every club, a club with none shows 0). */
export function buildHonors(clubs: readonly AreaClub[], completed: ReadonlyArray<{ clubId: string; date: string }>, range: { from: string; to: string }): HonorsEarned {
  const inRange = completed.filter((entry) => entry.date >= range.from && entry.date <= range.to);
  return {
    total: inRange.length,
    months: completionsByMonth(inRange.map((entry) => entry.date), range),
    clubs: clubs
      .map((club) => ({ id: club.id, name: club.name, count: inRange.filter((entry) => entry.clubId === club.id).length }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
  };
}

// ---------------------------------------------------------------------------
// Events

/** One club's registration on an event: how many people it registered and how many of them are checked in. */
export type EventFact = { eventId: string; eventName: string; startsOn: string; clubId: string; registered: number; checkedIn: number };
export type EventTotals = { id: string; name: string; startsOn: string; clubs: number; registered: number; checkedIn: number };

/** Totals for each event, newest first, at most `EVENTS_SHOWN`. A club counts once for an event however many teams it sent. */
export function buildEventTotals(facts: readonly EventFact[], limit = EVENTS_SHOWN): EventTotals[] {
  const byEvent = new Map<string, EventTotals & { clubIds: Set<string> }>();
  for (const fact of facts) {
    const entry = byEvent.get(fact.eventId) ?? { id: fact.eventId, name: fact.eventName, startsOn: fact.startsOn, clubs: 0, registered: 0, checkedIn: 0, clubIds: new Set<string>() };
    entry.clubIds.add(fact.clubId);
    entry.registered += fact.registered;
    entry.checkedIn += fact.checkedIn;
    byEvent.set(fact.eventId, entry);
  }
  return [...byEvent.values()]
    .map(({ clubIds, ...entry }) => ({ ...entry, clubs: clubIds.size }))
    .sort((a, b) => b.startsOn.localeCompare(a.startsOn) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// Words for the charts

const people = (count: number) => `${count} ${count === 1 ? "person" : "people"}`;

export function summarizeMembership(years: readonly MembershipYear[]): string {
  const oldestFirst = [...years].reverse();
  return `Active people on rosters in your clubs, by club year (a person on two clubs counts once): ${oldestFirst.map((year) => `${year.clubYear}, ${people(year.total)}`).join("; ")}.`;
}

export function summarizeAgeGroups(year: MembershipYear): string {
  if (!year.ageGroups) return `Age groups for ${year.clubYear} are not available.`;
  if (year.ageGroups.length === 0) return `Nobody is on the roster for ${year.clubYear}.`;
  return `${people(year.total)} on the roster for ${year.clubYear}, by age group on September 1: ${year.ageGroups.map((row) => `${row.label} ${row.value}`).join(", ")}.`;
}

export function summarizeHonors(honors: HonorsEarned): string {
  if (honors.total === 0) return "Honors earned in the last 12 months: none recorded.";
  return `Honors earned in the last 12 months, ${honors.total} in all, by month: ${honors.months.map((month) => `${month.label} ${month.count}`).join(", ")}.`;
}

export function summarizeEvents(events: readonly EventTotals[]): string {
  if (events.length === 0) return "No events in the last 12 months had a registration from these clubs.";
  return `People registered by these clubs, by event: ${events.map((event) => `${event.name}, ${event.registered}`).join("; ")}.`;
}
