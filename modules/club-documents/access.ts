import "server-only";

import { actorAttribution, requireRosterAccess, RosterAccessError } from "@/modules/club-rosters/access";
import { clubDocumentsAvailable, type ClubDocumentActor } from "@/modules/club-documents/repository";

/**
 * For the club document route handlers (#1708): the club's director or deputy (or staff acting as the club's director),
 * through the roster's own gate and its two-step sign-in, and only while the club has documents switched on. A club that has
 * not gets 404, the same answer as another club, so a route never says whether the feature exists. A registrar, a reporter,
 * an Area Coordinator and staff without an act-as have no way in. Returns who is acting, for attribution.
 */
export async function requireClubDocumentsAccess(organizationId: string, now = new Date()) {
  const access = await requireRosterAccess(organizationId, now, "editProfile");
  if (!(await clubDocumentsAvailable(organizationId, access.capabilities))) {
    throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  }
  const attribution = actorAttribution(access.actor);
  const actor: ClubDocumentActor = access.actor.kind === "STAFF_ACTING" && access.actor.viaClubsAdministrator
    ? { ...(attribution as { userId: string; actAsId: string }), viaClubsAdministrator: true }
    : attribution;
  return { access, actor };
}

/** Who a write is rate-limited as: the attendee account, or the staff user acting as director. */
export function clubDocumentsRateLimitKey(actor: ClubDocumentActor) {
  return "accountId" in actor ? `account:${actor.accountId}` : `user:${actor.userId}`;
}
