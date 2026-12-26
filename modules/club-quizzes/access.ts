import "server-only";

import { actorAttribution, requireRosterAccess, RosterAccessError } from "@/modules/club-rosters/access";
import { clubQuizzesAvailable, type ClubQuizActor } from "@/modules/club-quizzes/repository";

/**
 * For the club quiz route handlers (#1702): the club's director or deputy (or staff acting as the club's director), through
 * the roster's own gate and its two-step sign-in, and only while the club has quizzes switched on. A club that has not gets
 * 404, the same answer as another club, so a route never says whether the feature exists. Area Coordinators and staff
 * without an act-as have no way in. Returns who is acting, for attribution.
 */
export async function requireClubQuizAccess(organizationId: string, now = new Date()) {
  const access = await requireRosterAccess(organizationId, now, "editProfile");
  if (!(await clubQuizzesAvailable(organizationId, access.capabilities))) {
    throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  }
  const attribution = actorAttribution(access.actor);
  const actor: ClubQuizActor = access.actor.kind === "STAFF_ACTING" && access.actor.viaClubsAdministrator
    ? { ...(attribution as { userId: string; actAsId: string }), viaClubsAdministrator: true }
    : attribution;
  return { access, actor };
}

/**
 * For share links and results (#1702): the club's own director or deputy, signed in as themselves. Staff, including
 * someone acting as the club's director, are refused: results name roster members and are the club's own.
 */
export async function requireClubQuizLeaderAccess(organizationId: string, now = new Date()) {
  const { actor } = await requireClubQuizAccess(organizationId, now);
  if (!("accountId" in actor)) throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  return { actor };
}

/** Who a request is rate-limited as: the attendee account, or the staff user acting as director. */
export function clubQuizRateLimitKey(actor: ClubQuizActor) {
  return "accountId" in actor ? `account:${actor.accountId}` : `user:${actor.userId}`;
}
