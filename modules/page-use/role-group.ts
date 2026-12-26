import "server-only";

import { getCurrentSessionPassive } from "@/modules/access/current-session";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { isAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";
import type { PageUseArea, RoleGroup } from "@/modules/page-use/domain";

/**
 * The one place a signed-in count looks at who is asking: the session picks a broad role group and is then dropped.
 * Nothing about the person leaves this function. Null means "do not count": nobody is signed in for that area, or a
 * staff member is looking at the portal (as themselves or acting as a club role), which is not portal use.
 */
export async function roleGroupFor(area: PageUseArea): Promise<RoleGroup | null> {
  if (area === "staff") {
    // The passive read: counting a page never extends a session's idle time.
    return (await getCurrentSessionPassive()).user ? "staff" : null;
  }
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee" || await currentStaffActingContext()) return null;
  const leader = (await listDirectedClubs(account.id)).length > 0 || await isAreaCoordinator(account.id);
  return leader ? "club-leader" : "account-holder";
}
