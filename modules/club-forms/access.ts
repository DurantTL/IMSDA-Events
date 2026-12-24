import "server-only";

import { getPrisma } from "@/lib/prisma";
import { isActiveClubsAdministrator } from "@/modules/access/admin-roles";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";
import { AccessDeniedError, type AuthenticatedUser } from "@/modules/access/authorization";
import { hasEventEnded } from "@/modules/events/lifecycle";
import { getCurrentSession } from "@/modules/access/current-session";
import { requireRosterAccess, type ClubActor } from "@/modules/club-rosters/access";
import { isClubFormsRole, type ClubFormActor, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { areaCoordinatorMaySeeClub, currentAreaCoordinator, type AreaCoordinatorViewer } from "@/modules/organizations/area-coordinators";
import { actAsRoleMarks } from "@/modules/audit/act-as-actor-role";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";
import { eventAdminOpensClubFormAnswers } from "@/modules/access/union-copy";

/**
 * Turns the current session into a `ClubFormsViewer` (#610). This is the only
 * place a session becomes club-forms authority; the repositories then check
 * the viewer again.
 */

function actorFromClubActor(actor: ClubActor): ClubFormActor {
  return actor.kind === "ATTENDEE"
    ? { kind: "ATTENDEE", accountId: actor.accountId }
    : { kind: "STAFF_ACTING", userId: actor.userId, actAsId: actor.actAsId, ...actAsRoleMarks(actor) };
}

type OpenRosterAccess = Awaited<ReturnType<typeof requireRosterAccess>>;

/** The viewer for an already-open club (the club portal's own gate has passed). */
export function clubLeaderViewerFromAccess(access: OpenRosterAccess): Extract<ClubFormsViewer, { kind: "CLUB_LEADER" }> {
  if (!isClubFormsRole(access.club.role)) {
    throw new ClubFormError("FORBIDDEN", "Club forms are for the club's director and deputy.");
  }
  return {
    kind: "CLUB_LEADER",
    organizationId: access.club.organizationId,
    actor: actorFromClubActor(access.actor),
  };
}

/**
 * For API routes: the club's director or deputy, signed in with their own
 * account and past the roster's second step (these files hold birth dates and
 * health answers), or a system administrator acting as that director. Another
 * club is "not found"; a registrar or reporter is refused.
 */
export async function requireClubLeaderViewer(organizationId: string, now = new Date()) {
  const access = await requireRosterAccess(organizationId, now);
  return clubLeaderViewerFromAccess(access);
}

/** An Area Coordinator (their own account, or a system administrator or Clubs Administrator acting as one), or null. */
export async function resolveAreaCoordinatorViewer(): Promise<Extract<ClubFormsViewer, { kind: "AREA_COORDINATOR" }> | null> {
  const account = await currentAreaCoordinator();
  if (account) return { kind: "AREA_COORDINATOR", actor: { kind: "ATTENDEE", accountId: account.id } };
  const acting = await currentStaffActingContext();
  if (acting?.role === "AREA_COORDINATOR") {
    return { kind: "AREA_COORDINATOR", actor: { kind: "STAFF_ACTING", userId: acting.userId, actAsId: acting.actAsId, ...actAsRoleMarks(acting) } };
  }
  return null;
}

/**
 * An Area Coordinator viewer for one club (#843): null when nobody is viewing as a coordinator, or when the club is
 * outside the coordinator's ministries (a missing club answers the same way). Staff acting as a coordinator see every ministry.
 */
export async function resolveAreaCoordinatorViewerForClub(organizationId: string): Promise<Extract<ClubFormsViewer, { kind: "AREA_COORDINATOR" }> | null> {
  const viewer = await resolveAreaCoordinatorViewer();
  if (!viewer) return null;
  const scope: AreaCoordinatorViewer = viewer.actor.kind === "ATTENDEE"
    ? { kind: "ATTENDEE", accountId: viewer.actor.accountId }
    : { kind: "ACTING", actAsId: viewer.actor.actAsId };
  return (await areaCoordinatorMaySeeClub(scope, organizationId)) ? viewer : null;
}

/**
 * For the Area Coordinator's send-a-link route (#1221): an active Area Coordinator, or a system administrator acting
 * as one, or a 403. A removed or expired grant resolves to no viewer. A club outside the coordinator's ministries is
 * "not found" (#843); `viewerCanSendLinkForClub` then decides the rest.
 */
export async function requireAreaCoordinatorViewer(organizationId?: string) {
  const viewer = await resolveAreaCoordinatorViewer();
  if (!viewer) throw new AccessDeniedError("Area Coordinator access is required.", 403, "PERMISSION_DENIED");
  if (organizationId !== undefined && !(await resolveAreaCoordinatorViewerForClub(organizationId))) {
    throw new ClubFormError("CLUB_NOT_FOUND", "That club could not be found.");
  }
  return viewer;
}

/**
 * Conference staff for club forms (Caleb, 2026-09-29, extended 2026-10-26,
 * #1225): system administrators, Clubs Administrators (an active grant, held
 * across events), and Event Admins of an event that has not ended. Nobody
 * else, whatever other permissions they hold: not check-in, read-only,
 * communications, registration or finance roles, even with VIEW_SENSITIVE_DATA.
 * System administrators, Clubs Administrators (Caleb, 2026-10-26: they see what
 * a system administrator sees) and current Event Admins read the sensitive
 * answers (`sensitiveAnswers`). On a union's copy, and for anyone who has ever
 * held a Union Admin grant (#2365), an Event Admin assignment alone does not
 * (`eventAdminOpensAnswers`): only system administrators and people with their own
 * Clubs Administrator grant do. Someone who is a Clubs Administrator only through
 * the Union Admin role (`unionOnly`) reads neither the sensitive answers nor birth
 * dates. Only a system administrator or a Clubs Administrator reads birth dates
 * (`systemAdmin` / `clubsAdministrator`). The event model has no archived
 * state, so "current" is "has not ended" (`hasEventEnded`).
 */
export function staffClubFormsAccess(
  user: Pick<AuthenticatedUser, "globalRole">,
  memberships: ReadonlyArray<{
    role: string;
    event: { timezone: string; endsAt: Date };
  }>,
  now = new Date(),
  clubsAdministrator = false,
  unionOnly = false,
  eventAdminOpensAnswers = true,
): { isStaff: boolean; systemAdmin: boolean; clubsAdministrator: boolean; sensitiveAnswers: boolean } {
  if (user.globalRole === "SYSTEM_ADMIN") return { isStaff: true, systemAdmin: true, clubsAdministrator: false, sensitiveAnswers: true };
  const eventAdmin = memberships.some((membership) => membership.role === "EVENT_ADMIN" && !hasEventEnded(membership.event, now));
  return { isStaff: eventAdmin || clubsAdministrator, systemAdmin: false, clubsAdministrator, sensitiveAnswers: !unionOnly && ((eventAdmin && eventAdminOpensAnswers) || clubsAdministrator) };
}

/** Conference staff, or null for anyone else (including a signed-out visitor). */
export async function resolveStaffViewer(now = new Date()): Promise<Extract<ClubFormsViewer, { kind: "STAFF" }> | null> {
  const { user } = await getCurrentSession();
  if (!user) return null;
  const clubsAdministrator = user.globalRole === "SYSTEM_ADMIN" ? false : await isActiveClubsAdministrator(user.id);
  const memberships = user.globalRole === "SYSTEM_ADMIN"
    ? []
    : await getPrisma().eventMembership.findMany({
      where: { userId: user.id, status: "ACTIVE", role: "EVENT_ADMIN" },
      select: { role: true, event: { select: { timezone: true, endsAt: true } } },
    });
  const unionOnly = clubsAdministrator && (await isUnionOnlyClubsAdministrator(user.id));
  // Only asked when an assignment could matter: a system administrator has no memberships read here.
  const eventAdminOpensAnswers = memberships.length === 0 || (await eventAdminOpensClubFormAnswers(user.id));
  const access = staffClubFormsAccess(user, memberships, now, clubsAdministrator, unionOnly, eventAdminOpensAnswers);
  return access.isStaff
    ? { kind: "STAFF", userId: user.id, systemAdmin: access.systemAdmin, clubsAdministrator: access.clubsAdministrator, sensitiveAnswers: access.sensitiveAnswers, ...(unionOnly ? { viaUnionAdministrator: true as const } : {}) }
    : null;
}

/** For staff API routes: conference staff, or a 401 (signed out) / 403 (signed in, not staff). */
export async function requireStaffViewer() {
  const { user } = await getCurrentSession();
  if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
  const viewer = await resolveStaffViewer();
  if (!viewer) throw new AccessDeniedError("Conference staff access is required.", 403, "PERMISSION_DENIED");
  return viewer;
}

/** The signed-in system administrator, for the on/off page. Anyone else gets `null`. */
export async function resolveSystemAdmin() {
  const { user } = await getCurrentSession();
  return user && user.globalRole === "SYSTEM_ADMIN" ? user : null;
}
