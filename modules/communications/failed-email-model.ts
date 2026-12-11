import type { EmailSuppressionReason } from "@prisma/client";

/**
 * The pure half of the failed email list (System management > Email > Failed email). It turns one stored message plus
 * the provider's report into the plain words staff read. The list is built on the same rule as the bell count
 * (`failedEmailWheres`), so the number staff click and the rows they land on always match.
 */

export type FailedEmailKind = "BOUNCED" | "SPAM" | "FAILED";

/** The latest provider report kept for a message: only the strings the list shows, never an address. */
export type ProviderReportFacts = {
  eventType: string;
  /** SES: bounceType (Permanent, Transient, Undetermined). Resend: bounce.type. */
  bounceType: string | null;
  bounceSubType: string | null;
  /** Resend's own sentence about the bounce or failure, when it sent one. */
  providerMessage: string | null;
};

export type FailedEmailRowInput = {
  status: string;
  providerDeliveryStatus: string | null;
  lastError: string | null;
  provider: string | null;
  report: ProviderReportFacts | null;
};

const MAX_TEXT = 300;

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/** Reads the facts the list shows out of a stored provider event payload (SES or Resend). Unknown shapes give nulls. */
export function readProviderReport(eventType: string, payload: unknown): ProviderReportFacts {
  const root = payload && typeof payload === "object" && !Array.isArray(payload) ? payload as Record<string, unknown> : {};
  const data = root.data && typeof root.data === "object" && !Array.isArray(root.data) ? root.data as Record<string, unknown> : {};
  const bounce = data.bounce && typeof data.bounce === "object" && !Array.isArray(data.bounce) ? data.bounce as Record<string, unknown> : {};
  const failed = data.failed && typeof data.failed === "object" && !Array.isArray(data.failed) ? data.failed as Record<string, unknown> : {};
  return {
    eventType,
    bounceType: clean(root.bounceType) ?? clean(bounce.type),
    bounceSubType: clean(root.bounceSubType) ?? clean(bounce.subType),
    providerMessage: clean(bounce.message) ?? clean(failed.reason),
  };
}

export function failedEmailKind(row: Pick<FailedEmailRowInput, "status" | "providerDeliveryStatus">): FailedEmailKind {
  if (row.providerDeliveryStatus === "COMPLAINED") return "SPAM";
  if (row.providerDeliveryStatus === "BOUNCED") return "BOUNCED";
  return "FAILED";
}

export const FAILED_EMAIL_KIND_LABELS: Record<FailedEmailKind, string> = {
  BOUNCED: "Bounced",
  SPAM: "Marked as spam",
  FAILED: "Failed to send",
};

const BOUNCE_SUBTYPE_WORDS: Record<string, string> = {
  general: "the receiving server refused it",
  nosuchuser: "the mailbox does not exist",
  mailboxfull: "the mailbox is full",
  messagetoolarge: "the message was too large",
  contentrejected: "the receiving server rejected the content",
  attachmentrejected: "the receiving server rejected an attachment",
  suppressed: "the provider already had this address on its block list",
  onaccountsuppressionlist: "the provider already had this address on its block list",
};

/** One or two plain sentences saying why, from what the provider reported. Falls back to what was stored on the message. */
export function failedEmailReason(row: FailedEmailRowInput): string {
  const parts: string[] = [];
  const kind = failedEmailKind(row);
  const report = row.report;
  if (kind === "SPAM") {
    parts.push("The recipient reported this message as spam.");
  } else if (kind === "BOUNCED") {
    const type = report?.bounceType?.toLowerCase() ?? null;
    const subKey = report?.bounceSubType?.toLowerCase().replace(/[^a-z]/g, "") ?? null;
    const why = subKey ? BOUNCE_SUBTYPE_WORDS[subKey] ?? report?.bounceSubType ?? null : null;
    const kindWord = type === "transient" ? "A temporary bounce" : type === "undetermined" ? "A bounce of unknown kind" : "A permanent bounce";
    parts.push(`${kindWord}${why ? `: ${why}` : ""}.`);
  } else if (row.lastError) {
    parts.push(row.lastError);
  } else if (report?.eventType) {
    parts.push("The provider reported that it could not send this message.");
  } else {
    parts.push("The message could not be sent.");
  }
  if (report?.providerMessage) parts.push(`Provider said: ${report.providerMessage}`);
  else if (kind === "BOUNCED" && row.lastError && !parts[0]!.includes(row.lastError)) parts.push(row.lastError);
  if (row.provider && !report) parts.push(`No detail was sent back by ${row.provider === "SES" ? "Amazon SES" : "Resend"}.`);
  return parts.join(" ");
}

/** "REGISTRATION_CONFIRMATION_PAID" -> "Registration confirmation paid", a readable fallback for every template key. */
export function messageTypeLabel(templateKey: string): string {
  const words = templateKey.toLowerCase().split("_").join(" ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export type FailedEmailRow = {
  id: string;
  recipientEmail: string;
  recipientName: string | null;
  subject: string;
  messageType: string;
  kind: FailedEmailKind;
  statusLabel: string;
  reason: string;
  /** ISO time the failure or provider report was recorded. */
  at: string;
  eventId: string | null;
  eventName: string | null;
  clubName: string | null;
  provider: string | null;
  suppression: EmailSuppressionReason | null;
  /** The event delivery log, where a message of an event can be sent again. Null for account email. */
  deliveryLogHref: string | null;
};

export type FailedEmailList = {
  windowDays: number;
  /** The true number the bell counts; may be larger than `rows.length` when the list is capped. */
  total: number;
  rows: FailedEmailRow[];
  generatedAt: string;
};
