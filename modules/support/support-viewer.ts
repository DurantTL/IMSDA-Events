import "server-only";

import { logError } from "@/lib/logger";
import { getCurrentSession } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";

/**
 * Who is signed in, for support requests. A website account that still owes its second sign-in step (#1410) counts as
 * not signed in, the same as on the account pages; `stepPending` lets the page say so. A failed lookup owns nothing.
 */
export async function loadSupportViewer(): Promise<{ userId: string | null; accountId: string | null; email: string | null; stepPending: boolean }> {
  let userId: string | null = null;
  let accountId: string | null = null;
  let email: string | null = null;
  let stepPending = false;
  try {
    const { user } = await getCurrentSession();
    userId = user?.id ?? null;
    email = user?.email ?? null;
  } catch (error) {
    logError("Support could not read the staff session", error);
  }
  try {
    const { account, via, sessionId } = await getCurrentAttendee();
    if (account) {
      if (via === "attendee" && (await accountNeedsSignInStep(account.id, sessionId)) !== "OK") stepPending = true;
      else {
        accountId = account.id;
        email ??= account.verifiedEmail;
      }
    }
  } catch (error) {
    logError("Support could not read the website account", error);
  }
  return { userId, accountId, email, stepPending };
}
