import "server-only";

import { requireAuthenticatedUser } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { getClubRoleAccess, requireClubCapability, RosterAccessError, type ClubRoleAccess } from "@/modules/club-rosters/access";
import { canSendClubMessages } from "@/modules/club-messages/domain";
import { clubMessagesAvailable } from "@/modules/club-messages/repository";
import type { DraftAuthor, DraftScope } from "@/modules/content-blocks/drafts";
import type { DraftTester } from "@/modules/content-blocks/draft-test-send";

/**
 * Who may keep block email drafts for a club (#2190): the same people who may write to the club today (#1691), the
 * club's director or deputy, or staff acting as the club's director, and only while the club has Club messages switched
 * on. A registrar, a reporter, another club's leader, an Area Coordinator and a signed-in person with no club role are
 * refused with the role gate's own answer (another club reads as "not found"). The scope and author come from here, from
 * the sign-in, never from the request, so a draft route cannot be pointed at another club.
 *
 * A draft holds no recipient data, so the roster's authenticator unlock is not needed to write one; it is still needed
 * to send (a later step, which reads the guardians' addresses).
 */
export type ClubDraftAccess = { scope: DraftScope & { organizationId: string }; author: DraftAuthor; tester: DraftTester; clubName: string };

export async function requireClubDraftAccess(organizationId: string, now = new Date()): Promise<ClubDraftAccess> {
  const access = await requireClubCapability(organizationId, "editProfile", now);
  return resolve(organizationId, access as Extract<ClubRoleAccess, { state: "OK" }>);
}

/** The same check for a page: null when the person may not use club drafts (the page then answers "not found"). */
export async function clubDraftAccessOrNull(organizationId: string, now = new Date()): Promise<ClubDraftAccess | null> {
  const access = await getClubRoleAccess(organizationId, now);
  if (access.state !== "OK" || !canSendClubMessages(access.capabilities)) return null;
  try {
    return await resolve(organizationId, access);
  } catch (error) {
    if (error instanceof RosterAccessError) return null;
    throw error;
  }
}

async function resolve(organizationId: string, access: Extract<ClubRoleAccess, { state: "OK" }>): Promise<ClubDraftAccess> {
  if (!canSendClubMessages(access.capabilities)) {
    throw new RosterAccessError("ROLE_NOT_ALLOWED", 403, "Your club role doesn't include this. Ask your club director.");
  }
  // A club that has not switched Club messages on gets the same answer as another club.
  if (!(await clubMessagesAvailable(organizationId))) throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  const scope = { organizationId };
  if (access.actor.kind === "ATTENDEE") {
    const { account } = await getCurrentAttendee();
    if (!account || account.id !== access.actor.accountId) throw new RosterAccessError("SIGN_IN_REQUIRED", 401, "Sign in to open your club.");
    return {
      scope, clubName: access.club.name,
      author: { accountId: account.id },
      tester: { kind: "account", id: account.id, email: account.verifiedEmail, displayName: account.displayName },
    };
  }
  const user = requireAuthenticatedUser(await getCurrentSession());
  if (user.id !== access.actor.userId) throw new RosterAccessError("SIGN_IN_REQUIRED", 401, "Sign in to open your club.");
  return {
    scope, clubName: access.club.name,
    author: { userId: user.id },
    tester: { kind: "user", id: user.id, email: user.email, displayName: user.displayName },
  };
}
