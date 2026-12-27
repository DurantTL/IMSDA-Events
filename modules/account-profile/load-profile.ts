import "server-only";

import { cookies } from "next/headers";
import { resolvePersonFrom } from "@/modules/account-merge/person";
import { getMfaStatus } from "@/modules/access/mfa-service";
import { getPasskeySettings } from "@/modules/access/passkeys";
import { getCurrentSession } from "@/modules/access/current-session";
import { listUserSessions, SESSION_IDLE_TIMEOUT_SECONDS } from "@/modules/access/session-store";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { getAttendeeMfaStatus } from "@/modules/attendee-accounts/mfa-service";
import { getPasskeySettings as getAttendeePasskeySettings } from "@/modules/attendee-accounts/passkeys";
import { attendeeSignInStepPending } from "@/modules/attendee-accounts/portal-second-step";
import { listAccountBannerAnnouncements } from "@/modules/communications/account-banner";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import type { MfaStatus } from "@/components/mfa-manager";
import { getProfilePhotoState } from "@/modules/profile-photos/repository";
import { accountMayHaveOwnPhoto, getMemberPhotoState, listLinkedRosterPhotos } from "@/modules/profile-photos/member-photos";
import { getPhotoSharing } from "@/modules/profile-photos/shared-photos";
import { staffSessionCookie } from "@/modules/security/session-cookies";
import { mayUseSocialFeatures } from "@/modules/youth-accounts/social";

/**
 * Data for the one shared profile view (#543, #646). The staff and attendee
 * sessions stay separate (ADR 0003): each is read on its own, and nothing here
 * joins them. Which sections exist depends only on which sessions exist.
 */

/** Which sessions this browser carries. Cheap; pages decide their redirects from it. */
export async function resolveProfileSessions() {
  const [{ user: staff }, { account, via, sessionId }] = await Promise.all([
    getCurrentSession(),
    getCurrentAttendee(),
  ]);
  // Only this browser's own attendee session counts as a registration
  // account; a staff session that merely matches an attendee email does not.
  const attendeeAccount = via === "attendee" ? account : null;
  // One account per person (#554, ADR 0013): a staff
  // user's linked registration account (found by the link, never by email) is shown
  // on the staff card. No link: null.
  const person = await resolvePersonFrom({ staff, attendee: { account, via, sessionId } });
  const linkedAttendee = person.staff && person.link && person.attendee?.id === person.link.attendeeAccountId
    ? { verifiedEmail: person.attendee.verifiedEmail }
    : null;
  return { staff, attendeeAccount, sessionId, linkedAttendee };
}

export type ProfileSessions = Awaited<ReturnType<typeof resolveProfileSessions>>;

function twoStepIsOn(twoStep: string | string[] | undefined): boolean {
  return twoStep === "on" || (Array.isArray(twoStep) && twoStep.includes("on"));
}

/** `?twoStep=on` when the flag is present, so a redirect keeps the confirmation. */
export function twoStepQuery(twoStep: string | string[] | undefined): string {
  return twoStepIsOn(twoStep) ? "?twoStep=on" : "";
}

/**
 * Where a session mix belongs (#646): `/profile` for anyone with a staff
 * session (inside the staff shell), else `/account/profile` for an attendee
 * (inside the portal), else the sign-in chooser.
 */
export function profileHomeFor(
  sessions: Pick<ProfileSessions, "staff" | "attendeeAccount">,
  query = "",
): string {
  if (sessions.staff) return `/profile${query}`;
  if (sessions.attendeeAccount) return `/account/profile${query}`;
  return "/sign-in?next=%2Fprofile";
}

export async function loadProfileData(sessions: ProfileSessions, twoStep: string | string[] | undefined) {
  const { staff, attendeeAccount, sessionId, linkedAttendee } = sessions;
  // A club role that hasn't passed its second step sees nothing of its
  // registration account yet.
  const secondStepPending = attendeeAccount ? await attendeeSignInStepPending() : false;
  const [mfaStatus, passkeySettings] = staff
    ? await Promise.all([getMfaStatus(staff.id) as Promise<MfaStatus>, getPasskeySettings(staff)])
    : [null, null];
  // The confirmation banner is only true when a second step really is on: an
  // active authenticator or a registered passkey (#568).
  let showTwoStepOn = false;
  if (twoStepIsOn(twoStep) && attendeeAccount && !secondStepPending) {
    const [authenticator, passkeys] = await Promise.all([
      getAttendeeMfaStatus(attendeeAccount.id),
      getAttendeePasskeySettings(attendeeAccount.id, sessionId),
    ]);
    showTwoStepOn = authenticator.status === "ACTIVE" || passkeys.passkeys.length > 0;
  }
  // The staff member's own signed-in devices (#741), moved here from the More page.
  const staffSessions = staff ? await listUserSessions(staff.id, staffSessionCookie.read(await cookies())) : [];
  // The staff member's own photo (#1640): the version for the URL and any "a staff member removed it" notice.
  const photoState = staff ? await getProfilePhotoState(staff.id) : null;
  const profilePhoto = photoState && staff
    ? { userId: staff.id, version: photoState.version, removedByStaffAt: photoState.removedByStaffAt?.toISOString() ?? null }
    : null;
  // The registration account's own photo (#1640), adults only: the account holder adds, changes or removes it.
  // Not offered when a linked person has an active youth or under-18 roster row.
  const mayHaveOwnPhoto = attendeeAccount && !secondStepPending && mayUseSocialFeatures(attendeeAccount) ? await accountMayHaveOwnPhoto(attendeeAccount.id) : false;
  const attendeePhotoState = attendeeAccount && mayHaveOwnPhoto ? await getMemberPhotoState({ kind: "account", id: attendeeAccount.id }) : null;
  // Photos a director added for the roster rows of the people linked to this account, so the person can remove them.
  const linkedRosterPhotos = attendeeAccount && !secondStepPending ? await listLinkedRosterPhotos(attendeeAccount.id) : [];
  // Offered only to adults; null means the choice is not shown.
  const photoSharing = attendeePhotoState && attendeeAccount ? await getPhotoSharing(attendeeAccount.id) : null;
  const attendeePhoto = attendeePhotoState && attendeeAccount
    ? {
      sharing: photoSharing,
      accountId: attendeeAccount.id,
      name: attendeeAccount.displayName,
      version: attendeePhotoState.version,
      addedByName: attendeePhotoState.addedByName,
      removedByStaffAt: attendeePhotoState.removedByStaffAt?.toISOString() ?? null,
    }
    : null;
  const clubs = attendeeAccount && !secondStepPending ? await listDirectedClubs(attendeeAccount.id) : [];
  const bannerAnnouncements = attendeeAccount && !secondStepPending
    ? await listAccountBannerAnnouncements(attendeeAccount, clubs)
    : [];
  return { staff, attendeeAccount, sessionId, linkedAttendee, staffSessions, profilePhoto, attendeePhoto, linkedRosterPhotos, sessionIdleTimeoutSeconds: SESSION_IDLE_TIMEOUT_SECONDS, secondStepPending, mfaStatus, passkeySettings, showTwoStepOn, clubs, bannerAnnouncements };
}

export type ProfileData = Awaited<ReturnType<typeof loadProfileData>>;
