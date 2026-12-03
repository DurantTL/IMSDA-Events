import "server-only";

import { AccessDeniedError } from "@/modules/access/authorization";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { attendeeSecondStepPending } from "@/modules/club-rosters/access";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Who may search honors by requirement text (#2112): the staff who can open the Honor catalog (a system administrator
 * or an active Clubs Administrator, the same check as that page) and club leaders, meaning anyone holding a current
 * club role that includes the roster, which is what opens a club's Honors page. Signed out is 401; signed in with
 * neither is 403. Nothing else is read before this answers.
 */
export async function requireHonorRequirementSearchAccess() {
  const { user } = await getCurrentSession();
  if (user && (await hasClubsAdministration(user))) return;
  const { account, via, sessionId } = await getCurrentAttendee();
  if (!user && !account) throw new AccessDeniedError("Sign in to search honors.", 401, "AUTHENTICATION_REQUIRED");
  // A club leader gets the same two-step sign-in gate as the club pages: a pending second step is refused.
  if (account && (await attendeeSecondStepPending(account.id, via, sessionId, new Date()))) {
    throw new AccessDeniedError("Finish two-step sign-in to search honors.", 403, "PERMISSION_DENIED");
  }
  if (account && (await listDirectedClubs(account.id)).some((club) => clubCapabilities(club.role).roster)) return;
  throw new AccessDeniedError("Searching honor requirements is for club leaders and honor catalog staff.", 403, "PERMISSION_DENIED");
}
