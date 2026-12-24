import "server-only";

import { getPrisma } from "@/lib/prisma";
import { recordClubsAdministratorAccess, recordUnionAdministratorAccess, recordYouthAdministratorAccess } from "@/lib/clubs-administrator-access-record";
import { hasActiveClubsAdministratorGrant, hasActiveYouthAdministratorGrant, isCampHeritageEvent } from "@/modules/access/club-event-access";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { attendeeSearchWhere, hasAttendeeSearchAccess, rolesThatViewPeople, type AttendeeAccess } from "@/modules/staff-search/service";
import { staffPeopleHref } from "@/modules/staff-search/domain";

/**
 * Opening an attendee from the header search (#2106). The result's link comes here: the viewer's access is read again, the
 * attendee is looked up under the same filter the search used (so a row outside it is the same as no row), one audit entry is
 * written for every open (who, which attendee, which event and registration; never the words searched), and the caller
 * redirects to the event's People page with the registration selected. Null means "not found". The People page keeps its own
 * authorization. A request that did not come from this site (`sameOrigin: false`) writes no entry and goes to the event's
 * People page without the registration.
 */
export async function openAttendeeFromSearch(user: { id: string; globalRole?: string | null }, attendeeId: string, options: { sameOrigin?: boolean } = {}): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(attendeeId)) return null;
  const systemAdmin = user.globalRole === "SYSTEM_ADMIN";
  const access: AttendeeAccess = { userId: user.id, systemAdmin, clubsAdministrator: systemAdmin ? false : await hasActiveClubsAdministratorGrant(user.id), youthAdministrator: systemAdmin ? false : await hasActiveYouthAdministratorGrant(user.id), unionAdministrator: systemAdmin ? false : await hasActiveUnionAdministratorGrant(user.id) };
  if (!(await hasAttendeeSearchAccess(access))) return null;
  // A link may open a cancelled registration too (the full results page can list them); the filter is otherwise the search's own.
  const attendee = await getPrisma().registrationAttendee.findFirst({
    where: { AND: [{ id: attendeeId }, attendeeSearchWhere(access, true)] },
    select: {
      id: true,
      eventId: true,
      registrationId: true,
      event: {
        select: {
          audience: true,
          location: true,
          mapSiteOrganization: { select: { name: true, type: true } },
          lodging: { select: { property: { select: { key: true } } } },
          // The viewer's own qualifying assignment, if any: without one the access came only from the Clubs Administrator role.
          memberships: {
            where: { userId: user.id, status: "ACTIVE", OR: [{ role: { in: rolesThatViewPeople } }, { permissions: { has: "VIEW_SENSITIVE_DATA" } }] },
            select: { id: true },
          },
        },
      },
    },
  });
  if (!attendee) return null;
  if (options.sameOrigin === false) return staffPeopleHref(attendee.eventId);
  // Access through the Clubs Administrator role alone is marked on the audit row, as for other club-event access.
  if (access.unionAdministrator && attendee.event.memberships.length === 0) recordUnionAdministratorAccess(user.id, attendee.eventId);
  else if (access.clubsAdministrator && attendee.event.audience === "CLUB" && attendee.event.memberships.length === 0) recordClubsAdministratorAccess(user.id, attendee.eventId);
  else if (access.youthAdministrator && isCampHeritageEvent(attendee.event) && attendee.event.memberships.length === 0) recordYouthAdministratorAccess(user.id, attendee.eventId);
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
