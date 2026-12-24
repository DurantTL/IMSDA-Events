import {
  AccessDeniedError,
  requireAuthenticatedUser,
  type Session,
} from "@/modules/access/authorization";
import { canCreateEvents, type UnionAdministratorLookup } from "@/modules/events/authorization";

/**
 * Previewing and confirming an annual clone (#157) are system-admin-only, the
 * same gate `requireEventCreationPermission` puts on creating an event
 * directly: a clone creates one. Checked server-side on every route.
 */
export async function requireEventClonePermission(session: Session, isUnionAdministrator?: UnionAdministratorLookup) {
  const user = requireAuthenticatedUser(session);
  if (!(await canCreateEvents(user, isUnionAdministrator))) {
    throw new AccessDeniedError(
      "Only a system administrator can copy an event.",
      403,
      "PERMISSION_DENIED",
    );
  }
  return user;
}
