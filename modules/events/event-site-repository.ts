import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { eventSiteBaseDomain, eventSiteOrigin, mainSiteOrigin } from "@/modules/events/event-site-host";

export class EventSiteAddressError extends Error {
  constructor(
    public readonly code: "ADDRESS_TAKEN" | "ADDRESS_HELD_BY_ARCHIVED" | "ADDRESS_RESERVED" | "ADDRESSES_OFF" | "EVENT_NOT_FOUND",
    message: string,
  ) {
    super(message);
    this.name = "EventSiteAddressError";
  }
}

export async function getEventSiteAddress(eventId: string) {
  const row = await getPrisma().eventWebsiteAddress.findUnique({ where: { eventId }, select: { address: true, useForLinks: true } });
  return { address: row?.address ?? "", useForLinks: row?.useForLinks ?? false };
}

/** Whether an address names this event, so an event address serves only its own event's files. */
export async function isEventSiteAddressOf(address: string, eventSlug: string) {
  const row = await getPrisma().eventWebsiteAddress.findUnique({ where: { address }, select: { event: { select: { slug: true } } } });
  return row?.event.slug === eventSlug;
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
 * are on, the website is on and staff have marked the address as working; otherwise the main site's `/events/<slug>`.
 */
export async function eventCanonicalUrl(eventSlug: string, pageSlug: string | null = null) {
  const mainPath = `/events/${encodeURIComponent(eventSlug)}${pageSlug ? `/pages/${encodeURIComponent(pageSlug)}` : ""}`;
  if (eventSiteBaseDomain()) {
    const row = await getPrisma().eventWebsiteAddress.findFirst({
      where: { useForLinks: true, event: { slug: eventSlug, isPublished: true, archivedAt: null, website: { isEnabled: true } } },
      select: { address: true },
    });
    const origin = row && eventSiteOrigin(row.address);
    if (origin) return `${origin}${pageSlug ? `/pages/${encodeURIComponent(pageSlug)}` : "/"}`;
  }
  return `${mainSiteOrigin()}${mainPath}`;
}

/**
 * Sets or removes (empty) an event website's address name. The caller has checked the system administrator role.
 * A new or changed name is not used for shared links until staff say it works.
 */
export async function setEventSiteAddress(
  eventId: string,
  input: { address: string; useForLinks?: boolean; takeOver?: boolean },
  actorUserId: string,
) {
  const base = eventSiteBaseDomain();
  if (!base) throw new EventSiteAddressError("ADDRESSES_OFF", "Event website addresses are not set up on this server.");
  const { address } = input;
  // The app's own host is not free to take, whatever its label is.
  const mainHost = new URL(mainSiteOrigin()).hostname;
  if (address && (`${address}.${base}` === mainHost || mainHost.endsWith(`.${address}.${base}`))) {
    throw new EventSiteAddressError("ADDRESS_RESERVED", "That name is the main site's own address. Choose another.");
  }
  try {
    return await getPrisma().$transaction(async (tx) => {
      if (!(await tx.event.findUnique({ where: { id: eventId }, select: { id: true } }))) {
        throw new EventSiteAddressError("EVENT_NOT_FOUND", "That event was not found.");
      }
      const audit = (forEventId: string, summary: string, metadata: Prisma.InputJsonValue) => tx.auditLog.create({
        data: {
          eventId: forEventId,
          actorUserId,
          action: "EVENT_WEBSITE_ADDRESS_CHANGED",
          entityType: "EventWebsiteAddress",
          entityId: forEventId,
          correlationId: `event-website-address:${forEventId}:${Date.now()}`,
          summary,
          metadata,
        },
      });
      const current = await tx.eventWebsiteAddress.findUnique({ where: { eventId }, select: { address: true, useForLinks: true } });
      const before = current?.address ?? "";
      const useForLinks = address !== "" && address === before && (input.useForLinks ?? current?.useForLinks ?? false);
      if (address === before && useForLinks === (current?.useForLinks ?? false)) return { address, useForLinks };
      if (address && address !== before) {
        const holder = await tx.eventWebsiteAddress.findUnique({
          where: { address },
          select: { eventId: true, event: { select: { name: true, archivedAt: true } } },
        });
        if (holder) {
          if (!holder.event.archivedAt) {
            throw new EventSiteAddressError("ADDRESS_TAKEN", `"${holder.event.name}" already uses that address name.`);
          }
          if (!input.takeOver) {
            throw new EventSiteAddressError("ADDRESS_HELD_BY_ARCHIVED", `The archived event "${holder.event.name}" holds this name. Taking it over removes it from that event.`);
          }
          // Conditional, so a second take-over at the same moment is told the name is taken.
          const removed = await tx.eventWebsiteAddress.deleteMany({
            where: { eventId: holder.eventId, address, event: { archivedAt: { not: null } } },
          });
          if (removed.count === 0) {
            throw new EventSiteAddressError("ADDRESS_TAKEN", "Another event already uses that address name.");
          }
          await audit(holder.eventId, `Removed the event website address ${address}: another event took it over.`, { before: address, after: "", takenByEventId: eventId });
        }
      }
      if (address) {
        await tx.eventWebsiteAddress.upsert({ where: { eventId }, create: { eventId, address, useForLinks }, update: { address, useForLinks } });
      } else {
        await tx.eventWebsiteAddress.delete({ where: { eventId } });
      }
      await audit(
        eventId,
        address !== before
          ? (address ? `Set the event website address to ${address}.` : "Removed the event website address.")
          : `${useForLinks ? "Started" : "Stopped"} using the event website address ${address} for shared links.`,
        { before, after: address, useForLinks },
      );
      return { address, useForLinks };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new EventSiteAddressError("ADDRESS_TAKEN", "Another event already uses that address name.");
    }
    throw error;
  }
}
