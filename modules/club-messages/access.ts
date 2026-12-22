import "server-only";

import { actorAttribution, getClubRoleAccess, requireRosterAccess, RosterAccessError } from "@/modules/club-rosters/access";
import { clubMessagesAvailable, type ClubMessageActor } from "@/modules/club-messages/repository";

/**
 * For the club message route handlers (#1691): the club's director or deputy (or staff acting as the club's director)
 * through the club role gate and the roster's guardians unlock, and only while the club has the feature switched on. A registrar and a reporter get a
 * refusal; another club, an Area Coordinator and staff without an act-as are not members of this club and get the role
 * gate's own answer. A club that has not switched the feature on gets 404, the same answer as another club, so a route
 * never says whether the feature exists. Returns who is acting, for attribution.
 */
export async function requireClubMessageAccess(organizationId: string, now = new Date()) {
  const role = await getClubRoleAccess(organizationId, now);
  if (role.state === "OK" && !(await clubMessagesAvailable(organizationId))) {
    throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  }
  // Sending draws on the parents and staff contacts, so it needs the same guardians capability and authenticator unlock
  // as the roster's emergency contacts (a deputy without an authenticator is sent to set one up).
  const access = await requireRosterAccess(organizationId, now, "guardians");
  const attribution = actorAttribution(access.actor);
  const actor: ClubMessageActor = access.actor.kind === "STAFF_ACTING" && access.actor.viaClubsAdministrator
    ? { ...(attribution as { userId: string; actAsId: string }), viaClubsAdministrator: true }
    : attribution;
  return { access, actor };
}

export function clubMessageRateLimitKey(actor: ClubMessageActor) {
  return "accountId" in actor ? `account:${actor.accountId}` : `user:${actor.userId}`;
}

/** The club part of the rate-limit key: the one club, or one shared key for a staff send that names several (#2190). */
export const rateLimitClubKey = (organizationIds: string[]) => (organizationIds.length === 1 ? organizationIds[0] : "several-clubs");
