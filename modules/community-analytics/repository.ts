import "server-only";

import { getPrisma } from "@/lib/prisma";
import { loadReplacedFrom } from "@/modules/adventurer-reports/coverage";
import { clubJoinSelect, clubJoinedOn } from "@/modules/club-reports/domain";
import { normalizeClubKind } from "@/modules/organizations/club-kind";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { zonedLocalToDate } from "@/modules/events/content-countdown";
import { previousClubYear, type CommunityClub, type YearInput } from "@/modules/community-analytics/domain";

/**
 * Community health reads (#1560, ADR 0022). Conference staff only: the caller (the page) has already checked the role, and
 * nothing here narrows by area. Clubs are the conference's own: visiting clubs of one event are left out, and a club that has
 * since closed still counts for the years it was registered. Counts, club kinds and districts only; no person is read
 * (roster rows are grouped and counted by the database, never loaded).
 */

/** How many club years the year-by-year table shows, the selected year last. */
export const COMMUNITY_YEARS = 4;

const CONFERENCE_CLUBS = { type: "CLUB", guestEventId: null } as const;

async function loadYear(clubYear: string): Promise<YearInput> {
  const prisma = getPrisma();
  // September 1 to August 31 is the conference's own calendar: the year runs from Central midnight to Central midnight.
  const yearStart = zonedLocalToDate(`${clubYear.slice(0, 4)}-09-01T00:00`, CONFERENCE_TIME_ZONE)!;
  const yearEnd = zonedLocalToDate(`${Number(clubYear.slice(0, 4)) + 1}-09-01T00:00`, CONFERENCE_TIME_ZONE)!;
  const roster = await prisma.clubRosterMember.groupBy({
    by: ["organizationId", "attendeeType"],
    where: { clubYear, status: "ACTIVE", organization: CONFERENCE_CLUBS },
    _count: { _all: true },
  });
  const ids = [...new Set(roster.map((row) => row.organizationId))];
  const [organizations, reports, registrations] = await Promise.all([
    prisma.organization.findMany({ where: { id: { in: ids }, ...CONFERENCE_CLUBS }, select: { id: true, clubKind: true, district: true, ...clubJoinSelect } }),
    prisma.clubMonthlyReport.findMany({
      where: { clubYear, organizationId: { in: ids } },
      select: { organizationId: true, reportMonth: true, status: true, firstSubmittedAt: true },
    }),
    // The same club events and the same "registered" statuses the Area Coordinator's Club events view uses.
    prisma.clubEventRegistration.findMany({
      where: {
        organizationId: { in: ids },
        event: { isPublished: true, audience: "CLUB", startsAt: { gte: yearStart, lt: yearEnd } },
        registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } },
      },
      select: { organizationId: true },
    }),
  ]);
  const replacedFrom = await loadReplacedFrom(organizations);
  const clubs: CommunityClub[] = organizations.map((club) => ({ id: club.id, kind: normalizeClubKind(club.clubKind), district: club.district, joinedOn: clubJoinedOn(club), ...(replacedFrom.has(club.id) ? { replacedFrom: replacedFrom.get(club.id)! } : {}) }));
  return {
    clubYear,
    clubs,
    roster: roster.map((row) => ({ organizationId: row.organizationId, attendeeType: row.attendeeType, count: row._count._all })),
    reports,
    eventRegistrations: registrations,
  };
}

export type CommunityData = {
  selected: YearInput;
  /** The year before the selected one, always read (it is also the last-but-one entry of `years`). */
  previous: YearInput;
  /** The selected year and the years before it, oldest first. */
  years: YearInput[];
};

/** The selected club year and the years before it. */
export async function getCommunityData(clubYear: string): Promise<CommunityData> {
  const list = Array.from({ length: COMMUNITY_YEARS }, (_, index) => previousClubYear(clubYear, COMMUNITY_YEARS - 1 - index));
  // One year after the other: each is a handful of grouped reads, and four at once would crowd the connection pool.
  const years: YearInput[] = [];
  for (const year of list) years.push(await loadYear(year));
  return { selected: years[years.length - 1]!, previous: years[years.length - 2]!, years };
}
