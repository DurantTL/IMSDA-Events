/**
 * Volunteer training courses (#493), pure. The conference writes a course (lessons and a multiple-choice final quiz with a
 * pass mark) and publishes it. A club switches courses on in Club settings (feature `club-courses`, off by default); its
 * director or deputy then gives a course to an adult or staff member on the roster through a private link with no sign-in.
 * Passing records a completion with an optional expiry. It is a record only: it never changes a Sterling Volunteers or
 * background-check date and sends no reminder. Nothing here ships training text.
 */

import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_COURSES_FEATURE_KEY = "club-courses" as const;
export const CLUB_COURSES_PATH = "courses";

export const COURSE_TITLE_MAX = 80;
export const LESSON_TITLE_MAX = 120;
export const LESSON_BODY_MAX = 8000;
export const LESSONS_MIN = 1;
export const LESSONS_MAX = 30;
export const COURSES_MAX = 50;
export const PASS_PERCENT_MIN = 1;
export const PASS_PERCENT_MAX = 100;
export const VALID_MONTHS_MIN = 1;
export const VALID_MONTHS_MAX = 120;

/** Who may give courses and see progress: the club's director and deputy, the same people who edit the club profile. */
export function canManageClubCourses(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** Whether a score reaches the pass mark, without rounding the percent up. */
export function passesCourse(correct: number, total: number, passPercent: number): boolean {
  return total > 0 && correct * 100 >= passPercent * total;
}

/** `YYYY-MM-DD` plus whole months; a day the target month lacks becomes its last day (Aug 31 + 6 months is Feb 28). */
export function addMonths(isoDate: string, months: number): string {
  const [year, month, day] = isoDate.split("-").map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** "January 5, 2027" for a stored date. */
export function courseDateText(isoDate: string): string {
  return new Date(`${isoDate}T12:00:00.000Z`).toLocaleDateString("en-US", { timeZone: "UTC", dateStyle: "long" });
}

/** "Passed January 5, 2027. Expires January 5, 2029." A date past its expiry reads "Expired". `today` is `YYYY-MM-DD`. */
export function completionText(completion: { completedOn: string; expiresOn: string | null }, today: string): string {
  const passed = `Passed ${courseDateText(completion.completedOn)}.`;
  if (!completion.expiresOn) return passed;
  return `${passed} ${completion.expiresOn < today ? "Expired" : "Expires"} ${courseDateText(completion.expiresOn)}.`;
}
