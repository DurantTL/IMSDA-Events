import {
  AccessDeniedError,
  requireAuthenticatedUser,
  type AuthenticatedUser,
  type Session,
} from "@/modules/access/authorization";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";

/** Whether a user is a Union Admin on a union's copy; tests pass their own. */
export type UnionAdministratorLookup = (userId: string) => Promise<boolean>;

/**
 * Who may create an event (blank, from a template or as a copy): a system administrator, or on a union's copy a Union
 * Admin (#2365). The one rule behind the three creation routes and pages.
 */
export async function canCreateEvents(
  user: Pick<AuthenticatedUser, "id" | "globalRole">,
  isUnionAdministrator: UnionAdministratorLookup = hasActiveUnionAdministratorGrant,
) {
  return user.globalRole === "SYSTEM_ADMIN" || isUnionAdministrator(user.id);
}

export async function requireEventCreationPermission(session: Session, isUnionAdministrator?: UnionAdministratorLookup) {
  const user = requireAuthenticatedUser(session);
  if (!(await canCreateEvents(user, isUnionAdministrator))) {
    throw new AccessDeniedError(
      "Only a system administrator can create a new event.",
      403,
      "PERMISSION_DENIED",
    );
  }
  return user;
}
