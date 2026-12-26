import type { EventPermission } from "@/modules/access/permissions";
import { isCalendarDate, addDays } from "@/modules/calendar/domain";
import { zonedLocalToDate } from "@/modules/events/content-countdown";
import { isScheduledEmailMetadata } from "@/modules/communications/retry-failed-domain";

/**
 * Communication timeline policy (#179): which parts of a recorded message a viewer may be shown. Pure, so the same
 * decision is made (and tested) before anything is serialized. The loaders call it on the server; the client only
 * receives what it allows.
 */

/** `HEALTH`: the message is about a health record, so its text is shown only to people who may read health information. */
export type MessageContentClass = "HEALTH" | "ORDINARY";

/** Template keys whose messages are about health records. Add a key here when a new health message is introduced. */
const healthTemplateKeys: ReadonlySet<string> = new Set(["HEALTH_RECORD_LINK"]);

export function messageContentClass(templateKey: string): MessageContentClass {
  return healthTemplateKeys.has(templateKey) ? "HEALTH" : "ORDINARY";
}

export type ContentVisibility = {
  contentClass: MessageContentClass;
  showSubject: boolean;
  showBody: boolean;
};

/** What the viewer may see of one message's subject and body, given the permissions they hold for the event. */
export function contentVisibility(templateKey: string, permissions: readonly EventPermission[]): ContentVisibility {
  const contentClass = messageContentClass(templateKey);
  if (contentClass === "HEALTH" && !permissions.includes("VIEW_HEALTH_INFORMATION")) {
    return { contentClass, showSubject: false, showBody: false };
  }
  return { contentClass, showSubject: true, showBody: true };
}

/** The subject shown in place of a withheld one. */
export const WITHHELD_SUBJECT = "Health record message";

export type TimelineRecipientRole = "Registrant" | "Staff notice" | "Billing contact" | "Club director" | "Account email";

/** Recipient kinds that never appear on a timeline: test sends and account email belong to no registration's history. */
export const TIMELINE_EXCLUDED_RECIPIENT_KINDS = ["TEST", "ACCOUNT"] as const;

export function recipientRoleLabel(kind: string): TimelineRecipientRole {
  switch (kind) {
    case "INTERNAL": return "Staff notice";
    case "BILLING_CONTACT": return "Billing contact";
    case "CLUB_DIRECTOR": return "Club director";
    case "ACCOUNT": return "Account email";
    default: return "Registrant";
  }
}

/** A readable message type: "REGISTRATION_CONFIRMATION_PAID" becomes "Registration Confirmation Paid". */
export function messageTypeLabel(templateKey: string): string {
  return templateKey.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export const NO_TEMPLATE_VERSION_LABEL = "Written for this send";

export const REGISTRATION_TIMELINE_LIMIT = 50;
export const PERSON_COMMUNICATIONS_LIMIT = 100;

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

/** Newest first, with the id as the tie-break so the order is stable. */
export function newestFirst<T extends { createdAt: Date | string; id: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const left = new Date(a.createdAt).valueOf();
    const right = new Date(b.createdAt).valueOf();
    if (left !== right) return right - left;
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

export type DeliveryTone = "green" | "coral" | "purple" | "gold";

export type DeliverySource = {
  status: string;
  providerDeliveryStatus: string | null;
  createdAt: string;
  capturedAt: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
};

/** The delivery label, tone and the date it refers to, as the registration page has always shown them. */
export function messageDeliverySummary(record: DeliverySource): { label: string; tone: DeliveryTone; date: string | null } {
  if (record.providerDeliveryStatus === "DELIVERED") {
    return { label: "Delivered", tone: "green", date: record.deliveredAt };
  }
  if (
    record.providerDeliveryStatus === "BOUNCED"
    || record.providerDeliveryStatus === "FAILED"
    || record.providerDeliveryStatus === "COMPLAINED"
    || record.providerDeliveryStatus === "SUPPRESSED"
    || record.status === "FAILED"
    || record.status === "SUPPRESSED"
    || record.status === "CANCELLED"
  ) {
    return {
      label: messageTypeLabel(record.providerDeliveryStatus ?? record.status),
      tone: "coral",
      date: record.failedAt ?? record.createdAt,
    };
  }
  if (record.status === "SENT") return { label: "Sent", tone: "green", date: record.sentAt };
  if (record.status === "CAPTURED") return { label: "Captured locally", tone: "purple", date: record.capturedAt };
  return { label: record.status === "PROCESSING" ? "Processing" : "Queued", tone: "gold", date: record.createdAt };
}

/** The delivery filter's choices. Each matches what `messageDeliverySummary` shows. */
export const TIMELINE_DELIVERY_FILTERS = [
  { value: "delivered", label: "Delivered" },
  { value: "sent", label: "Sent" },
  { value: "waiting", label: "Waiting to send" },
  { value: "problem", label: "Not delivered" },
  { value: "captured", label: "Captured locally" },
] as const;

export type TimelineDeliveryFilter = (typeof TIMELINE_DELIVERY_FILTERS)[number]["value"];

/** What a timeline is narrowed to. Empty strings mean "any". There is no text search, so a withheld subject can't be probed. */
export type TimelineFilters = { type: string; delivery: TimelineDeliveryFilter | ""; since: string; until: string };

export const NO_TIMELINE_FILTERS: TimelineFilters = { type: "", delivery: "", since: "", until: "" };

/** Query values as filters; anything that is not a known choice or a real date is ignored. */
export function parseTimelineFilters(get: (name: keyof TimelineFilters) => string | null | undefined): TimelineFilters {
  const type = get("type") ?? "";
  const delivery = get("delivery") ?? "";
  const date = (value: string | null | undefined) => (value && isCalendarDate(value) ? value : "");
  return {
    type: /^[A-Z0-9_]{1,80}$/.test(type) ? type : "",
    delivery: TIMELINE_DELIVERY_FILTERS.find((choice) => choice.value === delivery)?.value ?? "",
    since: date(get("since")),
    until: date(get("until")),
  };
}

/** The registration page's own address names for the history filters (rule B2), prefixed so they can't meet the list's. */
export const REGISTRATION_FILTER_PARAMS = { type: "emailType", delivery: "emailDelivery", since: "emailSince", until: "emailUntil" } as const satisfies Record<keyof TimelineFilters, string>;

/** Address updates that set (or, for empty values, remove) the registration history filters. */
export function registrationFilterAddress(filters: TimelineFilters) {
  return Object.fromEntries(Object.entries(REGISTRATION_FILTER_PARAMS).map(([name, param]) => [param, filters[name as keyof TimelineFilters]]));
}

/** The filters as a query string without the leading "?", empty ones left out. */
export function timelineFilterQuery(filters: TimelineFilters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== "")).toString();
}

const PROBLEM_PROVIDER = ["BOUNCED", "FAILED", "COMPLAINED", "SUPPRESSED"] as const;
const PROBLEM_STATUS = ["FAILED", "SUPPRESSED", "CANCELLED"] as const;

/** The filters as conditions to add beside a query's own scope. Dates are whole days in `timeZone`. */
export function timelineFilterWhere(filters: TimelineFilters, timeZone: string) {
  const conditions: Record<string, unknown>[] = [];
  if (filters.type) conditions.push({ templateKey: filters.type });
  const from = filters.since ? zonedLocalToDate(`${filters.since}T00:00`, timeZone) : null;
  const before = filters.until ? zonedLocalToDate(`${addDays(filters.until, 1)}T00:00`, timeZone) : null;
  if (from) conditions.push({ createdAt: { gte: from } });
  if (before) conditions.push({ createdAt: { lt: before } });
  if (filters.delivery) {
    // A provider answer of delivered or a problem outranks the queue status, as the label does.
    const noProviderVerdict = { OR: [{ providerDeliveryStatus: null }, { providerDeliveryStatus: { in: ["ACCEPTED", "SENT"] } }] };
    if (filters.delivery === "delivered") conditions.push({ providerDeliveryStatus: "DELIVERED" });
    else if (filters.delivery === "problem") {
      conditions.push({ OR: [{ providerDeliveryStatus: { in: [...PROBLEM_PROVIDER] } }, { AND: [noProviderVerdict, { status: { in: [...PROBLEM_STATUS] } }] }] });
    } else {
      const status = filters.delivery === "sent" ? ["SENT"] : filters.delivery === "captured" ? ["CAPTURED"] : ["PENDING", "PROCESSING"];
      conditions.push(noProviderVerdict, { status: { in: status } });
    }
  }
  return conditions;
}

/** The most rows one export holds. A longer history says so in the file. */
export const TIMELINE_EXPORT_LIMIT = 2000;
