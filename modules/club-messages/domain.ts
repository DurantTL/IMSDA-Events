/**
 * Optional club messages (#1691), pure. A club's director or deputy writes one plain-text message a day to the club's
 * own people (parents or guardians, club staff), filtered by class or by staff type, sees only how many people it will
 * reach, and sends it through the same outbox, address suppression and opt-out machinery as every other email.
 *
 * Owner decision (Caleb, Nov 12, 2026): the director and deputy may send, one message per club per day, history kept.
 * An Area Coordinator cannot send (a later slice). Nothing is sent for a club that has not switched the feature on.
 *
 * The body is the sender's own words as plain text. It is never read as markup: the email layout escapes it, and
 * nothing here builds HTML.
 */

import { createHash } from "node:crypto";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { calendarDateIn } from "@/modules/calendar/domain";
import { CLUB_MESSAGE_TEMPLATE_KEY } from "@/modules/communications/email-preferences";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_MESSAGES_FEATURE_KEY = "club-messages";
export const CLUB_MESSAGES_PATH = "messages";
export { CLUB_MESSAGE_TEMPLATE_KEY };

export {
  ADVENTURER_MESSAGE_CLASS_LEVELS,
  CLUB_MESSAGE_BODY_MAX,
  CLUB_MESSAGE_CLASS_LEVELS,
  CLUB_MESSAGE_REQUEST_ID_MAX,
  CLUB_MESSAGE_STAFF_TYPES,
  CLUB_MESSAGE_SUBJECT_MAX,
  clubMessageClassLabels,
  clubMessageStaffTypeLabels,
  type ClubMessageClassLevel,
  type ClubMessageStaffType,
} from "@/modules/club-messages/labels";
import type { ClubMessageClassLevel, ClubMessageStaffType } from "@/modules/club-messages/labels";

/**
 * Who a message goes to. At least one of `parents` and `staff` is on. `classLevels` limits the parents to those of
 * members in the chosen classes, and `staffTypes` limits the staff group; empty means everyone in that group.
 * `unitIds` is the hook for units (they do not exist yet): it must be empty today.
 */
export type ClubMessageAudience = {
  parents: boolean;
  staff: boolean;
  classLevels: ClubMessageClassLevel[];
  staffTypes: ClubMessageStaffType[];
  unitIds: string[];
};

/** Who may send: the club's director and deputy, the same capability that edits the club profile on Club settings. */
export function canSendClubMessages(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** The conference-local calendar date (YYYY-MM-DD) a message sent now counts for: the day of the daily limit. */
export function clubMessageDay(now: Date): string {
  return calendarDateIn(now, CONFERENCE_TIME_ZONE);
}

/** A count of people left out is shown only from this many up, so a small number cannot point at one person. */
export const LEFT_OUT_DISPLAY_MINIMUM = 3;

export function displayLeftOutCount(skipped: number): number {
  return skipped >= LEFT_OUT_DISPLAY_MINIMUM ? skipped : 0;
}

/** A fingerprint of what a send says and who it is for, so a retry with the same request id but other content is told apart. */
export function clubMessageContentHash(input: { subject: string; body: string; audience: Pick<ClubMessageAudience, "parents" | "staff" | "classLevels" | "staffTypes"> }) {
  return createHash("sha256").update(JSON.stringify([
    normalizeClubMessageSubject(input.subject),
    normalizeClubMessageBody(input.body),
    input.audience.parents,
    input.audience.staff,
    [...input.audience.classLevels].sort(),
    [...input.audience.staffTypes].sort(),
  ])).digest("hex");
}

/** One outbox key per message and address, so a repeat of the same message cannot queue a second copy to anyone. */
export function clubMessageIdempotencyKey(messageId: string, email: string) {
  return `club-message:${messageId}:${email.trim().toLowerCase()}`;
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export function hasControlCharacters(value: string) {
  return CONTROL_CHARS.test(value);
}

/** Normal line endings, trailing spaces trimmed from each line and no more than one blank line in a row. */
export function normalizeClubMessageBody(value: string) {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeClubMessageSubject(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

/** A person in the audience, as the preview and send count them. Addresses never leave the server. */
export type ClubMessageRecipient = { email: string; name: string };

/**
 * The words of one email: the club name in the subject so the recipient sees who it is from, the sender's text, and a
 * plain footer that says who sent it and why. Text only; the layout escapes it when it builds the HTML part.
 */
export function clubMessageEmail(input: { subject: string; body: string; clubName: string; senderName: string; canReply: boolean; productName: string }) {
  const club = input.clubName.trim();
  const sender = input.senderName.trim();
  const footer = [
    `Sent by ${sender || "your club's leader"} for ${club} through ${input.productName}.`,
    input.canReply ? "Reply to this email to answer the sender." : "",
    "To stop getting club messages, use the unsubscribe link at the end of this email.",
  ].filter(Boolean).join("\n");
  return {
    subject: `${club}: ${normalizeClubMessageSubject(input.subject)}`,
    bodyText: `${normalizeClubMessageBody(input.body)}\n\n${footer}`,
  };
}

/** What the delivery summary on the history says: counts by what happened to each queued email. */
export type ClubMessageDeliverySummary = { queued: number; sent: number; failed: number; suppressed: number; cancelled: number; bounced: number };

export const EMPTY_DELIVERY_SUMMARY: ClubMessageDeliverySummary = { queued: 0, sent: 0, failed: 0, suppressed: 0, cancelled: 0, bounced: 0 };

/** One queued email as the summary reads it: the outbox status and what the email provider reported afterwards. */
export type ClubMessageDeliveryState = string | { status: string; providerDeliveryStatus?: string | null };

/** True when an email was handed over but the provider later said it did not arrive (bounced or failed). */
export function didNotArrive(state: ClubMessageDeliveryState): boolean {
  if (typeof state === "string") return state === "FAILED";
  return state.status === "FAILED" || ((state.status === "SENT" || state.status === "CAPTURED") && (state.providerDeliveryStatus === "BOUNCED" || state.providerDeliveryStatus === "FAILED"));
}

/**
 * Groups outbox statuses into the words the history shows. CAPTURED (local development delivery) counts as sent. An
 * email the provider later reported as bounced counts as bounced, not sent, so the director is not told it arrived.
 */
export function summarizeDeliveryStatuses(states: readonly ClubMessageDeliveryState[]): ClubMessageDeliverySummary {
  const summary = { ...EMPTY_DELIVERY_SUMMARY };
  for (const state of states) {
    const status = typeof state === "string" ? state : state.status;
    if (status === "FAILED") summary.failed += 1;
    else if (didNotArrive(state)) summary.bounced += 1;
    else if (status === "SENT" || status === "CAPTURED") summary.sent += 1;
    else if (status === "SUPPRESSED") summary.suppressed += 1;
    else if (status === "CANCELLED") summary.cancelled += 1;
    else summary.queued += 1;
  }
  return summary;
}
