import "server-only";

import { actorAttribution, requireRosterAccess } from "@/modules/club-rosters/access";
import { ParentSignupError } from "@/modules/parent-signups/errors";

/**
 * Only the club's director turns parent sign-up on and decides submissions (#485): not a deputy or registrar. The
 * roster's own gate applies first (another club reads as not found, and the second step is required). A staff member
 * acting as the director counts as the director, as everywhere else.
 */
export async function requireParentSignupDirector(organizationId: string, now = new Date()) {
  const access = await requireRosterAccess(organizationId, now);
  if (access.club.role !== "DIRECTOR") {
    throw new ParentSignupError("ROLE_NOT_ALLOWED", "Only your club's director can manage parent sign-ups.");
  }
  return { access, actor: actorAttribution(access.actor) };
}
