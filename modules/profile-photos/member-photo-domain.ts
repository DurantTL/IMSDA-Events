/**
 * Profile photos for adults without a staff account (#1640), pure.
 *
 * Adults only. A photo of a child is never stored, whoever asks: the rule lives here so the routes, the repository and
 * the screens all use the same answer, and the repository checks it again on every write.
 */

/**
 * The consent wording a club director agrees to before adding a photo for an adult member who has no account.
 * PLACEHOLDER: the real wording waits for the conference's approval (draft in
 * `docs/decisions/0019-director-added-member-photos.md`). The director screen reads it from here and nowhere else, so
 * approving it is a one-line change. Bump the version when the wording changes; each stored photo keeps the version that
 * was on screen when it was added.
 */
export const CLUB_MEMBER_PHOTO_CONSENT_VERSION = "v1";
export const CLUB_MEMBER_PHOTO_CONSENT_TEXT = "I asked this adult, and they said yes to me adding their photo to the club roster so conference staff can recognize them. I will remove it if they ask. The photo is shown only to club leaders and to event staff who already see this person. It is never printed, emailed, exported or shown publicly.";

/** True while the wording above is still the placeholder, so the screen can say it is not final. */
export function consentTextIsPlaceholder() {
  return CLUB_MEMBER_PHOTO_CONSENT_VERSION.startsWith("placeholder");
}

const ADULT_ROSTER_TYPES: readonly string[] = ["ADULT", "STAFF"];

/**
 * Whether a roster row may carry a photo: an adult or staff row, never a youth or underage row, and never a row whose
 * reported age is under 18 (a row typed wrongly must not open a way around the rule).
 */
export function canRosterMemberHavePhoto(member: { attendeeType: string; reportedAge?: number | null }) {
  if (!ADULT_ROSTER_TYPES.includes(member.attendeeType)) return false;
  if (typeof member.reportedAge === "number" && member.reportedAge < 18) return false;
  return true;
}

export const MEMBER_PHOTO_MINOR_MESSAGE = "Photos can only be added for adults.";
export const MEMBER_PHOTO_OFF_MESSAGE = "Adding a photo for a club member is not switched on.";
export const MEMBER_PHOTO_HAS_ACCOUNT_MESSAGE = "This person has an account. They add their own photo on their profile.";

export type MemberPhotoSubject =
  | { kind: "account"; id: string }
  | { kind: "roster"; id: string };

export function memberPhotoUrl(subject: MemberPhotoSubject, version: number, size: "thumb" | "full" = "thumb") {
  return `/api/member-photos/${subject.kind}/${encodeURIComponent(subject.id)}?size=${size}&v=${version}`;
}

/** The label under a director-added photo. */
export function addedByLabel(name: string | null | undefined) {
  const trimmed = name?.trim();
  return trimmed ? `Added by ${trimmed}` : "Added by a club director";
}
