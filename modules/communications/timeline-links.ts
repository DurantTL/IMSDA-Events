import { getPrisma } from "@/lib/prisma";
import type { EventPermission } from "@/modules/access/permissions";

/**
 * Where a timeline row can be followed to (#179): its announcement, its scheduled email and its invoice delivery
 * record. A link is made only when the record exists in the message's own event and the viewer holds the permission
 * that page asks for.
 */
export type TimelineLink = { label: "Announcement" | "Scheduled email" | "Invoice delivery"; href: string };

export type TimelineLinkSource = {
  id: string;
  eventId: string | null;
  metadata: unknown;
  scheduledEmailRecipient?: { batch: { id: string } } | null;
  invoiceRecipients?: readonly { delivery: { id: string; invoiceId: string; eventId: string } }[];
};

/** Select these beside a message's own columns to build its links. */
export const timelineLinkSelect = {
  metadata: true,
  scheduledEmailRecipient: { select: { batch: { select: { id: true, name: true } } } },
  invoiceRecipients: { select: { delivery: { select: { id: true, invoiceId: true, eventId: true } } } },
} as const;

function announcementIdOf(metadata: unknown) {
  const value = metadata && typeof metadata === "object" && !Array.isArray(metadata)
    ? (metadata as Record<string, unknown>).announcementId
    : null;
  return typeof value === "string" && value ? value : null;
}

/** Links by message id. `permissions` are the viewer's for the event each message belongs to. */
export async function findTimelineLinks(
  sources: readonly TimelineLinkSource[],
  permissions: readonly EventPermission[],
): Promise<Map<string, TimelineLink[]>> {
  const announcementIds = permissions.includes("VIEW_EVENT")
    ? [...new Set(sources.flatMap((source) => announcementIdOf(source.metadata) ?? []))]
    : [];
  const announcements = announcementIds.length > 0
    ? await getPrisma().announcement.findMany({ where: { id: { in: announcementIds } }, select: { id: true, eventId: true } })
    : [];
  const announcementEvents = new Map(announcements.map((item) => [item.id, item.eventId]));

  return new Map(sources.map((source) => {
    const links: TimelineLink[] = [];
    if (source.eventId) {
      const event = `event=${encodeURIComponent(source.eventId)}`;
      const announcementId = announcementIdOf(source.metadata);
      if (announcementId && announcementEvents.get(announcementId) === source.eventId) {
        links.push({ label: "Announcement", href: `/communications?${event}&view=announcements#announcement-${encodeURIComponent(announcementId)}` });
      }
      const batchId = source.scheduledEmailRecipient?.batch.id;
      if (batchId && permissions.includes("MANAGE_COMMUNICATIONS")) {
        links.push({ label: "Scheduled email", href: `/communications/scheduled?${event}#scheduled-email-${encodeURIComponent(batchId)}` });
      }
      const delivery = source.invoiceRecipients?.find((item) => item.delivery.eventId === source.eventId)?.delivery;
      if (delivery && permissions.includes("MANAGE_FINANCE")) {
        links.push({ label: "Invoice delivery", href: `/finance/invoices/${encodeURIComponent(delivery.invoiceId)}?${event}#invoice-delivery-${encodeURIComponent(delivery.id)}` });
      }
    }
    return [source.id, links];
  }));
}
