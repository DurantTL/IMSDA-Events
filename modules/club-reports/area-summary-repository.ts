import "server-only";

import { eventOffersClubKind } from "@/modules/organizations/club-kind";
import { getPrisma } from "@/lib/prisma";
import { loadReplacedFrom, loadSubmittedAdventurerMonths } from "@/modules/adventurer-reports/coverage";
import { clubsComplianceReminderCounts } from "@/modules/background-checks/repository";
import {
  registrationStatusFor,
  summarizeClub,
  type AreaClubSummary,
  type AreaEventClubRow,
} from "@/modules/club-reports/area-summary-domain";
import { clubJoinSelect, clubJoinedOn } from "@/modules/club-reports/domain";
import { loadClubEventPoints } from "@/modules/event-points/awards";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import { directorGrantIsActive } from "@/modules/organizations/director-grants-domain";

/**
 * Every active club's report summary for a club year: read-only, counts and
 * points only. Sterling Volunteers shows the same counts-only reminder figures a
 * coordinator already sees on a club (#479), never a name or note. Director
 * names are the club's current Director role holders. `kinds` is the ministries to include (#843): an Area Coordinator
 * passes their own scope; conference staff pages leave it out and see every ministry.
 */
export async function getAreaClubsSummary(
  clubYear: string,
  now = new Date(),
  options: { backgroundChecks?: boolean; kinds: readonly ClubKindValue[] },
): Promise<AreaClubSummary[]> {
  const withChecks = options.backgroundChecks !== false;
  const prisma = getPrisma();
  const clubs = await prisma.organization.findMany({
    where: areaClubWhere(options.kinds),
    orderBy: { name: "asc" },
    select: { id: true, name: true, clubKind: true, city: true, parentOrganization: { select: { name: true, city: true } }, ...clubJoinSelect },
  });
  const clubIds = clubs.map((club) => club.id);
  const [reports, standings, rosterGroups, adultGroups, grants, eventPoints] = await Promise.all([
    prisma.clubMonthlyReport.findMany({
      where: { clubYear, organizationId: { in: clubIds } },
      select: { organizationId: true, reportMonth: true, status: true, totalPoints: true, onTimePoints: true, reviewedAt: true },
    }),
    prisma.clubYearStanding.findMany({ where: { clubYear }, select: { organizationId: true, registrationOnTime: true } }),
    prisma.clubRosterMember.groupBy({
      by: ["organizationId"],
      where: { clubYear, status: "ACTIVE", organizationId: { in: clubIds } },
      _count: { _all: true },
    }),
    // Adults and staff by roster type only (Adult or Staff); the age rule the Sterling Volunteers candidates add is not applied here (#1186). A count, never names.
    prisma.clubRosterMember.groupBy({
      by: ["organizationId"],
      where: { clubYear, status: "ACTIVE", attendeeType: { in: ["ADULT", "STAFF"] }, organizationId: { in: clubIds } },
      _count: { _all: true },
    }),
    prisma.clubDirectorGrant.findMany({
      where: {
        organizationId: { in: clubIds },
        role: "DIRECTOR",
        revokedAt: null,
        effectiveFrom: { lte: now },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      },
      orderBy: { attendeeAccount: { displayName: "asc" } },
      select: { organizationId: true, effectiveFrom: true, effectiveTo: true, revokedAt: true, attendeeAccount: { select: { displayName: true } } },
    }),
    // Attendance points applied for events in this club year (#1677): counts by club, with the event as the reason.
    loadClubEventPoints(clubYear, clubIds),
  ]);
  // Counts only, in one batched query; skipped by callers that don't show them.
  const checks = withChecks ? await clubsComplianceReminderCounts(clubIds, clubYear) : new Map();
  const onTime = new Map(standings.map((standing) => [standing.organizationId, standing.registrationOnTime]));
  const roster = new Map(rosterGroups.map((group) => [group.organizationId, group._count._all]));
  const adults = new Map(adultGroups.map((group) => [group.organizationId, group._count._all]));
  const replacedFrom = await loadReplacedFrom(clubs);
  const adventurerSubmitted = await loadSubmittedAdventurerMonths(replacedFrom, clubYear);
  return clubs.map((club) =>
    summarizeClub({
      id: club.id,
      name: club.name,
      church: club.parentOrganization?.name ?? "",
      // The club's own city, else its church's, as the club list search has always matched (#1551).
      city: club.city ?? club.parentOrganization?.city ?? null,
      directors: grants
        .filter((grant) => grant.organizationId === club.id && directorGrantIsActive(grant, now))
        .map((grant) => grant.attendeeAccount.displayName),
      rosterSize: roster.get(club.id) ?? 0,
      adultCount: adults.get(club.id) ?? 0,
      registrationOnTime: onTime.get(club.id) ?? false,
      joinedOn: clubJoinedOn(club),
      replacedFrom: replacedFrom.get(club.id) ?? null,
      adventurerSubmitted: adventurerSubmitted.get(club.id),
      backgroundChecks: checks.get(club.id) ?? { missing: 0, notInCompliance: 0, expiringSoon: 0 },
      reports: reports.filter((report) => report.organizationId === club.id),
      attendancePoints: eventPoints.get(club.id),
    }, clubYear, now));
}

export type AreaClubEvent = {
  id: string;
  name: string;
  startsAt: string;
  /** The event's own time zone, so its date shows as that day there (#1406: start times are no longer noon UTC). */
  timezone: string;
  clubs: AreaEventClubRow[];
};

/** Club-audience events that fall inside the club year (Sept 1 to before the next Sept 1), with each active club's registration status and headcount. */
export async function listAreaClubEvents(clubYear: string, options: { kinds: readonly ClubKindValue[] }): Promise<AreaClubEvent[]> {
  const prisma = getPrisma();
  const yearStart = new Date(`${clubYear.slice(0, 4)}-09-01T00:00:00Z`);
  const yearEnd = new Date(`${Number(clubYear.slice(0, 4)) + 1}-09-01T00:00:00Z`);
  const [clubs, events] = await Promise.all([
    prisma.organization.findMany({ where: areaClubWhere(options.kinds), orderBy: { name: "asc" }, select: { id: true, name: true, clubKind: true } }),
    prisma.event.findMany({
      where: { isPublished: true, audience: "CLUB", endsAt: { gte: yearStart }, startsAt: { lt: yearEnd } },
      orderBy: { startsAt: "asc" },
      select: {
        id: true,
        name: true,
        startsAt: true,
        timezone: true,
        clubKinds: true,
        clubRegistrations: {
          select: { organizationId: true, registration: { select: { status: true, _count: { select: { attendees: { where: { countsForEvent: true } } } } } } },
        },
        clubRegistrationDrafts: { select: { organizationId: true } },
      },
    }),
  ]);
  return events.map((event) => {
    // A club may have several registrations (#809, teams): it shows as registered when any is, with the people across the
    // registered ones; otherwise it shows the first one's status, exactly as a club with one registration always did.
    const registrations = new Map<string, { status: (typeof event.clubRegistrations)[number]["registration"]["status"]; _count: { attendees: number } }>();
    const byClub = Map.groupBy(event.clubRegistrations, (entry) => entry.organizationId);
    for (const [organizationId, entries] of byClub) {
      const registered = entries.filter((entry) => registrationStatusFor(entry.registration.status) === "REGISTERED");
      const counted = registered.length > 0 ? registered : entries.slice(0, 1);
      registrations.set(organizationId, {
        status: counted[0]!.registration.status,
        _count: { attendees: counted.reduce((sum, entry) => sum + entry.registration._count.attendees, 0) },
      });
    }
    const drafts = new Set(event.clubRegistrationDrafts.map((draft) => draft.organizationId));
    return {
      id: event.id,
      name: event.name,
      startsAt: event.startsAt.toISOString(),
      timezone: event.timezone,
      // A club of the kind this event is not for (#1517) is not "not registered": it is left out unless it did register.
      clubs: clubs.filter((club) => registrations.has(club.id) || eventOffersClubKind(event.clubKinds, club.clubKind)).map((club) => {
        const registration = registrations.get(club.id);
        const status = registration ? registrationStatusFor(registration.status) : drafts.has(club.id) ? "DRAFT" : "NOT_REGISTERED";
        return {
          organizationId: club.id,
          name: club.name,
          status,
          headcount: registration ? registration._count.attendees : null,
        } satisfies AreaEventClubRow;
      }),
    };
  });
}
