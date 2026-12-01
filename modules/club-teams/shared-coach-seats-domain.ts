/**
 * A coach on several teams of one club counts once per event (#2080). Pure rules: no database, no clock.
 *
 * The person counts and pays once, on the team registered first. Their row on a later team stays on that team's roster and
 * printed form but adds no seat, no charge and no check-in entry (`RegistrationAttendee.countsForEvent` false).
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
};

/** Earliest registration first; the registration id breaks a tie so the choice is always the same. */
function earlier(a: SharedCoachRow, b: SharedCoachRow) {
  const byTime = a.submittedAt.getTime() - b.submittedAt.getTime();
  if (byTime !== 0) return byTime;
  return a.registrationId < b.registrationId ? -1 : a.registrationId > b.registrationId ? 1 : a.rowId < b.rowId ? -1 : a.rowId > b.rowId ? 1 : 0;
}

/**
 * Which rows count for the event, given the rows of one club's active (submitted or confirmed) registrations for one event.
 * A row that is not a coach's always counts. For each coach: when exactly one of their rows counts it keeps counting (a later
 * save never moves a seat that is already settled); when none counts, the row on the earliest-submitted registration counts;
 * when several count, only the earliest-submitted of those keeps counting. Returns every row's decided flag, by row id.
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
    const counted = ordered.filter((row) => row.countsForEvent);
    const keep = counted.length >= 1 ? counted[0]! : ordered[0]!;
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
