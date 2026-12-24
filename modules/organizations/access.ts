import "server-only";

import {
  AccessDeniedError,
  requireAuthenticatedUser,
} from "@/modules/access/authorization";
import { isActiveClubsAdministrator, isActiveYouthAdministrator } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { getPrisma } from "@/lib/prisma";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";

export async function requireSystemAdministrator(
  deniedMessage = "System administrator access is required to manage clubs and churches.",
) {
  const user = requireAuthenticatedUser(await getCurrentSession());
  if (user.globalRole !== "SYSTEM_ADMIN") {
    throw new AccessDeniedError(
      deniedMessage,
      403,
      "PERMISSION_DENIED",
    );
  }
  return user;
}

/**
 * The one gate for the club admin routes and pages (#1225): reports, points, monthly and year-end records, club forms,
 * roster birth dates and new club applications. A system administrator, or an
 * active Clubs Administrator. Sterling Volunteers management is not part of it: system administrators only (Caleb, 2026-12-15). #1232 adds the club management actions (imports, invites, transfers, supplies, honors,
 * health-record import); the ones scoped to one organization use
 * `requireClubOrganizationAdministration` below. Never used for system or email settings, accounts or Team management; and not for events either: a Clubs Administrator
 * reaches club events (audience CLUB only) through the event permission lookup instead (#1643, `modules/access/club-event-access.ts`).
 * Caleb, 2026-10-26: within the club areas a Clubs Administrator sees what a system administrator sees, so the health
 * record, break-glass and guardian paths also admit an active Clubs Administrator (`isActiveClubsAdministrator`), each
 * keeping its own reasons and audit entries. The role switcher's cookie is never read here.
 */
export async function requireClubsAdministration(
  deniedMessage = "Clubs Administrator or system administrator access is required.",
) {
  const user = requireAuthenticatedUser(await getCurrentSession());
  if (user.globalRole === "SYSTEM_ADMIN") return user;
  if (await isActiveClubsAdministrator(user.id)) return user;
  throw new AccessDeniedError(deniedMessage, 403, "PERMISSION_DENIED");
}

type ClubAdministrationUser = { id: string; globalRole?: string | null };

/**
 * Whether this staff user may administer this one organization as a club (#1232): a system administrator for any
 * organization (as before), an active Clubs Administrator for a CLUB-type organization only. The organization type is
 * read from the database, never from the request; a missing organization is refused like a church.
 */
export async function canAdministerClubOrganization(user: ClubAdministrationUser, organizationId: string): Promise<boolean> {
  if (user.globalRole === "SYSTEM_ADMIN") return true;
  if (!(await isActiveClubsAdministrator(user.id))) return false;
  const organization = await getPrisma().organization.findUnique({ where: { id: organizationId }, select: { type: true } });
  return organization?.type === "CLUB";
}

/**
 * The one gate for routes that serve clubs and churches alike, for the club actions Caleb opened to a Clubs
 * Administrator on 2026-10-26 (#1232): director grants, act-as-director, the club profile, honors entries and the
 * import year move. A system administrator is admitted as before; an active Clubs Administrator only when the
 * organization is a club, so a church, school or the conference is refused on the same routes.
 */
export async function requireClubOrganizationAdministration(
  organizationId: string,
  deniedMessage = "Clubs Administrator or system administrator access is required for this club.",
) {
  const user = await requireClubsAdministration(deniedMessage);
  if (!(await canAdministerClubOrganization(user, organizationId))) {
    throw new AccessDeniedError("A Clubs Administrator can only do this for a club.", 403, "PERMISSION_DENIED");
  }
  return user;
}

/** The actor shape the act-as functions take: marks a Clubs Administrator, or a Union Admin (#2365), so the audit entry says so (#1232). */
export async function actAsActor(user: ClubAdministrationUser): Promise<{ id: string; viaClubsAdministrator?: true; viaUnionAdministrator?: true }> {
  if (user.globalRole === "SYSTEM_ADMIN") return { id: user.id };
  const unionOnly = await isUnionOnlyClubsAdministrator(user.id);
  return { id: user.id, viaClubsAdministrator: true, ...(unionOnly ? { viaUnionAdministrator: true as const } : {}) };
}

/**
 * The staff gate for the club export builders (#2267): a system administrator, an active Clubs Administrator or an
 * active Youth Admin. Returns the audit marks for the role (none for a system administrator), or null when the user
 * holds none of them. A Clubs Administrator who is also a Youth Admin is labelled a Clubs Administrator.
 */
export async function staffClubExportMarks(user: ClubAdministrationUser): Promise<{ viaClubsAdministrator?: true; viaYouthAdministrator?: true; viaUnionAdministrator?: true } | null> {
  if (user.globalRole === "SYSTEM_ADMIN") return {};
  if (await isActiveClubsAdministrator(user.id)) {
    const { viaUnionAdministrator } = await actAsActor(user);
    return { viaClubsAdministrator: true, ...(viaUnionAdministrator ? { viaUnionAdministrator } : {}) };
  }
  if (await isActiveYouthAdministrator(user.id)) return { viaYouthAdministrator: true };
  return null;
}

/** The route form of `staffClubExportMarks`: signed in, then one of the three roles, or a 403. */
export async function requireStaffClubExport(
  deniedMessage = "Clubs Administrator, Youth Admin or system administrator access is required.",
) {
  const user = requireAuthenticatedUser(await getCurrentSession());
  const marks = await staffClubExportMarks(user);
  if (!marks) throw new AccessDeniedError(deniedMessage, 403, "PERMISSION_DENIED");
  return { userId: user.id, staffExport: true as const, ...marks };
}

/**
 * The gate for starting and stopping an Area Coordinator act-as (#1685): a system administrator, an active Clubs
 * Administrator, or an active Youth Admin. Club-director act-as keeps `requireClubOrganizationAdministration`, so a
 * Youth Admin is refused there. Returns the actor shape the act-as functions take, marked so the audit entry says
 * which role acted. A Clubs Administrator who is also a Youth Admin is labelled a Clubs Administrator.
 */
export async function requireAreaCoordinatorActAs(
  deniedMessage = "Clubs Administrator, Youth Admin or system administrator access is required.",
): Promise<{ id: string; viaClubsAdministrator?: true; viaYouthAdministrator?: true; viaUnionAdministrator?: true }> {
  const user = requireAuthenticatedUser(await getCurrentSession());
  if (user.globalRole === "SYSTEM_ADMIN") return { id: user.id };
  if (await isActiveClubsAdministrator(user.id)) return actAsActor(user);
  if (await isActiveYouthAdministrator(user.id)) return { id: user.id, viaYouthAdministrator: true };
  throw new AccessDeniedError(deniedMessage, 403, "PERMISSION_DENIED");
}
