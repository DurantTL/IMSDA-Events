import type { EventPermission, EventRole } from "@/modules/access/permissions";
import { eventPermissions, rolePermissions } from "@/modules/access/permissions";

export type AuthenticatedUser = {
  id: string;
  email: string;
  displayName: string;
  globalRole?: "SYSTEM_ADMIN" | null;
};

export type Session = { user: AuthenticatedUser | null; sessionId?: string | null };

export type MembershipRecord = {
  eventId: string;
  userId: string;
  role: EventRole;
  status: "ACTIVE" | "INACTIVE";
  permissions: readonly EventPermission[];
  /** Set when the EVENT_ADMIN role comes from an active Clubs Administrator grant on a club event (#1643), not a staff assignment. */
  viaClubsAdministrator?: true;
  /** Set when the EVENT_ADMIN role comes from an active Youth Admin grant on an event held at Camp Heritage, not a staff assignment. */
  viaYouthAdministrator?: true;
  /** Set when the EVENT_ADMIN role comes from an active Union Admin grant on a union's copy (#2365), not a staff assignment. */
  viaUnionAdministrator?: true;
};

export type MembershipLookup = (
  userId: string,
  eventId: string,
) => Promise<MembershipRecord | null>;

export class AccessDeniedError extends Error {
  constructor(
    message: string,
    public readonly status: 401 | 403,
    public readonly code: "AUTHENTICATION_REQUIRED" | "EVENT_ACCESS_DENIED" | "PERMISSION_DENIED",
  ) {
    super(message);
    this.name = "AccessDeniedError";
  }
}

export function requireAuthenticatedUser(session: Session): AuthenticatedUser {
  if (!session.user) {
    throw new AccessDeniedError(
      "Authentication is required.",
      401,
      "AUTHENTICATION_REQUIRED",
    );
  }

  return session.user;
}

export async function requireEventMembership(
  session: Session,
  eventId: string,
  lookup: MembershipLookup,
): Promise<{ user: AuthenticatedUser; membership: MembershipRecord | null }> {
  const user = requireAuthenticatedUser(session);

  if (user.globalRole === "SYSTEM_ADMIN") {
    return { user, membership: null };
  }

  const membership = await lookup(user.id, eventId);
  if (!membership || membership.status !== "ACTIVE") {
    throw new AccessDeniedError(
      "This account is not assigned to the requested event.",
      403,
      "EVENT_ACCESS_DENIED",
    );
  }

  return { user, membership };
}

/**
 * The full set of permissions a user holds for an event: every named
 * permission when they are a system admin, otherwise their role's grants plus
 * any extra permissions on their membership. Shared by anything that needs to
 * check more than one permission at once, such as a note whose visibility is
 * restricted to a named permission the reader may or may not hold.
 */
export function effectivePermissions(
  user: AuthenticatedUser,
  membership: MembershipRecord | null,
): EventPermission[] {
  if (user.globalRole === "SYSTEM_ADMIN") return [...eventPermissions];
  return [...new Set([
    ...(membership ? rolePermissions[membership.role] : []),
    ...(membership?.permissions ?? []),
  ])];
}

export async function requirePermission(
  session: Session,
  eventId: string,
  permission: EventPermission,
  lookup: MembershipLookup,
) {
  const access = await requireEventMembership(session, eventId, lookup);
  if (access.user.globalRole === "SYSTEM_ADMIN") return access;

  const membership = access.membership;
  const grants = new Set([
    ...(membership ? rolePermissions[membership.role] : []),
    ...(membership?.permissions ?? []),
  ]);

  if (!grants.has(permission)) {
    throw new AccessDeniedError(
      "Your event role doesn't include this. Ask your event administrator if you need access.",
      403,
      "PERMISSION_DENIED",
    );
  }

  return access;
}

/** Like `requirePermission`, for a page or download that is open to a holder of any one of several permissions. */
export async function requireAnyPermission(
  session: Session,
  eventId: string,
  permissions: readonly EventPermission[],
  lookup: MembershipLookup,
) {
  const access = await requireEventMembership(session, eventId, lookup);
  if (access.user.globalRole === "SYSTEM_ADMIN") return access;
  const held = new Set(effectivePermissions(access.user, access.membership));
  if (!permissions.some((permission) => held.has(permission))) {
    throw new AccessDeniedError(
      "Your event role doesn't include this. Ask your event administrator if you need access.",
      403,
      "PERMISSION_DENIED",
    );
  }
  return access;
}
