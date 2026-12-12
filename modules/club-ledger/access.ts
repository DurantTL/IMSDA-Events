import "server-only";

import { actorAttribution, getClubRoleAccess, requireClubCapability, RosterAccessError } from "@/modules/club-rosters/access";
import { CLUB_LEDGER_FEATURE_KEY } from "@/modules/club-ledger/domain";
import type { ClubLedgerActor } from "@/modules/club-ledger/repository";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";

/**
 * For the club ledger route handlers (#1693), reads and writes alike: the club's director or deputy (or staff acting as
 * the club's director) through the club role gate, and only while the club has the ledger switched on. A registrar and a
 * reporter get a refusal (403); another club, and a club that has not switched it on, get 404, so a route never says
 * whether the feature exists. An Area Coordinator and staff without an act-as have no way in. Returns who is acting, for
 * attribution.
 */
export async function requireClubLedgerAccess(organizationId: string, now = new Date()) {
  // The role gate first for who is a member of this club at all (others get its 404/401), then the feature before the
  // capability, so a registrar on a club with the ledger off gets the same "not found" as everyone.
  const role = await getClubRoleAccess(organizationId, now);
  if (role.state === "OK" && !(await isClubFeatureEnabled(organizationId, CLUB_LEDGER_FEATURE_KEY))) {
    throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  }
  const access = await requireClubCapability(organizationId, "editProfile", now);
  const attribution = actorAttribution(access.actor);
  const actor: ClubLedgerActor = access.actor.kind === "STAFF_ACTING" && access.actor.viaClubsAdministrator
    ? { ...(attribution as { userId: string; actAsId: string }), viaClubsAdministrator: true }
    : attribution;
  return { access, actor };
}

/** Who a write is rate-limited as: the attendee account, or the staff user acting as director. */
export function clubLedgerRateLimitKey(actor: ClubLedgerActor) {
  return "accountId" in actor ? `account:${actor.accountId}` : `user:${actor.userId}`;
}
