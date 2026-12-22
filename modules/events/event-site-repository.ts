import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { eventSiteBaseDomain, eventSiteOrigin, mainSiteOrigin } from "@/modules/events/event-site-host";

export class EventSiteAddressError extends Error {
  constructor(public readonly code: "ADDRESS_TAKEN" | "ADDRESS_RESERVED" | "ADDRESSES_OFF", message: string) {
    super(message);
    this.name = "EventSiteAddressError";
  }
}

export async function getEventSiteAddress(eventId: string): Promise<string | null> {
  const row = await getPrisma().eventWebsiteAddress.findUnique({ where: { eventId }, select: { address: true } });
  return row?.address ?? null;
}

/** The event an address names, with what decides whether it is shown. */
export async function findEventBySiteAddress(address: string) {
  const row = await getPrisma().eventWebsiteAddress.findUnique({
    where: { address },
    select: { event: { select: { slug: true, isPublished: true, archivedAt: true, website: { select: { isEnabled: true } } } } },
  });
  return row
    ? { slug: row.event.slug, isPublic: row.event.isPublished && !row.event.archivedAt, websiteOn: row.event.website?.isEnabled === true }
    : null;
}

/**
 * The one address an event page is known by, for canonical and sharing links: the event's own address while addresses
 * are on, the website is on and a name is set; otherwise the main site's `/events/<slug>`.
 */
export async function eventCanonicalUrl(eventSlug: string, pageSlug: string | null = null) {
  const mainPath = `/events/${encodeURIComponent(eventSlug)}${pageSlug ? `/pages/${encodeURIComponent(pageSlug)}` : ""}`;
  if (eventSiteBaseDomain()) {
    const row = await getPrisma().eventWebsiteAddress.findFirst({
      where: { event: { slug: eventSlug, isPublished: true, archivedAt: null, website: { isEnabled: true } } },
      select: { address: true },
    });
    const origin = row && eventSiteOrigin(row.address);
    if (origin) return `${origin}${pageSlug ? `/pages/${encodeURIComponent(pageSlug)}` : "/"}`;
  }
  return `${mainSiteOrigin()}${mainPath}`;
}

/** Sets or removes (empty) an event website's address name. The caller has checked the system administrator role. */
export async function setEventSiteAddress(eventId: string, address: string, actorUserId: string) {
  const base = eventSiteBaseDomain();
  if (!base) throw new EventSiteAddressError("ADDRESSES_OFF", "Event website addresses are not set up on this server.");
  // The app's own host is not free to take, whatever its label is.
  const mainHost = new URL(mainSiteOrigin()).hostname;
  if (address && (`${address}.${base}` === mainHost || mainHost.endsWith(`.${address}.${base}`))) {
    throw new EventSiteAddressError("ADDRESS_RESERVED", "That name is the main site's own address. Choose another.");
  }
  try {
    await getPrisma().$transaction(async (tx) => {
      const before = (await tx.eventWebsiteAddress.findUnique({ where: { eventId }, select: { address: true } }))?.address ?? "";
      if (before === address) return;
      if (address) {
        await tx.eventWebsiteAddress.upsert({ where: { eventId }, create: { eventId, address }, update: { address } });
      } else {
        await tx.eventWebsiteAddress.delete({ where: { eventId } });
      }
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId,
          action: "EVENT_WEBSITE_ADDRESS_CHANGED",
          entityType: "EventWebsiteAddress",
          entityId: eventId,
          correlationId: `event-website-address:${eventId}:${Date.now()}`,
          summary: address ? `Set the event website address to ${address}.` : "Removed the event website address.",
          metadata: { before, after: address },
        },
      });
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new EventSiteAddressError("ADDRESS_TAKEN", "Another event already uses that address name.");
    }
    throw error;
  }
  return address;
}
