import { getPrisma } from "@/lib/prisma";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import type { EventPermission } from "@/modules/access/permissions";
import {
  NO_TEMPLATE_VERSION_LABEL,
  NO_TIMELINE_FILTERS,
  timelineFilterWhere,
  type TimelineFilters,
  REGISTRATION_TIMELINE_LIMIT,
  TIMELINE_EXCLUDED_RECIPIENT_KINDS,
  WITHHELD_SUBJECT,
  contentVisibility,
  messageTypeLabel,
  recipientRoleLabel,
  type MessageContentClass,
  type TimelineRecipientRole,
  sendAgainRefusal,
  SUPERSEDING_STATUSES,
} from "@/modules/communications/timeline-domain";
import { findTimelineLinks, timelineLinkSelect, type TimelineLink } from "@/modules/communications/timeline-links";

/**
 * One row of a registration's communication timeline (#179). Read only: nothing here edits or deletes a message, and
 * a resend is a new row linked back to the one it repeats. `subject` and `bodyText` are decided on the server by
 * `contentVisibility`; a restricted row carries neither, so they never reach the browser.
 */
export type RegistrationTimelineRow = {
  id: string;
  templateKey: string;
  messageType: string;
  contentClass: MessageContentClass;
  /** True when the subject and text are withheld from this viewer. */
  contentWithheld: boolean;
  subject: string;
  bodyText: string | null;
  templateVersionNumber: number | null;
  templateVersionLabel: string;
  recipientName: string | null;
  recipientEmail: string;
  recipientRole: TimelineRecipientRole;
  senderName: string;
  replyTo: string | null;
  batch: { id: string; name: string } | null;
  /** The earlier message this one resends. */
  retryOfMessageId: string | null;
  /** Later messages that resent this one, oldest first. */
  resentByMessageIds: string[];
  status: string;
  providerDeliveryStatus: string | null;
  attemptCount: number;
  createdAt: string;
  capturedAt: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
  lastError: string | null;
  /** The announcement, scheduled email or invoice delivery behind this message that the viewer may open. */
  links: TimelineLink[];
  /** True when this viewer may send this failed message again. The server checks again when asked. */
  canSendAgain: boolean;
  /** The exact file versions this message sent; empty when its content is withheld. */
  documents: { filename: string; versionNumber: number; sentAs: "attachment" | "private link"; linkExpiresAt: string | null }[];
};

export type RegistrationTimeline = {
  rows: RegistrationTimelineRow[];
  limit: number;
  /** True when older messages exist beyond `limit`. */
  hasMore: boolean;
  /** The message types in this registration's whole history, for the type filter. */
  types: { key: string; label: string }[];
};

/** The registration's contact email as a new message would be addressed. */
export function registrationContactEmail(registration: { contactSnapshot?: unknown; accountHolderPerson?: { normalizedEmail: string | null } | null }) {
  const snapshot = registration.contactSnapshot;
  const email = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? (snapshot as Record<string, unknown>).email : null;
  return (typeof email === "string" && email.trim() ? email : registration.accountHolderPerson?.normalizedEmail ?? "").trim().toLowerCase();
}

const iso = (value: Date | null) => value?.toISOString() ?? null;

/** The time zone an event's date filters and export times are read in. */
export async function findEventTimeZone(eventId: string) {
  return (await getPrisma().event.findUnique({ where: { id: eventId }, select: { timezone: true } }))?.timezone ?? null;
}

/**
 * The communication timeline of one registration of one event, newest first. Only messages stamped with both this
 * event and this registration are read, so another event's history never appears. The viewer's permissions come from the
 * server-side session; they decide which rows keep their subject and text.
 */
export async function loadRegistrationTimeline(input: {
  eventId: string;
  registrationId: string;
  permissions: readonly EventPermission[];
  filters?: TimelineFilters;
  /** The event's time zone, which the date filters are read in. */
  timeZone?: string;
  limit?: number;
}): Promise<RegistrationTimeline | null> {
  const prisma = getPrisma();
  const registration = await prisma.registration.findFirst({ where: { id: input.registrationId, eventId: input.eventId }, select: { id: true, status: true, contactSnapshot: true, accountHolderPerson: { select: { normalizedEmail: true } } } });
  if (!registration) return null;
  const contactEmail = registrationContactEmail(registration);
  const maySend = input.permissions.includes("MANAGE_COMMUNICATIONS");
  const limit = input.limit ?? REGISTRATION_TIMELINE_LIMIT;
  const scope = {
    eventId: input.eventId,
    registrationId: input.registrationId,
    recipientKind: { notIn: [...TIMELINE_EXCLUDED_RECIPIENT_KINDS] },
  };
  const conditions = timelineFilterWhere(input.filters ?? NO_TIMELINE_FILTERS, input.timeZone ?? CONFERENCE_TIME_ZONE);
  const rows = await prisma.messageOutbox.findMany({
    where: conditions.length > 0 ? { ...scope, AND: conditions } : scope,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: {
      id: true,
      eventId: true,
      templateKey: true,
      recipientKind: true,
      recipientEmail: true,
      recipientName: true,
      senderNameSnapshot: true,
      replyToEmailSnapshot: true,
      subjectSnapshot: true,
      bodyTextSnapshot: true,
      status: true,
      providerDeliveryStatus: true,
      attemptCount: true,
      retryOfMessageId: true,
      capturedAt: true,
      sentAt: true,
      deliveredAt: true,
      failedAt: true,
      lastError: true,
      createdAt: true,
      templateVersion: { select: { versionNumber: true } },
      retries: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true } },
      ...timelineLinkSelect,
      files: {
        where: { disposition: { in: ["ATTACHMENT", "LINK"] } },
        orderBy: { position: "asc" },
        select: { disposition: true, linkExpiresAt: true, file: { select: { filename: true, versionNumber: true } } },
      },
    },
  });
  const types = await prisma.messageOutbox.findMany({ where: scope, distinct: ["templateKey"], select: { templateKey: true } });

  const shown = rows.slice(0, limit);
  const links = await findTimelineLinks(shown, input.permissions);
  // Read apart from the rows: a filter or the limit must not hide the newer email that makes one out of date.
  const later = maySend && shown.some((row) => row.status === "FAILED")
    ? await prisma.messageOutbox.findMany({
        where: { eventId: input.eventId, registrationId: input.registrationId, status: { in: [...SUPERSEDING_STATUSES] } },
        select: { templateKey: true, recipientEmail: true, createdAt: true },
      })
    : [];
  const hasLaterSameType = (row: { templateKey: string; recipientEmail: string; createdAt: Date }) => later.some((other) => (
    other.templateKey === row.templateKey
    && other.recipientEmail.toLowerCase() === row.recipientEmail.toLowerCase()
    && other.createdAt > row.createdAt
  ));
  return {
    rows: shown.map((row) => {
      const visibility = contentVisibility(row.templateKey, input.permissions);
      const withheld = !visibility.showBody || !visibility.showSubject;
      const versionNumber = row.templateVersion?.versionNumber ?? null;
      return {
        id: row.id,
        templateKey: row.templateKey,
        messageType: messageTypeLabel(row.templateKey),
        contentClass: visibility.contentClass,
        contentWithheld: withheld,
        subject: visibility.showSubject ? row.subjectSnapshot : WITHHELD_SUBJECT,
        bodyText: visibility.showBody ? row.bodyTextSnapshot : null,
        templateVersionNumber: versionNumber,
        templateVersionLabel: versionNumber === null ? NO_TEMPLATE_VERSION_LABEL : `Version ${versionNumber}`,
        recipientName: row.recipientName,
        recipientEmail: row.recipientEmail,
        recipientRole: recipientRoleLabel(row.recipientKind),
        senderName: row.senderNameSnapshot,
        replyTo: row.replyToEmailSnapshot,
        batch: row.scheduledEmailRecipient?.batch ?? null,
        retryOfMessageId: row.retryOfMessageId,
        resentByMessageIds: row.retries.map((retry) => retry.id),
        status: row.status,
        providerDeliveryStatus: row.providerDeliveryStatus,
        attemptCount: row.attemptCount,
        createdAt: row.createdAt.toISOString(),
        capturedAt: iso(row.capturedAt),
        sentAt: iso(row.sentAt),
        deliveredAt: iso(row.deliveredAt),
        failedAt: iso(row.failedAt),
        links: links.get(row.id) ?? [],
        canSendAgain: maySend && sendAgainRefusal({ ...row, currentContactEmail: contactEmail, hasResend: row.retries.length > 0, registrationStatus: registration.status, hasLaterSameType: hasLaterSameType(row) }) === null,
        // A delivery error can quote the message, so a withheld row keeps only its status.
        lastError: withheld ? null : row.lastError,
        documents: withheld ? [] : (row.files ?? []).map((link) => ({
          filename: link.file.filename,
          versionNumber: link.file.versionNumber,
          sentAs: link.disposition === "LINK" ? "private link" as const : "attachment" as const,
          linkExpiresAt: iso(link.linkExpiresAt),
        })),
      };
    }),
    limit,
    hasMore: rows.length > limit,
    types: (types ?? []).map((type) => ({ key: type.templateKey, label: messageTypeLabel(type.templateKey) })).sort((a, b) => a.label.localeCompare(b.label)),
  };
}
