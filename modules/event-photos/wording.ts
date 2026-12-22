/**
 * The owner-approved wording for attendee event photos (#314, docs/decisions/0023). Pure and safe for the browser.
 * Change a sentence only with the owner's approval, and raise its version: the version is stored with each answer.
 */

/** Wording 1: the uploader's tick box when a photo shows only their own children. */
export const OWN_CHILDREN_PERMISSION_VERSION = 1;
export const OWN_CHILDREN_PERMISSION_TEXT =
  "I am the parent or legal guardian of every child shown in this photo. I give permission for it to be shown to people registered for this event. I can remove it at any time.";

/** Wording 2: the optional question at registration, one per child. Unticked means No. */
export const CHILD_PHOTO_PERMISSION_VERSION = 1;
export function childPhotoPermissionText(childName: string) {
  return `Photos that include my child, ${childName}, may be shown to other people registered for this event. They will not be posted publicly. I can change my answer or ask for a photo to be removed at any time.`;
}

export const ADULT_CONFIRMATION_TEXT = "I am 18 or older.";

/**
 * Where people without an account send a takedown or copyright request: the event's help email, else the platform's
 * general help address (support@ by default, set in Platform settings).
 */
export function photoTakedownByEmailText(email: string) {
  const where = email ? `email ${email}` : "contact the event office";
  return `No account? To ask for a photo to be removed, including for copyright reasons, ${where}.`;
}
