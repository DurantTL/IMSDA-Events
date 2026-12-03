import "server-only";

import { actorAttribution, requireRosterAccess, RosterAccessError } from "@/modules/club-rosters/access";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import type { ClubPaymentActor } from "@/modules/club-payments/repository";
import { requireClubsAdministration } from "@/modules/organizations/access";

/**
 * Who may work with a club's card payment connection (#2093).
 *
 * The club side is the club's director or deputy (or staff acting as the club's director): the `editProfile` capability,
 * the same one that switches optional features on, behind the roster's own gate (their own attendee sign-in, and the
 * authenticator step). A registrar, a reporter, another club's director, an Area Coordinator and staff without an act-as
 * have no way in. Connecting also needs the Card payments feature on, and a club that has not turned it on gets 404, the
 * same answer as another club, so a route never says whether the feature exists. Disconnecting does not need the feature
 * on: a director can always take the connection back.
 *
 * The conference side is a system administrator or an active Clubs Administrator (the one gate for the club management
 * pages, `requireClubsAdministration`).
 */
export async function requireClubPaymentsAccess(organizationId: string, options: { featureRequired: boolean }, now = new Date()) {
  const access = await requireRosterAccess(organizationId, now, "editProfile");
  if (options.featureRequired && !(await isClubFeatureEnabled(organizationId, CARD_PAYMENTS_FEATURE_KEY))) {
    throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  }
  const attribution = actorAttribution(access.actor);
  const actor: ClubPaymentActor = access.actor.kind === "STAFF_ACTING" && access.actor.viaClubsAdministrator
    ? { ...(attribution as { userId: string; actAsId: string }), viaClubsAdministrator: true }
    : attribution;
  return { access, actor };
}

export function clubPaymentsRateLimitKey(actor: ClubPaymentActor) {
  return "accountId" in actor ? `account:${actor.accountId}` : `user:${actor.userId}`;
}

export async function requireStaffClubPaymentsAccess(): Promise<{ userId: string }> {
  const user = await requireClubsAdministration();
  return { userId: user.id };
}
