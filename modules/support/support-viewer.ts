import "server-only";

import { logError } from "@/lib/logger";
import { getCurrentSession } from "@/modules/access/current-session";
import { findSwitchableAttendeeAccountForStaff, getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { accountNeedsSignInStep } from "@/modules/attendee-accounts/sign-in-gate";

/**
 * Who is signed in, for support requests. A website account that still owes its second sign-in step (#1410) counts as
 * not signed in, the same as on the account pages; `stepPending` lets the page say so. A failed lookup owns nothing.
 * A staff sign-in and a website sign-in that belong to different people own nothing either (`mixed`).
 */
export async function loadSupportViewer(): Promise<{ userId: string | null; accountId: string | null; email: string | null; stepPending: boolean; mixed: boolean }> {
  let userId: string | null = null;
  let accountId: string | null = null;
  let email: string | null = null;
  let stepPending = false;
  let mixed = false;
  try {
    const { user } = await getCurrentSession();
    userId = user?.id ?? null;
    email = user?.email ?? null;
  } catch (error) {
    logError("Support could not read the staff session", error);
  }
  try {
    const { account, via, sessionId, youthHeld } = await getCurrentAttendee();
    // Whether the two sign-ins are one person comes first, so an unfinished or held one never leaves the other in use.
    const otherPerson = userId !== null && email !== null && (youthHeld === true
      || (account !== null && via === "attendee" && (await findSwitchableAttendeeAccountForStaff(email, userId))?.id !== account.id));
    if (otherPerson) {
      // Two different people on one browser (a shared computer): own nothing, so neither reads or writes as the other.
      mixed = true;
      userId = null;
      email = null;
    } else if (account) {
      if (via === "attendee" && (await accountNeedsSignInStep(account.id, sessionId)) !== "OK") stepPending = true;
      else {
        accountId = account.id;
        email ??= account.verifiedEmail;
      }
    }
  } catch (error) {
    // Unable to tell whether the two sign-ins are one person: own only what is certain.
    if (userId) { userId = null; email = null; }
    logError("Support could not read the website account", error);
  }
  return { userId, accountId, email, stepPending, mixed };
}
