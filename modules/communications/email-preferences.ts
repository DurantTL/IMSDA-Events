import { createHash, createHmac } from "node:crypto";

/**
 * Announcement opt-outs (#838), the pure half.
 *
 * Only event announcements (and, since #164, the reminder to finish an unsubmitted club registration) can be opted out of. Confirmations, receipts, waitlist and transfer notices, balance
 * reminders and safety or schedule-change notices always go, so nothing here applies to any other template.
 *
 * The preference lives on the normalised email address, so it follows the address across registrations and events.
 * An opt-out covers one event's announcements, one club's messages (#2085), or all IMAdventist announcements.
 *
 * The unsubscribe link carries an opaque token: 32 bytes of HMAC-SHA256 output (keyed from the same secret as private
 * registration links, under its own domain prefix) and nothing readable. It holds no address, event, registration id or
 * name, so nothing sensitive reaches a request log, a path or a header. Which address and event it is for is recorded in
 * `EmailUnsubscribeToken`, by the token's hash, when the announcement is delivered; the link is looked up, so it also
 * keeps working after the signing secret is rotated. The page shows the address masked.
 */

export type AnnouncementOptOutScope = "EVENT" | "ALL" | "CLUB";

export const ANNOUNCEMENT_OPT_OUT_TEMPLATE_KEY = "EVENT_ANNOUNCEMENT";

/** The reminder (#164) to a club's directors that a club registration is started but not submitted. Event-scoped, and opt-out eligible like an announcement. */
export const CLUB_DRAFT_REMINDER_OPT_OUT_TEMPLATE_KEY = "CLUB_DRAFT_REMINDER";

/**
 * The reminder (#1700) to a club's role holders that a club calendar item is coming up. Event-less mail, like the deadline
 * reminder, and it honours an opt-out of ALL IMAdventist announcements (never an event-scoped one, which has no event
 * here), both when queued and again at delivery. Not in `isOptOutEligibleTemplate`: that list is for event-scoped mail
 * with an unsubscribe link and the audience picker.
 */
export const CLUB_CALENDAR_REMINDER_TEMPLATE_KEY = "CLUB_CALENDAR_REMINDER";

/**
 * A message a club's director or deputy sent to the club's own people (#1691). Event-less mail like the calendar
 * reminder: it honours an opt-out of ALL IMAdventist announcements, when the audience is counted and again at delivery.
 * Not in `isOptOutEligibleTemplate`, for the same reason.
 */
export const CLUB_MESSAGE_TEMPLATE_KEY = "CLUB_MESSAGE";

/** The deadline reminder (#910): event-less mail to club role holders and Area Coordinators. */
export const DEADLINE_REMINDER_TEMPLATE_KEY = "DEADLINE_REMINDER";

/**
 * Whether deadline reminders honour an opt-out of ALL IMAdventist announcements, both when staff preview and send a
 * batch and again at delivery. The one switch for that decision. Deadlines count as essential (owner decision, #915),
 * so it is false: reminders go to everyone, and only provider suppression (bounces, complaints) stops one.
 */
export function deadlineRemindersHonourAnnouncementOptOut() {
  return false;
}

/** Only these template keys can be opted out of. Everything else is sent regardless. */
export function isOptOutEligibleTemplate(templateKey: string) {
  return templateKey === ANNOUNCEMENT_OPT_OUT_TEMPLATE_KEY || templateKey === CLUB_DRAFT_REMINDER_OPT_OUT_TEMPLATE_KEY;
}

export function normalizeEmailAddress(value: string) {
  return value.trim().toLowerCase();
}

/** `jo***@example.org`: enough for a person to recognise their own address, not enough to harvest it. */
export function maskEmailAddress(email: string) {
  const [local = "", domain = ""] = normalizeEmailAddress(email).split("@");
  if (!domain) return "***";
  const visible = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return `${visible}***@${domain}`;
}

export function optOutScopeKey(scope: AnnouncementOptOutScope, eventId: string, organizationId = "") {
  if (scope === "ALL") return "ALL";
  if (scope === "CLUB") return `club:${organizationId}`;
  return eventId;
}

export type AnnouncementOptOutRow = {
  normalizedEmail: string;
  scope: AnnouncementOptOutScope;
  eventId: string | null;
  organizationId?: string | null;
};

/**
 * The opt-out that applies to an address for one message, if any. A global opt-out is reported in preference to a
 * narrower one because it is the wider choice. An event announcement passes its event id and is never stopped by a club
 * opt-out; a club message passes its club's id (and no event) and is stopped only by ALL or that club's own opt-out.
 */
export function announcementOptOutFor(
  rows: readonly AnnouncementOptOutRow[],
  email: string,
  eventId: string,
  organizationId = "",
): AnnouncementOptOutScope | null {
  const normalized = normalizeEmailAddress(email);
  let match: AnnouncementOptOutScope | null = null;
  for (const row of rows) {
    if (row.normalizedEmail !== normalized) continue;
    if (row.scope === "ALL") return "ALL";
    if (row.scope === "EVENT" && eventId && row.eventId === eventId) match = "EVENT";
    if (row.scope === "CLUB" && organizationId && !eventId && row.organizationId === organizationId) match = "CLUB";
  }
  return match;
}

export const ANNOUNCEMENT_OPT_OUT_REASON = {
  EVENT: "Opted out of this event's announcements",
  ALL: "Opted out of all IMAdventist announcements",
  CLUB: "Opted out of this club's messages",
} as const satisfies Record<AnnouncementOptOutScope, string>;

/** Why a deadline reminder was not sent, as recorded on the outbox row. */
export function reminderOptOutSkipMessage(scope: AnnouncementOptOutScope) {
  return `${ANNOUNCEMENT_OPT_OUT_REASON[scope]}; the deadline reminder was not sent.`;
}

/** Why an unfinished-registration reminder was not sent, as recorded on the outbox row (#164). */
export function clubDraftReminderOptOutSkipMessage(scope: AnnouncementOptOutScope) {
  return `${ANNOUNCEMENT_OPT_OUT_REASON[scope]}; the registration reminder was not sent.`;
}

/** Why a club calendar reminder was not sent, as recorded on the outbox row (#1700). */
export function clubCalendarReminderOptOutSkipMessage(scope: AnnouncementOptOutScope) {
  return `${ANNOUNCEMENT_OPT_OUT_REASON[scope]}; the club calendar reminder was not sent.`;
}

/** Why a club message was not sent, as recorded on the outbox row (#1691). */
export function clubMessageOptOutSkipMessage(scope: AnnouncementOptOutScope) {
  return `${ANNOUNCEMENT_OPT_OUT_REASON[scope]}; the club message was not sent.`;
}

/** Why a message was not sent, as recorded on the outbox row. */
export function announcementOptOutSkipMessage(scope: AnnouncementOptOutScope) {
  return `${ANNOUNCEMENT_OPT_OUT_REASON[scope]}; the announcement was not sent.`;
}

// ---------------------------------------------------------------------------------------------------------------
// Opaque tokens
// ---------------------------------------------------------------------------------------------------------------

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** The current signing secret. Rotating it only changes the tokens issued from then on; issued ones are looked up. */
export function unsubscribeSigningSecret(env: Record<string, string | undefined> = process.env): string {
  const configured = env.MANAGE_LINK_DERIVATION_SECRET?.trim();
  if (configured && configured.length >= 32) return configured;
  if (env.NODE_ENV === "production") {
    throw new Error("MANAGE_LINK_DERIVATION_SECRET must contain at least 32 characters before unsubscribe links can be issued.");
  }
  return "imsda-events-local-registration-link-secret-2026";
}

/** `organizationId` is set only on a club message's link (#2085); an event link and an older club link have none. */
export type UnsubscribeTokenSubject = { email: string; eventId: string; organizationId?: string };

/**
 * The token for an address and an event: the same inputs always give the same token (so a retried delivery reuses its
 * row), and it cannot be computed without the secret. It is opaque; see `EmailUnsubscribeToken` for what it means.
 */
export function deriveUnsubscribeToken(subject: UnsubscribeTokenSubject, secret = unsubscribeSigningSecret()) {
  const email = normalizeEmailAddress(subject.email);
  // A club link is a different token from the address's event-less link, so the two never share a row.
  const material = subject.organizationId
    ? `imsda:announcement-unsubscribe:v3:club:${email}\u0000${subject.organizationId}`
    : `imsda:announcement-unsubscribe:v2:${email}\u0000${subject.eventId}`;
  return createHmac("sha256", secret).update(material).digest("base64url");
}

export function isWellFormedUnsubscribeToken(token: unknown): token is string {
  return typeof token === "string" && TOKEN_PATTERN.test(token);
}

/** What is stored in place of a token. */
export function hashUnsubscribeToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function unsubscribePagePath(token: string) {
  return `/unsubscribe/${token}`;
}

/** The RFC 8058 endpoint: the List-Unsubscribe header's URL. A GET sends a person on to the page. */
export function unsubscribeApiPath(token: string) {
  return `/api/public/unsubscribe/${token}`;
}

/**
 * Gmail and Yahoo only honour an https one-click URL. In production a base URL that is not https therefore sends no
 * List-Unsubscribe headers (the body link still works); elsewhere, such as local development, they are sent anyway so
 * the headers can be seen.
 */
export function unsubscribeHeadersAllowed(baseUrl: string, nodeEnv: string | undefined) {
  return new URL(baseUrl).protocol === "https:" || nodeEnv !== "production";
}
