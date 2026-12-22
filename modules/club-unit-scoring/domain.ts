/**
 * Optional unit scoring (#494), pure. A club switches unit scoring on in Club settings (feature `club-unit-scoring`, off by
 * default). The club's director and deputy then list what units are scored on (a name and the most points a unit can earn on
 * it per meeting), enter each unit's points for a meeting, and see unit totals and rankings for the club year. Everything stays
 * inside the club. A score is a number: nothing about a child, no note. There is no counselor login; the director and deputy
 * enter the scores.
 */

import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_UNIT_SCORING_FEATURE_KEY = "club-unit-scoring" as const;
export const CLUB_UNIT_SCORING_PATH = "unit-scoring";

export const SCORING_ITEM_NAME_MAX = 60;
export const SCORING_ITEM_POINTS_MAX = 100;
export const SCORING_ITEMS_PER_CLUB_MAX = 20;
/** Most scores one save can hold: a club's most units times most items. */
export const SCORING_ENTRIES_MAX = 30 * SCORING_ITEMS_PER_CLUB_MAX;

/** What the page offers to add with one click. The club may add any of them, or none, or its own. */
export const SCORING_SUGGESTIONS = [
  { name: "Attendance", points: 5 },
  { name: "Punctuality", points: 5 },
  { name: "Brought Bible", points: 5 },
] as const;

/** Who may manage unit scoring: the club's director and deputy, the same people who manage units and edit the club profile. */
export function canManageClubUnitScoring(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** Collapses runs of spaces and trims. */
export function normalizeScoringItemName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** The key two names are compared by: case and accents ignored. */
export function scoringItemNameKey(name: string): string {
  return normalizeScoringItemName(name).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function scoringItemNameTaken(name: string, others: ReadonlyArray<{ name: string }>): boolean {
  const key = scoringItemNameKey(name);
  return others.some((other) => scoringItemNameKey(other.name) === key);
}

/** The key of one cell of a meeting's grid. */
export const scoreKey = (unitId: string, itemId: string) => `${unitId}:${itemId}`;

export type ScoreRow = { unitId: string; itemId: string; meetingNoteId: string; points: number };
export type RankingRow = { unitId: string; name: string; total: number; meetings: number; rank: number };

/**
 * Unit totals over the scores given, best first. A unit's total is the sum of its points; `meetings` counts the meetings it
 * was scored at. Units with equal totals share a rank and the next rank is skipped (1, 1, 3); a unit with no scores is listed
 * with 0. Ties are listed by name so the order never shifts between loads.
 */
export function rankUnits(units: ReadonlyArray<{ id: string; name: string }>, scores: ReadonlyArray<ScoreRow>): RankingRow[] {
  const totals = new Map<string, { total: number; meetings: Set<string> }>();
  for (const score of scores) {
    const entry = totals.get(score.unitId) ?? { total: 0, meetings: new Set<string>() };
    entry.total += score.points;
    entry.meetings.add(score.meetingNoteId);
    totals.set(score.unitId, entry);
  }
  const rows = units
    .map((unit) => ({ unitId: unit.id, name: unit.name, total: totals.get(unit.id)?.total ?? 0, meetings: totals.get(unit.id)?.meetings.size ?? 0 }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name) || a.unitId.localeCompare(b.unitId));
  let previous: { total: number; rank: number } | null = null;
  return rows.map((row, index) => {
    const rank = previous && previous.total === row.total ? previous.rank : index + 1;
    previous = { total: row.total, rank };
    return { ...row, rank };
  });
}

/** The most a unit can earn at one meeting: every item's points added up. */
export function maxPointsPerMeeting(items: ReadonlyArray<{ points: number }>): number {
  return items.reduce((total, item) => total + item.points, 0);
}

export const scoringPlural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
