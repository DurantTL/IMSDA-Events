import "server-only";

import { clubLeaderViewerFromAccess, requireClubLeaderViewer } from "@/modules/club-forms/access";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";

/**
 * Who may reach a club-made form (#2098): only the club's own director or deputy, signed in with their own account.
 * Everyone else is refused: another club's director (the form is "not found"), an Area Coordinator, conference staff,
 * a system administrator, and staff acting as the director. No staff or administrator role reads these answers.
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
