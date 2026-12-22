import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import {
  EVENT_WEBSITE_PAGE_LIMIT,
  eventWebsitePageSlugFrom,
  type EventWebsitePageRecord,
} from "@/modules/events/website-pages";

/** The extra pages of an event website (#2312): add, rename, reorder, publish and remove, each audited. */

export class EventWebsitePageError extends Error {
  constructor(
    public readonly code: "PAGE_NOT_FOUND" | "PAGE_LIMIT" | "PAGE_ADDRESS_TAKEN" | "PAGE_ADDRESS_NEEDED" | "PAGE_ORDER_STALE" | "CUSTOM_HTML_FORBIDDEN",
    message: string,
    public readonly field: "title" | "slug" | null = null,
  ) {
    super(message);
    this.name = "EventWebsitePageError";
  }
}

const pageSelect = { id: true, title: true, slug: true, isPublished: true } as const;
const notFound = () => new EventWebsitePageError("PAGE_NOT_FOUND", "That page is no longer on the event website.");
const addressTaken = () => new EventWebsitePageError("PAGE_ADDRESS_TAKEN", "Another page of this event already uses that address.", "slug");

export async function listEventWebsitePages(eventId: string): Promise<EventWebsitePageRecord[]> {
  return getPrisma().eventWebsitePage.findMany({
    where: { eventId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: pageSelect,
  });
}

/** One page of this event, or null when the id is unknown or another event's. */
export async function findEventWebsitePage(eventId: string, pageId: string): Promise<EventWebsitePageRecord | null> {
  return getPrisma().eventWebsitePage.findFirst({ where: { id: pageId, eventId }, select: pageSelect });
}

/** Page changes of one event take turns on the event's row, so the limit and the order hold. */
async function lockEvent(tx: Prisma.TransactionClient, eventId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR UPDATE`;
}

async function audit(
  tx: Prisma.TransactionClient,
  input: { eventId: string; actorUserId: string; action: string; pageId: string; summary: string; metadata: Prisma.InputJsonValue },
) {
  await tx.auditLog.create({
    data: {
      eventId: input.eventId,
      actorUserId: input.actorUserId,
      action: input.action,
      entityType: "EventWebsitePage",
      entityId: input.pageId,
      correlationId: `event-website-page:${input.eventId}:${Date.now()}`,
      summary: input.summary,
      metadata: input.metadata,
    },
  });
}

export async function createEventWebsitePage(eventId: string, input: { title: string; slug?: string }, actorUserId: string) {
  return getPrisma().$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const pages = await tx.eventWebsitePage.findMany({ where: { eventId }, select: { slug: true, position: true } });
    if (pages.length >= EVENT_WEBSITE_PAGE_LIMIT) {
      throw new EventWebsitePageError("PAGE_LIMIT", `An event website holds at most ${EVENT_WEBSITE_PAGE_LIMIT} extra pages.`);
    }
    const taken = new Set(pages.map((page) => page.slug));
    let slug = input.slug ?? "";
    if (slug) {
      if (taken.has(slug)) throw addressTaken();
    } else {
      const base = eventWebsitePageSlugFrom(input.title);
      if (!base) throw new EventWebsitePageError("PAGE_ADDRESS_NEEDED", "Type an address for this page.", "slug");
      slug = base;
      for (let number = 2; taken.has(slug); number += 1) slug = `${base.slice(0, 56).replace(/-+$/, "")}-${number}`;
    }
    const position = pages.reduce((last, page) => Math.max(last, page.position), -1) + 1;
    const page = await tx.eventWebsitePage.create({ data: { eventId, title: input.title, slug, position }, select: pageSelect });
    await audit(tx, {
      eventId, actorUserId, action: "EVENT_WEBSITE_PAGE_CREATED", pageId: page.id,
      summary: `Added the event website page "${page.title}".`,
      metadata: { title: page.title, slug: page.slug },
    });
    return page;
  });
}

export async function updateEventWebsitePage(
  eventId: string,
  pageId: string,
  input: { title?: string; slug?: string; isPublished?: boolean },
  actorUserId: string,
) {
  return getPrisma().$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const current = await tx.eventWebsitePage.findFirst({ where: { id: pageId, eventId }, select: pageSelect });
    if (!current) throw notFound();
    // Nothing to change: no write and no audit row.
    const changed = (["title", "slug", "isPublished"] as const).some((key) => input[key] !== undefined && input[key] !== current[key]);
    if (!changed) return current;
    if (input.slug !== undefined && input.slug !== current.slug) {
      const clash = await tx.eventWebsitePage.findFirst({ where: { eventId, slug: input.slug, id: { not: pageId } }, select: { id: true } });
      if (clash) throw addressTaken();
    }
    const page = await tx.eventWebsitePage.update({
      where: { id: pageId },
      data: { title: input.title, slug: input.slug, isPublished: input.isPublished },
      select: pageSelect,
    });
    const publishChanged = page.isPublished !== current.isPublished;
    const verb = publishChanged ? (page.isPublished ? "Published" : "Unpublished") : "Renamed";
    await audit(tx, {
      eventId, actorUserId, pageId,
      action: publishChanged ? (page.isPublished ? "EVENT_WEBSITE_PAGE_PUBLISHED" : "EVENT_WEBSITE_PAGE_UNPUBLISHED") : "EVENT_WEBSITE_PAGE_RENAMED",
      summary: `${verb} the event website page "${page.title}".`,
      metadata: { before: { title: current.title, slug: current.slug, isPublished: current.isPublished }, after: { title: page.title, slug: page.slug, isPublished: page.isPublished } },
    });
    return page;
  });
}

/** `pageIds` must be exactly the event's pages; a list made before a page was added or removed is refused. */
export async function reorderEventWebsitePages(eventId: string, pageIds: string[], actorUserId: string) {
  await getPrisma().$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const pages = await tx.eventWebsitePage.findMany({ where: { eventId }, select: { id: true } });
    const known = new Set(pages.map((page) => page.id));
    if (pageIds.length !== known.size || new Set(pageIds).size !== known.size || !pageIds.every((id) => known.has(id))) {
      throw new EventWebsitePageError("PAGE_ORDER_STALE", "The pages changed. Reload and try again.");
    }
    for (const [position, id] of pageIds.entries()) {
      await tx.eventWebsitePage.update({ where: { id }, data: { position } });
    }
    await audit(tx, {
      eventId, actorUserId, action: "EVENT_WEBSITE_PAGES_REORDERED", pageId: eventId,
      summary: "Reordered the event website pages.",
      metadata: { pageIds },
    });
  });
  return listEventWebsitePages(eventId);
}

/** Removes the page and its blocks (uploaded files stay with the event). */
export async function removeEventWebsitePage(eventId: string, pageId: string, actorUserId: string, options: { isSystemAdmin: boolean }) {
  await getPrisma().$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const page = await tx.eventWebsitePage.findFirst({ where: { id: pageId, eventId }, select: pageSelect });
    if (!page) throw notFound();
    const sections = await tx.eventContentSection.findMany({ where: { eventId, pageId }, select: { kind: true, title: true } });
    // The same rule as saving: only a system administrator may remove a custom HTML block.
    if (!options.isSystemAdmin && sections.some((section) => section.kind === "CUSTOM_HTML")) {
      throw new EventWebsitePageError("CUSTOM_HTML_FORBIDDEN", "This page has a custom HTML block, so only a system administrator can remove it.");
    }
    await tx.eventWebsitePage.delete({ where: { id: pageId } });
    await audit(tx, {
      eventId, actorUserId, action: "EVENT_WEBSITE_PAGE_REMOVED", pageId,
      summary: `Removed the event website page "${page.title}" and its ${sections.length} section${sections.length === 1 ? "" : "s"}.`,
      metadata: { title: page.title, slug: page.slug, sectionTitles: sections.map((section) => section.title) },
    });
  });
  return listEventWebsitePages(eventId);
}
