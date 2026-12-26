/**
 * Which timeline emails may be sent again (#179). Kept apart from `timeline-domain.ts`, which the browser loads: this
 * reads the retry rules, which are server code.
 */
import { isScheduledEmailMetadata } from "@/modules/communications/retry-failed-domain";

/**
 * The message types a failed message of can be sent again from the timeline. A list of what is allowed, so a new type
 * is left out until someone decides. Left out on purpose: anything that carries a one-time or security link (access
 * recovery, account, sign-in, invitations) or is about health; balance reminders (the amount may be out of date);
 * invoices (resent from Finance) and lodging notices (sent again by their own staff actions); transfer notices; staff
 * copies. Confirmations have their own "Resend confirmation" action.
 */
export const TIMELINE_SEND_AGAIN_TEMPLATE_KEYS: ReadonlySet<string> = new Set([
  "REGISTRATION_CONFIRMATION_ORGANIZATION_BILLED",
  "REGISTRATION_UPDATED",
  "REGISTRATION_CONTACT_UPDATED",
  "REGISTRATION_CANCELLED",
  "REGISTRATION_REACTIVATED",
  "WAITLIST_JOINED",
  "WAITLIST_PROMOTED",
  "WAITLIST_REMOVED",
  "ATTENDEE_SUBSTITUTED",
  "PAYMENT_RECEIPT",
  "MERCHANDISE_RECEIPT",
  "REFUND_NOTICE",
  "CANCELLATION_REQUEST_RECEIVED",
  "CANCELLATION_REQUEST_UPDATED",
  "EVENT_ANNOUNCEMENT",
  "CUSTOM_MESSAGE",
]);

/**
 * What the registration's status must be for a message about that status to still be true. Types not listed (receipts,
 * refund notices, cancellation request notices, announcements, custom messages) may go whatever the status.
 */
const ACTIVE_STATUSES = ["SUBMITTED", "CONFIRMED"] as const;
const SEND_AGAIN_STATUSES: Readonly<Record<string, readonly string[]>> = {
  REGISTRATION_CANCELLED: ["CANCELLED"],
  WAITLIST_REMOVED: ["CANCELLED"],
  WAITLIST_JOINED: ["WAITLISTED"],
  WAITLIST_PROMOTED: ACTIVE_STATUSES,
  REGISTRATION_REACTIVATED: ACTIVE_STATUSES,
  // Answer updates are sent to waitlisted registrations too.
  REGISTRATION_UPDATED: [...ACTIVE_STATUSES, "WAITLISTED"],
  REGISTRATION_CONFIRMATION_ORGANIZATION_BILLED: ACTIVE_STATUSES,
  REGISTRATION_CONTACT_UPDATED: [...ACTIVE_STATUSES, "WAITLISTED"],
  ATTENDEE_SUBSTITUTED: [...ACTIVE_STATUSES, "WAITLISTED"],
};

/**
 * Messages that state where a registration stands, so a later one of the same type replaces an earlier one. Receipts,
 * refund notices, announcements and custom messages are each their own item.
 */
const REPLACED_BY_LATER_KEYS: ReadonlySet<string> = new Set([
  "REGISTRATION_UPDATED",
  "REGISTRATION_CONTACT_UPDATED",
  "REGISTRATION_CANCELLED",
  "REGISTRATION_REACTIVATED",
  "REGISTRATION_CONFIRMATION_ORGANIZATION_BILLED",
  "WAITLIST_JOINED",
  "WAITLIST_PROMOTED",
  "WAITLIST_REMOVED",
  "CANCELLATION_REQUEST_RECEIVED",
  "CANCELLATION_REQUEST_UPDATED",
]);

/** A later email in one of these states counts as having replaced an earlier one. */
const SUPERSEDING_STATUSES = ["PENDING", "PROCESSING", "SENT", "CAPTURED"] as const;

/**
 * Staff invitation and general link emails, whatever template they were recorded under: some carry a private link, the
 * rest are status notices with their own workflow.
 */
function isInvitationOrGeneralLinkMetadata(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const value = metadata as Record<string, unknown>;
  return Boolean(value.staffInvitationId) || (typeof value.trigger === "string" && /^(STAFF_INVITATION|GENERAL_LINK)_/.test(value.trigger));
}

type ResendHistory = {
  id: string;
  retryOfMessageId: string | null;
  templateKey: string;
  recipientEmail: string;
  status: string;
  createdAt: Date;
  metadata: unknown;
};

/** The original a retry copy descends from (itself when it is not a copy). */
function rootOf<T extends { id: string; retryOfMessageId: string | null }>(message: T, byId: ReadonlyMap<string, T>): T {
  const seen = new Set<string>();
  let current = message;
  while (current.retryOfMessageId && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.retryOfMessageId);
    if (!parent) break;
    current = parent;
  }
  return current;
}

/**
 * What the registration's whole history says about one message. A retry copy is dated by its original, so sending an old
 * email again never makes it look newer than what was written after it. `history` is every message of the registration.
 */
export function resendHistoryFacts(source: ResendHistory, history: readonly ResendHistory[]) {
  const byId = new Map([...history, source].map((message) => [message.id, message]));
  const root = rootOf(source, byId);
  const email = source.recipientEmail.toLowerCase();
  const hasLaterSameType = history.some((other) => {
    if (other.templateKey !== source.templateKey || other.recipientEmail.toLowerCase() !== email) return false;
    // A newer original that failed still replaces this one: it is the one to send.
    const counts = (SUPERSEDING_STATUSES as readonly string[]).includes(other.status) || (other.status === "FAILED" && !other.retryOfMessageId);
    return counts && rootOf(other, byId).createdAt > root.createdAt;
  });
  return { rootMetadata: root.metadata, hasLaterSameType };
}

/** The columns `resendHistoryFacts` reads. */
export const resendHistorySelect = {
  id: true,
  retryOfMessageId: true,
  templateKey: true,
  recipientEmail: true,
  status: true,
  createdAt: true,
  metadata: true,
} as const;

/** Why this message may not be sent again, or `null` when it may. */
export function sendAgainRefusal(message: {
  templateKey: string;
  recipientKind: string;
  recipientEmail: string;
  /** The registration's contact email now. A private link must not go to a former contact. */
  currentContactEmail: string;
  status: string;
  providerDeliveryStatus: string | null;
  metadata: unknown;
  /** The original's, for a retry copy, which does not keep the marker. */
  rootMetadata?: unknown;
  hasResend: boolean;
  registrationStatus: string;
  /** A newer email of the same type to the same address for this registration was sent, captured or queued. */
  hasLaterSameType: boolean;
}): string | null {
  if (!TIMELINE_SEND_AGAIN_TEMPLATE_KEYS.has(message.templateKey) || message.recipientKind !== "REGISTRANT") {
    return "This kind of email cannot be sent again from here.";
  }
  if (isInvitationOrGeneralLinkMetadata(message.metadata) || isInvitationOrGeneralLinkMetadata(message.rootMetadata)) {
    return "Invitation and general link emails cannot be sent again from here.";
  }
  if (isScheduledEmailMetadata(message.metadata)) return "A scheduled email is retried only by its schedule.";
  if (message.status !== "FAILED" || ["DELIVERED", "BOUNCED", "COMPLAINED", "SUPPRESSED"].includes(message.providerDeliveryStatus ?? "")) {
    return "Only an email that failed to send can be sent again.";
  }
  if (message.hasResend) return "This email already has a newer copy. Use that one.";
  if (message.recipientEmail.trim().toLowerCase() !== message.currentContactEmail.trim().toLowerCase()) {
    return "The registration's contact email has changed since this email. Send a new email instead.";
  }
  if (message.hasLaterSameType && REPLACED_BY_LATER_KEYS.has(message.templateKey)) return "A newer email of this kind has already gone to this address. Send a new email instead.";
  const statuses = SEND_AGAIN_STATUSES[message.templateKey];
  if (statuses && !statuses.includes(message.registrationStatus)) {
    return "The registration has changed since this email, so it is out of date. Send a new email instead.";
  }
  return null;
}
