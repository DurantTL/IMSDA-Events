import "server-only";

import {
  activeClubsByMonth,
  CLUB_MODULES,
  clubActivityRows,
  clubYearsToShow,
  itemsByMonth,
  lastTwelveMonths,
  moduleUsage,
  recordsByClubYear,
  recordsByMonth,
} from "@/modules/club-analytics/domain";
import { loadClubUsage, loadOwnClubUsage } from "@/modules/club-analytics/repository";
import { resolveAreaClubYear } from "@/modules/club-reports/area-export";

export const CLUB_ANALYTICS_PATH = "/admin/analytics/clubs";

/** Everything the Club portal usage page shows, worked out once (#1560). Counts and club names only. */
export async function buildClubAnalytics(now: Date, clubYear: string) {
  const years = clubYearsToShow(clubYear, resolveAreaClubYear(undefined, now));
  const data = await loadClubUsage(now, years);
  const months = lastTwelveMonths(now);
  const clubIds = new Set(data.clubs.map((club) => club.id));
  const activity = clubActivityRows(data.clubs, data.signals.filter((signal) => clubIds.has(signal.clubId)), now);
  return {
    clubYear,
    totals: {
      clubs: data.clubs.length,
      activeLast90: activity.filter((club) => club.modulesLast90.length > 0).length,
      inactive12: activity.filter((club) => club.lastActivityOn === null).length,
    },
    activeByMonth: activeClubsByMonth(data.signals, months, clubIds),
    itemsByMonth: itemsByMonth(data.items, months, clubIds),
    moduleUsage: moduleUsage(data.signals, clubIds, now),
    clubs: activity,
    recordsByMonth: recordsByMonth(clubYear, data.clubs, data.records, now),
    recordsByYear: recordsByClubYear(years, data.clubs, data.records, now),
  };
}

/**
 * One club's own numbers (#1560), for that club's director and deputy. The same counting rules as the conference page, run
 * over a single club, so nothing about another club is read or shown. Counts and parts of the portal only: no member, no
 * family, no money amount and nothing the club typed. Returns null when the club is not an active club.
 */
export async function buildOwnClubAnalytics(organizationId: string, now: Date, clubYear: string) {
  const years = clubYearsToShow(clubYear, resolveAreaClubYear(undefined, now));
  const data = await loadOwnClubUsage(organizationId, now, years);
  if (!data) return null;
  const months = lastTwelveMonths(now);
  const clubIds = new Set(data.clubs.map((club) => club.id));
  const [activity] = clubActivityRows(data.clubs, data.signals, now);
  return {
    clubYear,
    lastActivityOn: activity?.lastActivityOn ?? null,
    partsUsedLast90: activity?.modulesLast90 ?? [],
    activeMonths: activeClubsByMonth(data.signals, months, clubIds).map((row) => ({ month: row.month, label: row.label, parts: CLUB_MODULES.filter((module) => row.byModule[module.key] > 0).map((module) => module.key) })),
    itemsByMonth: itemsByMonth(data.items, months, clubIds),
    // Per part: used in the last 90 days, and in the last 12 months (a club is one club, so these are yes/no).
    parts: moduleUsage(data.signals, clubIds, now).map((row) => ({ key: row.key, label: row.label, means: row.means, usedLast90: row.clubsLast90 > 0, usedLast12Months: row.clubsLast12Months > 0 })),
    recordsByMonth: recordsByMonth(clubYear, data.clubs, data.records, now),
    recordsByYear: recordsByClubYear(years, data.clubs, data.records, now),
  };
}
