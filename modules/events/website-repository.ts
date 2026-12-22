import "server-only";

import { getPrisma } from "@/lib/prisma";
import {
  canBeMenuSection,
  parseEventWebsiteMenu,
  type EventWebsiteInput,
} from "@/modules/events/website";

/** The saved settings, or the defaults (off, no menu) when staff have never saved them. */
export async function getEventWebsiteSettings(eventId: string) {
  const row = await getPrisma().eventWebsite.findUnique({
    where: { eventId },
    select: { isEnabled: true, menu: true },
  });
  return { isEnabled: row?.isEnabled ?? false, menu: parseEventWebsiteMenu(row?.menu) };
}

export class EventWebsiteError extends Error {
  constructor(message: string, public readonly itemIndex: number) {
    super(message);
    this.name = "EventWebsiteError";
  }
}

export async function saveEventWebsiteSettings(eventId: string, input: EventWebsiteInput, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    // A menu item may name a draft section (it shows once published), but not one the page does not have.
    const sections = await tx.eventContentSection.findMany({ where: { eventId }, select: { kind: true, title: true, placement: true } });
    const titles = new Set(sections.filter(canBeMenuSection).map((section) => section.title));
    input.menu.forEach((item, index) => {
      if (item.type === "SECTION" && !titles.has(item.value)) {
        throw new EventWebsiteError("That section is no longer on the event page. Save the page, then choose it again.", index);
      }
    });
    await tx.eventWebsite.upsert({
      where: { eventId },
      create: { eventId, isEnabled: input.isEnabled, menu: input.menu },
      update: { isEnabled: input.isEnabled, menu: input.menu },
    });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "EVENT_WEBSITE_UPDATED",
        entityType: "EventWebsite",
        entityId: eventId,
        correlationId: `event-website:${eventId}:${Date.now()}`,
        summary: `Saved the event website (${input.isEnabled ? "on" : "off"}) with ${input.menu.length} menu item${input.menu.length === 1 ? "" : "s"}.`,
        metadata: { isEnabled: input.isEnabled, menuItemCount: input.menu.length, labels: input.menu.map((item) => item.label) },
      },
    });
  });
  return getEventWebsiteSettings(eventId);
}
