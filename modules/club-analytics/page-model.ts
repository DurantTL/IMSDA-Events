import "server-only";

import { calendarDateIn } from "@/modules/calendar/domain";
import {
  activeClubsByMonth,
  clubActivityRows,
  clubYearsToShow,
  itemsByMonth,
  lastTwelveMonths,
  moduleUsage,
  recordsByClubYear,
  recordsByMonth,
  ACTIVE_WINDOW_DAYS,
} from "@/modules/club-analytics/domain";
import { loadClubUsage } from "@/modules/club-analytics/repository";
import { resolveAreaClubYear } from "@/modules/club-reports/area-export";

export const CLUB_ANALYTICS_PATH = "/admin/analytics/clubs";

/** Everything the Club portal usage page shows, worked out once (#1560). Counts and club names only. */
export async function buildClubAnalytics(now: Date, clubYear: string) {
  const years = clubYearsToShow(clubYear, resolveAreaClubYear(undefined, now));
  const data = await loadClubUsage(now, years);
  const months = lastTwelveMonths(now);
  const clubIds = new Set(data.clubs.map((club) => club.id));
  const activity = clubActivityRows(data.clubs, data.signals.filter((signal) => clubIds.has(signal.clubId)), now);
  const cutoff = calendarDateIn(new Date(now.getTime() - ACTIVE_WINDOW_DAYS * 24 * 60 * 60 * 1000));
  return {
    clubYear,
    totals: {
      clubs: data.clubs.length,
      activeLast90: activity.filter((club) => club.lastActivityOn !== null && club.lastActivityOn > cutoff).length,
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
