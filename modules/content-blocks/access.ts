import "server-only";

import { AccessDeniedError, requireAuthenticatedUser } from "@/modules/access/authorization";
import { isActiveClubsAdministrator, isActiveYouthAdministrator } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";

export type BlockBuilderActor = { id: string; email: string; displayName: string };

/**
 * Who may open the block builder, save drafts and send a test to themselves (#2190): a system administrator, an active
 * Clubs Administrator or an active Youth Admin, on their own staff sign-in (the role switcher is never read). Checked on
 * every page load and route call, from the database. Sending to real recipients is a later, separately gated step.
 */
export async function requireBlockBuilderAccess(): Promise<BlockBuilderActor> {
  const user = requireAuthenticatedUser(await getCurrentSession());
  const allowed = user.globalRole === "SYSTEM_ADMIN"
    || (await isActiveClubsAdministrator(user.id))
    || (await isActiveYouthAdministrator(user.id));
  if (!allowed) {
    throw new AccessDeniedError("Clubs Administrator, Youth Admin or system administrator access is required.", 403, "PERMISSION_DENIED");
  }
  return { id: user.id, email: user.email, displayName: user.displayName };
}

/** The same check for a page: the actor, or null when the person may not use the builder (signed out is handled first). */
export async function blockBuilderActorOrNull(): Promise<BlockBuilderActor | null> {
  try {
    return await requireBlockBuilderAccess();
  } catch (error) {
    if (error instanceof AccessDeniedError && error.status === 403) return null;
    throw error;
  }
}
