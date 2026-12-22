import "server-only";

import { getPrisma } from "@/lib/prisma";
import {
  canBeMenuSection,
  parseEventWebsiteMenu,
  type EventWebsiteInput,
} from "@/modules/events/website";

/** The saved settings, or the defaults (off, no menu) when staff have never saved them (`isSaved` false). */
export async function getEventWebsiteSettings(eventId: string) {
  const row = await getPrisma().eventWebsite.findUnique({
    where: { eventId },
    select: { isEnabled: true, menu: true },
  });
  return { isSaved: Boolean(row), isEnabled: row?.isEnabled ?? false, menu: parseEventWebsiteMenu(row?.menu) };
}

export class EventWebsiteError extends Error {
  constructor(message: string, public readonly itemIndex: number) {
    super(message);
    this.name = "EventWebsiteError";
  }
}

export async function saveEventWebsiteSettings(eventId: string, input: EventWebsiteInput, actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    // Turning the website off always saves. While on, a menu item may name a draft section (it shows once published),
    // but a newly chosen one must be on the page. A stored item whose section was since renamed or removed does not
    // block the save; the page leaves it out.
    if (input.isEnabled) {
      const sections = await tx.eventContentSection.findMany({ where: { eventId, pageId: null }, select: { kind: true, title: true, placement: true } });
      const titles = new Set(sections.filter(canBeMenuSection).map((section) => section.title));
      const stored = await tx.eventWebsite.findUnique({ where: { eventId }, select: { menu: true } });
      const storedMenu = parseEventWebsiteMenu(stored?.menu);
      const kept = new Set(storedMenu.filter((item) => item.type === "SECTION").map((item) => item.value));
      const keptPages = new Set(storedMenu.filter((item) => item.type === "PAGE").map((item) => item.value));
      const pageIds = input.menu.some((item) => item.type === "PAGE")
        ? new Set((await tx.eventWebsitePage.findMany({ where: { eventId }, select: { id: true } })).map((page) => page.id))
        : new Set<string>();
      input.menu.forEach((item, index) => {
        if (item.type === "SECTION" && !titles.has(item.value) && !kept.has(item.value)) {
          throw new EventWebsiteError("That section is no longer on the event page. Choose another section or remove the item.", index);
        }
        if (item.type === "PAGE" && !pageIds.has(item.value) && !keptPages.has(item.value)) {
          throw new EventWebsiteError("That page is no longer on the event website. Choose another page or remove the item.", index);
        }
      });
    }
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
        metadata: { isEnabled: input.isEnabled, menuItemCount: input.menu.length, items: input.menu.map(({ label, type, value }) => ({ label, type, value })) },
      },
    });
  });
  return getEventWebsiteSettings(eventId);
}
