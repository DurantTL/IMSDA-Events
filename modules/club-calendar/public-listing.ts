import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { addDays } from "@/modules/calendar/domain";
import { CLUB_CALENDAR_FEATURE_KEY, conferenceToday, timeRangeLabel } from "@/modules/club-calendar/domain";
import { conferenceLocalToUtc } from "@/modules/club-calendar/local-time";
import { guardWrite, type ClubCalendarActor } from "@/modules/club-calendar/repository";
import { conferenceClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * A club's meetings on the public club finder (#1999). Off until the club's director or deputy turns it on. Anyone on the
 * internet sees what is returned here, so the read selects only a meeting's title, date and times: never a location, notes,
 * an outing, a deadline, a conference event or anything about a person. The club must, at the moment of reading, have the
 * switch on, have the club calendar on and be listed on the finder; switching any of them off takes the meetings down.
 */

export const PUBLIC_MEETING_DAYS_AHEAD = 60;
export const PUBLIC_MEETING_MAX = 6;

/** One meeting as the public sees it. Dates and times are conference-local, like the rest of the club calendar. */
export type PublicClubMeeting = { title: string; date: string; timeLabel: string };

/**
 * Upcoming meetings for each of these clubs that shows them, soonest first. A club with none has no entry. Today's meeting
 * drops off once its end time (its start time when it has no end) has passed in conference time; one with no time stays
 * all day.
 */
export async function listPublicClubMeetings(organizationIds: readonly string[], now = new Date()): Promise<Map<string, PublicClubMeeting[]>> {
  const result = new Map<string, PublicClubMeeting[]>();
  if (organizationIds.length === 0) return result;
  const prisma = getPrisma();
  const showing = await prisma.organization.findMany({
    where: {
      ...conferenceClubWhere(),
      id: { in: [...organizationIds] },
      clubProfile: { listPublicly: true },
      parentOrganization: { isActive: true },
      clubCalendarPublicListing: { enabled: true },
      clubOptionalFeatures: { some: { featureKey: CLUB_CALENDAR_FEATURE_KEY } },
    },
    select: { id: true },
  });
  if (showing.length === 0) return result;
  const today = conferenceToday(now);
  const rows = await prisma.clubCalendarItem.findMany({
    where: {
      organizationId: { in: showing.map((club) => club.id) },
      kind: "MEETING",
      date: { gte: today, lte: addDays(today, PUBLIC_MEETING_DAYS_AHEAD) },
    },
    select: { organizationId: true, title: true, date: true, startTime: true, endTime: true },
  });
  // Times are HH:MM text, so they sort as text; a meeting with no time comes first on its day.
  rows.sort((a, b) => a.date.localeCompare(b.date) || (a.startTime ?? "").localeCompare(b.startTime ?? "") || a.title.localeCompare(b.title));
  for (const row of rows) {
    const over = row.endTime ?? row.startTime;
    if (row.date === today && over && conferenceLocalToUtc(row.date, over) <= now) continue;
    const meetings = result.get(row.organizationId) ?? [];
    if (meetings.length >= PUBLIC_MEETING_MAX) continue;
    meetings.push({ title: row.title, date: row.date, timeLabel: timeRangeLabel(row.startTime, row.endTime) });
    result.set(row.organizationId, meetings);
  }
  return result;
}

export type PublicListingView = {
  enabled: boolean;
  /** Whether the club is on the finder at all; the switch shows nothing until it is. */
  listedOnFinder: boolean;
};

/** For the director's and deputy's switch on the club calendar page. */
export async function readPublicListing(organizationId: string): Promise<PublicListingView> {
  const prisma = getPrisma();
  const [row, profile] = await Promise.all([
    prisma.clubCalendarPublicListing.findUnique({ where: { organizationId }, select: { enabled: true } }),
    prisma.clubProfile.findUnique({ where: { organizationId }, select: { listPublicly: true } }),
  ]);
  return { enabled: row?.enabled === true, listedOnFinder: profile?.listPublicly === true };
}

/** Director and deputy only, and only while the calendar is on. Audited only when it changes, with ids only. */
export async function setClubCalendarPublicListing(
  organizationId: string,
  enabled: boolean,
  capabilities: Pick<ClubCapabilities, "editProfile">,
  actor: ClubCalendarActor,
): Promise<{ enabled: boolean }> {
  return getPrisma().$transaction(async (tx) => {
    await guardWrite(tx, organizationId, capabilities);
    const current = await tx.clubCalendarPublicListing.findUnique({ where: { organizationId }, select: { enabled: true } });
    if ((current?.enabled === true) === enabled) return { enabled };
    const who = "accountId" in actor
      ? { updatedByAccountId: actor.accountId, updatedByUserId: null }
      : { updatedByAccountId: null, updatedByUserId: actor.userId };
    await tx.clubCalendarPublicListing.upsert({
      where: { organizationId },
      update: { enabled, ...who },
      create: { organizationId, enabled, ...who },
    });
    await writeAuditLog({
      ...("accountId" in actor ? {} : { actorUserId: actor.userId }),
      action: enabled ? "CLUB_CALENDAR_PUBLIC_LISTING_TURNED_ON" : "CLUB_CALENDAR_PUBLIC_LISTING_TURNED_OFF",
      entityType: "ClubCalendarPublicListing",
      entityId: organizationId,
      summary: enabled ? "Turned on showing club meetings on the public club finder." : "Turned off showing club meetings on the public club finder.",
      metadata: {
        organizationId,
        ...("accountId" in actor
          ? { actorAttendeeAccountId: actor.accountId }
          : { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) }),
      },
    }, tx);
    return { enabled };
  });
}
