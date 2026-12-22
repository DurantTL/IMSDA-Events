import "server-only";

import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { hasTeachingAssignment } from "@/modules/honors/instructor-repository";

/**
 * Whether a club page shows the signed-in person's "Teaching" link. It is their own assignment, so never for staff
 * acting as the club, even with their own sign-in open in the same browser.
 */
export async function showsTeachingLink(actorKind: string | undefined): Promise<boolean> {
  if (actorKind === "STAFF_ACTING") return false;
  const { account, via } = await getCurrentAttendee();
  return account && via === "attendee" ? hasTeachingAssignment(account) : false;
}
