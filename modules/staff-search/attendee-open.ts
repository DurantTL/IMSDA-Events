import "server-only";

import { getPrisma } from "@/lib/prisma";
import { hasActiveClubsAdministratorGrant } from "@/modules/access/club-event-access";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { attendeeSearchWhere, hasAttendeeSearchAccess, type AttendeeAccess } from "@/modules/staff-search/service";
import { staffPeopleHref } from "@/modules/staff-search/domain";

/**
 * Opening an attendee from the header search (#2106). The result's link comes here: the viewer's access is read again, the
 * attendee is looked up under the same filter the search used (so a row outside it is the same as no row), one audit entry is
 * written for every open (who, which attendee, which event and registration; never the words searched), and the caller
 * redirects to the event's People page with the registration selected. Null means "not found". The People page keeps its own
 * authorization. A request that did not come from this site (`sameOrigin: false`) writes no entry and goes to the event's
 * People page without the registration.
 */
export async function openAttendeeFromSearch(user: { id: string; globalRole?: string | null }, attendeeId: string, now = new Date(), options: { sameOrigin?: boolean } = {}): Promise<string | null> {
  void now;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(attendeeId)) return null;
  const systemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const access: AttendeeAccess = { userId: user.id, systemAdmin, clubsAdministrator: systemAdmin ? false : await hasActiveClubsAdministratorGrant(user.id) };
  if (!(await hasAttendeeSearchAccess(access))) return null;
  // A link may open a cancelled registration too (the full results page can list them); the filter is otherwise the search's own.
  const attendee = await getPrisma().registrationAttendee.findFirst({
    where: { AND: [{ id: attendeeId }, attendeeSearchWhere(access, true)] },
    select: { id: true, eventId: true, registrationId: true },
  });
  if (!attendee) return null;
  if (options.sameOrigin === false) return staffPeopleHref(attendee.eventId);
  await writeAuditLog({
    actorUserId: user.id,
    eventId: attendee.eventId,
    action: "ATTENDEE_OPENED_FROM_SEARCH",
    entityType: "RegistrationAttendee",
    entityId: attendee.id,
    summary: "Opened an attendee's registration from the header search.",
    metadata: { eventId: attendee.eventId, registrationId: attendee.registrationId },
  });
  return staffPeopleHref(attendee.eventId, attendee.registrationId);
}
