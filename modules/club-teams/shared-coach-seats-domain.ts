/**
 * A coach on several teams of one club counts once per event (#2080). Pure rules: no database, no clock.
 *
 * The person counts and pays once, on the team registered first, and a seat and charge a seated team holds never move to a
 * team that comes back or a row just added. Their other rows stay on those teams' rosters and printed forms but add no seat,
 * no charge and no check-in entry (`RegistrationAttendee.countsForEvent` false).
 */

export type SharedCoachRow = {
  rowId: string;
  personId: string;
  registrationId: string;
  /** When the row's registration was submitted (its creation time when it has none). */
  submittedAt: Date;
  /** Whether the row is a coach's. Only a coach may be on several teams of one club. */
  coach: boolean;
  countsForEvent: boolean;
  /**
   * The row has just joined the club's seated teams: its team was just promoted from the waitlist or reinstated, or the row
   * was just added or given to a new person. Its flag says nothing about where the seat is settled, so it gives way.
   */
  incoming?: boolean;
};

/** Earliest registration first; the registration id breaks a tie so the choice is always the same. */
function earlier(a: SharedCoachRow, b: SharedCoachRow) {
  const byTime = a.submittedAt.getTime() - b.submittedAt.getTime();
  if (byTime !== 0) return byTime;
  return a.registrationId < b.registrationId ? -1 : a.registrationId > b.registrationId ? 1 : a.rowId < b.rowId ? -1 : a.rowId > b.rowId ? 1 : 0;
}

/**
 * Which rows count for the event, given the rows of one club's seated (submitted or confirmed) registrations for one event.
 * A row that is not a coach's always counts. A coach's seat and charge, once held by a seated team, never move: when one of
 * their settled rows (not incoming) counts, it keeps counting and every other row of theirs does not (with several, the
 * earliest-submitted keeps it). A team that becomes seated by promotion or reinstatement, or a row just added, gives way to
 * that row. Only when no settled row counts does the row on the earliest-submitted seated team take the seat. Returns every
 * row's decided flag, by row id.
 */
export function decideSharedCoachSeats(rows: readonly SharedCoachRow[]): Map<string, boolean> {
  const decided = new Map<string, boolean>();
  const coachRowsByPerson = new Map<string, SharedCoachRow[]>();
  for (const row of rows) {
    if (!row.coach) {
      decided.set(row.rowId, true);
      continue;
    }
    const list = coachRowsByPerson.get(row.personId) ?? [];
    list.push(row);
    coachRowsByPerson.set(row.personId, list);
  }
  for (const personRows of coachRowsByPerson.values()) {
    const ordered = [...personRows].sort(earlier);
    const settled = ordered.find((row) => row.countsForEvent && !row.incoming);
    const keep = settled ?? ordered[0]!;
    for (const row of ordered) decided.set(row.rowId, row.rowId === keep.rowId);
  }
  return decided;
}

/** The rows whose flag changes, with the flag they change to. */
export function sharedCoachSeatChanges(rows: readonly SharedCoachRow[]): Array<{ row: SharedCoachRow; countsForEvent: boolean }> {
  const decided = decideSharedCoachSeats(rows);
  return rows
    .filter((row) => decided.get(row.rowId) !== row.countsForEvent)
    .map((row) => ({ row, countsForEvent: decided.get(row.rowId) === true }));
}

/** The note shown beside a coach's row on a later team's roster and printed form. */
export const COUNTED_WITH_ANOTHER_TEAM_NOTE = "Counted with another team (no charge)";
