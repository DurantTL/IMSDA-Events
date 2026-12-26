import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { MESSAGE_TEMPLATE_KEYS } from "@/modules/communications/templates";
import { loadClearedMessageIds } from "@/modules/communications/cleared-delivery-problems";
import { normalizeSuppressionEmail } from "@/modules/communications/effective-delivery";
import {
  failedEmailKind,
  failedEmailReason,
  FAILED_EMAIL_KIND_LABELS,
  messageTypeLabel,
  readProviderReport,
  type FailedEmailList,
  type FailedEmailRow,
  type ProviderReportFacts,
} from "@/modules/communications/failed-email-model";
import { EMAIL_PROBLEM_WINDOW_DAYS } from "@/modules/system-admin/attention-model";
import { failedEmailWheres } from "@/modules/system-admin/email-problem-filters";

/** The most rows the page lists; the true total is still shown when there are more. */
export const FAILED_EMAIL_LIST_LIMIT = 200;

const select = {
  id: true,
  eventId: true,
  recipientEmail: true,
  recipientName: true,
  subjectSnapshot: true,
  templateKey: true,
  recipientKind: true,
  status: true,
  provider: true,
  providerDeliveryStatus: true,
  providerStatusAt: true,
  failedAt: true,
  lastError: true,
  metadata: true,
  updatedAt: true,
  event: { select: { name: true } },
  registration: { select: { clubRegistration: { select: { organization: { select: { name: true } } } } } },
  providerEvents: {
    where: { mappedDeliveryStatus: { in: ["BOUNCED", "FAILED", "COMPLAINED", "SUPPRESSED"] } },
    orderBy: { occurredAt: "desc" },
    take: 1,
    select: { eventType: true, payload: true },
  },
} satisfies Prisma.MessageOutboxSelect;

function organizationIdFromMetadata(metadata: unknown): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const value = (metadata as Record<string, unknown>).organizationId;
  return typeof value === "string" && value ? value : null;
}

/**
 * Every message the "failed email" count includes (`failedEmailWheres`, the same rule the bell, the home card and the
 * System health card use), newest first, with the provider's reason. Account email and other messages with no event are
 * included because the count includes them.
 */
export async function listFailedEmails(now = new Date(), limit = FAILED_EMAIL_LIST_LIMIT): Promise<FailedEmailList> {
  const prisma = getPrisma();
  const since = new Date(now.getTime() - EMAIL_PROBLEM_WINDOW_DAYS * 24 * 60 * 60_000);
  const [failedWhere, providerWhere] = failedEmailWheres(since, undefined, await loadClearedMessageIds(since));
  const [failedTotal, providerTotal, failedRows, providerRows] = await Promise.all([
    prisma.messageOutbox.count({ where: failedWhere }),
    prisma.messageOutbox.count({ where: providerWhere }),
    prisma.messageOutbox.findMany({ where: failedWhere, orderBy: [{ failedAt: "desc" }, { id: "desc" }], take: limit, select }),
    prisma.messageOutbox.findMany({ where: providerWhere, orderBy: [{ providerStatusAt: "desc" }, { id: "desc" }], take: limit, select }),
  ]);

  const merged = [...failedRows, ...providerRows]
    .map((row) => ({ row, at: row.providerStatusAt && row.providerDeliveryStatus && row.status !== "FAILED" ? row.providerStatusAt : row.failedAt ?? row.providerStatusAt ?? row.updatedAt }))
    .sort((left, right) => right.at.getTime() - left.at.getTime() || right.row.id.localeCompare(left.row.id))
    .slice(0, limit);

  const addresses = [...new Set(merged.map(({ row }) => normalizeSuppressionEmail(row.recipientEmail)))];
  const orgIds = [...new Set(merged.map(({ row }) => organizationIdFromMetadata(row.metadata)).filter((id): id is string => Boolean(id)))];
  const [suppressions, organizations] = await Promise.all([
    addresses.length > 0
      ? prisma.emailAddressSuppression.findMany({ where: { normalizedEmail: { in: addresses }, reenabledAt: null }, select: { normalizedEmail: true, reason: true } })
      : Promise.resolve([]),
    orgIds.length > 0 ? prisma.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
  ]);
  const suppressionByAddress = new Map(suppressions.map((item) => [item.normalizedEmail, item.reason]));
  const orgName = new Map(organizations.map((item) => [item.id, item.name]));

  const rows: FailedEmailRow[] = merged.map(({ row, at }) => {
    const stored = row.providerEvents[0];
    const report: ProviderReportFacts | null = stored ? readProviderReport(stored.eventType, stored.payload) : null;
    const kind = failedEmailKind(row);
    const orgId = organizationIdFromMetadata(row.metadata);
    return {
      id: row.id,
      recipientEmail: row.recipientEmail,
      recipientName: row.recipientName,
      subject: row.subjectSnapshot,
      messageType: messageTypeLabel(row.templateKey),
      kind,
      statusLabel: FAILED_EMAIL_KIND_LABELS[kind],
      reason: failedEmailReason({ status: row.status, providerDeliveryStatus: row.providerDeliveryStatus, lastError: row.lastError, provider: row.provider, report }),
      at: at.toISOString(),
      eventId: row.eventId,
      eventName: row.event?.name ?? null,
      clubName: row.registration?.clubRegistration?.organization.name ?? (orgId ? orgName.get(orgId) ?? null : null),
      provider: row.provider,
      suppression: suppressionByAddress.get(normalizeSuppressionEmail(row.recipientEmail)) ?? null,
      // Only where the event's delivery log really shows the message, and never for a spam complaint (do not write again).
      deliveryLogHref: row.eventId && kind !== "SPAM" && row.recipientKind !== "ACCOUNT" && (MESSAGE_TEMPLATE_KEYS as readonly string[]).includes(row.templateKey)
        ? `/communications?event=${encodeURIComponent(row.eventId)}&view=deliveries&status=FAILED`
        : null,
    };
  });

  return { windowDays: EMAIL_PROBLEM_WINDOW_DAYS, total: failedTotal + providerTotal, rows, generatedAt: now.toISOString() };
}
