import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { lastMonths } from "@/modules/area-analytics/domain";
import { calendarDateIn } from "@/modules/calendar/domain";
import { conferenceToday } from "@/modules/club-roster-charts/domain";
import { openBirthDateOrLocked } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { effectiveLifecycleState } from "@/modules/events/lifecycle-state";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import {
  buildEventTotals,
  buildHonors,
  buildMembership,
  currentCompletedHonors,
  membershipClubYears,
  type EventFact,
  type EventTotals,
  type HonorFact,
  type HonorsEarned,
  type MemberFact,
  type Membership,
  type Section,
} from "@/modules/area-membership/domain";

/**
 * Area membership, honors and event numbers (#2268). Every read starts from `areaClubWhere(kinds)`, the one rule for "the
 * clubs this viewer may see": a coordinator passes their own ministries (from their grant, on every request) and staff pass
 * every ministry. Another ministry's clubs are therefore never read. An empty `kinds` answers empty without reading.
 * Counts and club and event names only: birth dates are opened here only to place a person in an age group and never leave
 * this file, and no person, note or amount is selected. Each section is read on its own, so one that fails says
 * "unavailable" (never zero) while the others still show.
 */

export type AreaMembershipData = {
  clubYear: string;
  clubsInArea: number;
  membership: Section<Membership>;
  honors: Section<HonorsEarned & { fromMonth: string; toMonth: string }>;
  events: Section<EventTotals[]>;
};

const unavailable = { status: "unavailable" } as const;

async function section<T>(what: string, read: () => Promise<T>): Promise<Section<T>> {
  try {
    return { status: "ready", data: await read() };
  } catch (error) {
    // Logged without club or person data.
    logError(`Area numbers: ${what} read failed`, error);
    return unavailable;
  }
}

export async function getAreaMembership(kinds: readonly ClubKindValue[], now = new Date()): Promise<AreaMembershipData> {
  const clubYear = clubYearFor(now);
  if (kinds.length === 0) {
    return { clubYear, clubsInArea: 0, membership: { status: "ready", data: buildMembership([], [], membershipClubYears(clubYear), false) }, honors: { status: "ready", data: honorsFor([], [], now) }, events: { status: "ready", data: [] } };
  }
  const prisma = getPrisma();
  // The club list is what every other read is scoped to, so when it fails the whole thing fails (the caller says unavailable).
  const orgs = await prisma.organization.findMany({ where: areaClubWhere(kinds), select: { id: true, name: true } });
  const clubs = orgs.map((org) => ({ id: org.id, name: org.name }));
  const clubIds = clubs.map((club) => club.id);
  const [membership, honors, events] = await Promise.all([
    section("membership", () => readMembership(clubs, clubIds, clubYear)),
    section("honors", () => readHonors(clubs, clubIds, now)),
    section("events", () => readEvents(clubIds, now)),
  ]);
  return { clubYear, clubsInArea: clubs.length, membership, honors, events };
}

async function readMembership(clubs: Array<{ id: string; name: string }>, clubIds: string[], clubYear: string): Promise<Membership> {
  const years = membershipClubYears(clubYear);
  const rows = await getPrisma().clubRosterMember.findMany({
    where: { organizationId: { in: clubIds }, clubYear: { in: years }, status: "ACTIVE" },
    select: { id: true, personId: true, organizationId: true, clubYear: true, sealedBirthDate: true },
  });
  let ageLocked = false;
  const facts: MemberFact[] = rows.map((row) => {
    let birthDate: string | null = null;
    if (row.sealedBirthDate) {
      const opened = openBirthDateOrLocked(row.sealedBirthDate);
      if (opened.locked) ageLocked = true;
      else birthDate = opened.birthDate;
    }
    return { clubId: row.organizationId, clubYear: row.clubYear, birthDate, personKey: row.personId ?? `row:${row.id}` };
  });
  return buildMembership(clubs, facts, years, ageLocked);
}

function honorsFor(clubs: Array<{ id: string; name: string }>, completed: ReturnType<typeof currentCompletedHonors>, now: Date) {
  const months = lastMonths(now, 12);
  const range = { from: `${months[0]}-01`, to: conferenceToday(now) };
  return { ...buildHonors(clubs, completed, range), fromMonth: months[0]!, toMonth: months[months.length - 1]! };
}

async function readHonors(clubs: Array<{ id: string; name: string }>, clubIds: string[], now: Date) {
  const prisma = getPrisma();
  const from = `${lastMonths(now, 12)[0]}-01`;
  const recorded = await prisma.memberHonorEntry.findMany({
    where: { organizationId: { in: clubIds }, status: "COMPLETED", void: null, completionDate: { gte: from } },
    select: { personId: true, honorId: true },
  });
  if (recorded.length === 0) return honorsFor(clubs, [], now);
  // The person's current status for an honor is their latest entry, by any club, so a later reopening is seen.
  const entries = await prisma.memberHonorEntry.findMany({
    where: { personId: { in: [...new Set(recorded.map((row) => row.personId))] }, honorId: { in: [...new Set(recorded.map((row) => row.honorId))] }, void: null },
    orderBy: { seq: "desc" },
    select: { personId: true, honorId: true, status: true, completionDate: true, organizationId: true },
  });
  const facts: HonorFact[] = entries.map((entry) => ({ personId: entry.personId, honorId: entry.honorId, status: entry.status, completionDate: entry.completionDate, clubId: entry.organizationId }));
  return honorsFor(clubs, currentCompletedHonors(facts, new Set(clubIds)), now);
}

async function readEvents(clubIds: string[], now: Date): Promise<EventTotals[]> {
  const since = new Date(`${lastMonths(now, 12)[0]}-01T00:00:00Z`);
  since.setUTCDate(since.getUTCDate() - 1);
  const rows = await getPrisma().clubEventRegistration.findMany({
    where: {
      organizationId: { in: clubIds },
      registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } },
      // Real club events only, like the church summary: published and for clubs, never a billing container, and never a
      // draft or test event. An archived event keeps its numbers (archiving clears no registrations); its state is read
      // from the same rule the rest of the site uses.
      event: { startsAt: { gte: since, lte: now }, audience: "CLUB", isBillingContainer: false, OR: [{ isPublished: true }, { archivedAt: { not: null } }] },
    },
    select: {
      eventId: true,
      organizationId: true,
      event: { select: { name: true, startsAt: true, isPublished: true, archivedAt: true, lifecycleState: true } },
      registration: { select: { attendees: { where: { countsForEvent: true }, select: { checkIns: { where: { undoneAt: null }, select: { id: true } } } } } },
    },
  });
  const facts: EventFact[] = rows
    .filter((row) => !["DRAFT", "TEST"].includes(effectiveLifecycleState({ lifecycleState: row.event.lifecycleState, isPublished: row.event.isPublished, archivedAt: row.event.archivedAt })))
    .map((row) => ({
      eventId: row.eventId,
      eventName: row.event.name,
      startsOn: calendarDateIn(row.event.startsAt),
      clubId: row.organizationId,
      registered: row.registration.attendees.length,
      checkedIn: row.registration.attendees.filter((attendee) => attendee.checkIns.length > 0).length,
    }));
  return buildEventTotals(facts);
}
