import { z } from "zod";

/** Extra pages of an event website (#2312). Client-safe. */

export const EVENT_WEBSITE_PAGE_LIMIT = 8;
export const EVENT_WEBSITE_PAGE_TITLE_MAX = 80;
export const EVENT_WEBSITE_PAGE_SLUG_MAX = 60;

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const eventWebsitePageTitleSchema = z.string().trim()
  .min(2, "Give the page a title.")
  .max(EVENT_WEBSITE_PAGE_TITLE_MAX, `Keep the title to ${EVENT_WEBSITE_PAGE_TITLE_MAX} characters or fewer.`);

export const eventWebsitePageSlugSchema = z.string().trim()
  .max(EVENT_WEBSITE_PAGE_SLUG_MAX, `Keep the address to ${EVENT_WEBSITE_PAGE_SLUG_MAX} characters or fewer.`)
  .regex(slugPattern, "Use lowercase letters, numbers and single hyphens, for example packing-list.");

/** A blank address on a new page is made from the title. */
export const eventWebsitePageCreateSchema = z.object({
  title: eventWebsitePageTitleSchema,
  slug: z.union([z.literal(""), eventWebsitePageSlugSchema]).optional(),
}).strict();

export const eventWebsitePageUpdateSchema = z.object({
  title: eventWebsitePageTitleSchema.optional(),
  slug: eventWebsitePageSlugSchema.optional(),
  isPublished: z.boolean().optional(),
}).strict();

export const eventWebsitePageOrderSchema = z.object({
  pageIds: z.array(z.string().min(1)).max(EVENT_WEBSITE_PAGE_LIMIT),
}).strict();

export type EventWebsitePageRecord = { id: string; title: string; slug: string; isPublished: boolean };

/** An address made from a title; empty when the title has no letters or numbers. */
export function eventWebsitePageSlugFrom(title: string) {
  return title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, EVENT_WEBSITE_PAGE_SLUG_MAX)
    .replace(/-+$/g, "");
}

/** Where a visitor reads an extra page. */
export function eventWebsitePagePath(eventSlug: string, pageSlug: string) {
  return `/events/${encodeURIComponent(eventSlug)}/pages/${encodeURIComponent(pageSlug)}`;
}
