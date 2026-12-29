import "server-only";

import { logError } from "@/lib/logger";
import { acceptOpenInvitesForAccount } from "@/modules/club-imports/invites";

/**
 * An invited leader can reach a club page before their account overview, which is where invites are otherwise
 * accepted. The club pages call this when the person has no club yet; true means a role was added, so the caller
 * loads itself again and the usual two-step redirect follows. A password or Google sign-in calls it too, so the emailed code is
 * sent with the sign-in. Only for the person's own sign-in. Never throws.
 */
export async function acceptInvitesOnArrival(account: { id: string; verifiedEmail: string; minorYouth?: true }) {
  try {
    if (account.minorYouth) return false;
    return (await acceptOpenInvitesForAccount({ id: account.id, verifiedEmail: account.verifiedEmail })).length > 0;
  } catch (error) {
    logError("Automatic club invite acceptance failed", error, { accountId: account.id });
    return false;
  }
}
