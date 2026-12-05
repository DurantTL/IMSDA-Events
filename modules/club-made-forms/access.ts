import "server-only";

import { getCurrentSession } from "@/modules/access/current-session";
import { clubLeaderViewerFromAccess, requireClubLeaderViewer } from "@/modules/club-forms/access";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { currentAreaCoordinator } from "@/modules/organizations/area-coordinators";

/**
 * Who may reach a club-made form (#2098): only the club's own director or deputy, signed in with their own account.
 * Everyone else is refused: another club's director (the form is "not found"), an Area Coordinator, conference staff,
 * a system administrator, and staff acting as the director. No staff or administrator role reads these answers.
 * The one way in from outside is a help grant the club gave to a named person for one form (#2099, `help-access.ts`).
 */

export type MadeFormsViewer = Extract<ClubFormsViewer, { kind: "CLUB_LEADER" }> & { actor: { kind: "ATTENDEE"; accountId: string } };

const STAFF_REFUSED = "Forms a club builds are private to the club's own director and deputy. Staff can't open them, even when acting as the director.";

/** Checks a viewer again inside every function: the club's own director or deputy on their own account, and nobody else. */
export function madeFormsLeaderOnly(viewer: ClubFormsViewer, organizationId: string): MadeFormsViewer {
  if (viewer.kind !== "CLUB_LEADER" || viewer.organizationId !== organizationId) {
    throw new ClubFormError("FORBIDDEN", "Your club role doesn't include club-made forms.");
  }
  if (viewer.actor.kind !== "ATTENDEE") throw new ClubFormError("FORBIDDEN", STAFF_REFUSED);
  return viewer as MadeFormsViewer;
}

/** For a page whose club portal gate has passed: the viewer, or the plain refusal for staff acting as the director. */
export function madeFormsViewerFromAccess(access: Parameters<typeof clubLeaderViewerFromAccess>[0]): { viewer: MadeFormsViewer } | { refused: string } {
  const viewer = clubLeaderViewerFromAccess(access);
  return viewer.actor.kind === "ATTENDEE" ? { viewer: madeFormsLeaderOnly(viewer, viewer.organizationId) } : { refused: STAFF_REFUSED };
}

/** For API routes: the club's director or deputy on their own account; staff acting as the director get a 403. */
export async function requireClubMadeFormsViewer(organizationId: string) {
  return madeFormsLeaderOnly(await requireClubLeaderViewer(organizationId), organizationId);
}

/**
 * A person a club asked for help with one form (#2099): an Area Coordinator on their own account, or a staff member on
 * their own staff session. A helper has no access of their own: every read re-checks a live grant on the server
 * (`help-access.ts`). Staff acting as a coordinator or director are not helpers, and no role (system administrator
 * included) opens a form's answers without a grant that names that person.
 */
export type MadeFormHelper = { kind: "AREA_COORDINATOR"; accountId: string } | { kind: "STAFF"; userId: string };

export const madeFormHelperId = (helper: MadeFormHelper) => (helper.kind === "STAFF" ? helper.userId : helper.accountId);

/** The signed-in Area Coordinator on their own account (grant active, second step passed), or null. Never staff acting as one. */
export async function resolveCoordinatorHelper(): Promise<MadeFormHelper | null> {
  const account = await currentAreaCoordinator();
  return account ? { kind: "AREA_COORDINATOR", accountId: account.id } : null;
}

/** The signed-in staff member, or null. */
export async function resolveStaffHelper(): Promise<MadeFormHelper | null> {
  const { user } = await getCurrentSession();
  return user ? { kind: "STAFF", userId: user.id } : null;
}

/** For API routes: the helper, or a plain 403 when nobody of that kind is signed in. */
export async function requireMadeFormHelper(kind: MadeFormHelper["kind"]): Promise<MadeFormHelper> {
  const helper = kind === "STAFF" ? await resolveStaffHelper() : await resolveCoordinatorHelper();
  if (!helper) throw new ClubFormError("FORBIDDEN", "Sign in as the person the club shared this form with.");
  return helper;
}
