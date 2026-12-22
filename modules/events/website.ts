import { z } from "zod";

import {
  externalUrlSchema,
  hasBlockData,
  parseBlockData,
  type EventContentKind,
} from "@/modules/events/content-schemas";

/**
 * The event's own website on its public page (#2288): an on/off switch and a short menu. Client-safe.
 *
 * A menu item is checked here when saved and again when read, so a stored value that no longer passes is left out of
 * the page. A section is named by its heading, because saving the page replaces the section rows.
 */

export const EVENT_WEBSITE_MENU_LIMIT = 6;
export const EVENT_WEBSITE_LABEL_MAX = 30;

export const eventWebsiteMenuTypes = ["REGISTER", "HELP", "SECTION", "PAGE", "URL"] as const;
export type EventWebsiteMenuType = (typeof eventWebsiteMenuTypes)[number];

export const eventWebsiteMenuItemSchema = z.object({
  label: z.string().trim()
    .min(1, "Give the menu item a label.")
    .max(EVENT_WEBSITE_LABEL_MAX, `Keep the label to ${EVENT_WEBSITE_LABEL_MAX} characters or fewer.`),
  type: z.enum(eventWebsiteMenuTypes),
  /** The section heading for SECTION, the page id for PAGE, the web address for URL, otherwise empty. */
  value: z.string().trim().max(500).default(""),
}).strict().superRefine((item, context) => {
  if (item.type === "SECTION" && !item.value) {
    context.addIssue({ code: "custom", path: ["value"], message: "Choose a section on the page." });
  }
  if (item.type === "PAGE" && !item.value) {
    context.addIssue({ code: "custom", path: ["value"], message: "Choose a page." });
  }
  if (item.type === "URL" && !externalUrlSchema.safeParse(item.value).success) {
    context.addIssue({ code: "custom", path: ["value"], message: "Enter a complete http:// or https:// web address." });
  }
}).transform((item) => (item.type === "REGISTER" || item.type === "HELP" ? { ...item, value: "" } : item));

export const eventWebsiteInputSchema = z.object({
  isEnabled: z.boolean(),
  menu: z.array(eventWebsiteMenuItemSchema)
    .max(EVENT_WEBSITE_MENU_LIMIT, `The menu holds at most ${EVENT_WEBSITE_MENU_LIMIT} items.`),
}).strict();

export type EventWebsiteMenuItem = z.infer<typeof eventWebsiteMenuItemSchema>;
export type EventWebsiteInput = z.infer<typeof eventWebsiteInputSchema>;

/** Stored menu JSON read back: items that no longer pass are dropped. */
export function parseEventWebsiteMenu(value: unknown): EventWebsiteMenuItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = eventWebsiteMenuItemSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  }).slice(0, EVENT_WEBSITE_MENU_LIMIT);
}

export type EventWebsiteSection = {
  kind: EventContentKind;
  title: string;
  body: string;
  placement?: string;
  items?: unknown[];
  links?: unknown[];
  data?: unknown;
};

/** A section the menu may name: one with a place on the public page. The header banner is already at the top. */
export function canBeMenuSection(section: Pick<EventWebsiteSection, "kind" | "placement">) {
  return section.kind !== "HERO" && section.placement !== "REGISTRATION_FORM";
}

/** Whether the page actually draws this section, so a menu link never points at nothing. */
export function isMenuSectionDrawn(section: EventWebsiteSection) {
  if (!canBeMenuSection(section)) return false;
  if (section.kind === "RICH_TEXT" || section.kind === "FORMATTED_TEXT" || section.kind === "CUSTOM_HTML") return section.body.trim().length > 0;
  if (section.kind === "RESOURCE_LINKS") return (section.links?.length ?? 0) > 0;
  if (section.kind === "STEPS" || section.kind === "CHECKLIST") return (section.items?.length ?? 0) > 0;
  if (hasBlockData(section.kind)) return parseBlockData(section.kind, section.data) !== null;
  return true;
}

/** The element id the public page gives a section while the event website is shown. */
export function eventWebsiteAnchorId(sectionId: string) {
  return `page-section-${sectionId}`;
}

/** Why a section item will not show on the public page, for the staff editor; null when it will. */
export function menuSectionNote(title: string, sections: Array<EventWebsiteSection & { isPublished: boolean }>) {
  const named = sections.filter((section) => section.title === title && canBeMenuSection(section));
  if (named.length === 0) return "Not on the page, so this item won't appear. Choose another section or remove the item.";
  if (named.some((section) => section.isPublished && isMenuSectionDrawn(section))) return null;
  return named.some((section) => section.isPublished)
    ? "Won't appear yet: the section has nothing to show."
    : "Won't appear until the section is published.";
}

/** Why a page item will not show on the public website, for the staff editor; null when it will. */
export function menuPageNote(pageId: string, pages: ReadonlyArray<{ id: string; isPublished: boolean }>) {
  const page = pages.find((entry) => entry.id === pageId);
  if (!page) return "That page was removed, so this item won't appear. Choose another page or remove the item.";
  return page.isPublished ? null : "Won't appear until the page is published.";
}

export type EventWebsiteLink = { label: string; href: string; external: boolean; current?: "page" };

/**
 * The menu as links for one page. `targets` holds where Registration and Help are on this page (null when the page has
 * no such part). An item whose section is not on the page is left out, and so is an item for a page that is not in
 * `pages.list` (the caller passes only the pages that can be opened). `base` is the event page's address when the menu is
 * drawn somewhere else, so its in-page links still lead there.
 */
export function resolveEventWebsiteMenu(
  menu: EventWebsiteMenuItem[],
  sections: Array<EventWebsiteSection & { id: string }>,
  targets: { registerHref: string; helpHref: string | null },
  pages: {
    list?: ReadonlyArray<{ id: string; slug: string }>;
    hrefFor?: (pageSlug: string) => string;
    currentPageId?: string;
    base?: string;
  } = {},
): EventWebsiteLink[] {
  const base = pages.base ?? "";
  return menu.flatMap((item): EventWebsiteLink[] => {
    if (item.type === "URL") return [{ label: item.label, href: item.value, external: true }];
    if (item.type === "PAGE") {
      const page = pages.list?.find((entry) => entry.id === item.value);
      if (!page || !pages.hrefFor) return [];
      return [{ label: item.label, href: pages.hrefFor(page.slug), external: false, ...(page.id === pages.currentPageId ? { current: "page" as const } : {}) }];
    }
    if (item.type === "REGISTER") return [{ label: item.label, href: `${base}${targets.registerHref}`, external: false }];
    if (item.type === "HELP") return targets.helpHref ? [{ label: item.label, href: `${base}${targets.helpHref}`, external: false }] : [];
    const section = sections.find((entry) => entry.title === item.value && isMenuSectionDrawn(entry));
    return section ? [{ label: item.label, href: `${base}#${eventWebsiteAnchorId(section.id)}`, external: false }] : [];
  });
}
