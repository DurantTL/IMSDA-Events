import "server-only";

import { requireRosterAccess, RosterAccessError } from "@/modules/club-rosters/access";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_COURSES_FEATURE_KEY, canManageClubCourses } from "@/modules/training-courses/domain";

/**
 * For giving courses (#493): the club's own director or deputy, signed in as themselves, while the club has courses on.
 * Everyone else (registrar, reporter, another club, Area Coordinator, staff including acting as director) gets 404, the
 * same answer as a club with courses off. Progress names roster members and is the club's own.
 */
export async function requireClubCourseLeaderAccess(organizationId: string, now = new Date()) {
  const access = await requireRosterAccess(organizationId, now, "editProfile");
  if (access.actor.kind !== "ATTENDEE" || !canManageClubCourses(access.capabilities) || !(await isClubFeatureEnabled(organizationId, CLUB_COURSES_FEATURE_KEY))) {
    throw new RosterAccessError("NOT_FOUND", 404, "That page could not be found.");
  }
  return { accountId: access.actor.accountId };
}
