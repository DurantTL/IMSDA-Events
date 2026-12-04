/**
 * The embeddable upcoming-events widget (#107). Pure selection and embed-code helpers; the items themselves always come
 * from `listPublicCalendarItems`, so the widget shows exactly what the public calendar shows.
 */

import { escapeHtmlAttribute } from "@/modules/forms/embed";
import { filterByCategory, firstPerSeries, type CalendarItem } from "@/modules/calendar/domain";
import { filterByGroup, resolveCalendarFilter, type CalendarFilterGroup } from "@/modules/calendar/filter-groups";
import { firstParam } from "@/lib/search-params";
import { NEUTRAL_ORGANIZATION_NAME, type Branding } from "@/modules/system-admin/branding-domain";

export const defaultWidgetLimit = 5;
export const minWidgetLimit = 1;
export const maxWidgetLimit = 12;
const maxCategoryLength = 40;

/** `?limit=` as a whole number from 1 to 12; anything missing or unreadable is 5. */
export function parseWidgetLimit(value: string | string[] | undefined) {
  const raw = firstParam(value);
  if (!raw || !/^\s*-?\d+\s*$/.test(raw)) return defaultWidgetLimit;
  return Math.min(maxWidgetLimit, Math.max(minWidgetLimit, Number(raw)));
}

export type WidgetOptions = {
  /** Today's conference date, YYYY-MM-DD. */
  today: string;
  filter?: string | string[];
  category?: string | string[];
  limit?: number;
  /** The chips the filter is read against (`loadCalendarFilterGroups`, #1611). */
  groups: readonly CalendarFilterGroup[];
};

/** The resolved filter the widget uses and the "View full calendar" link keeps. */
export function resolveWidgetFilter(filter: string | string[] | undefined, category: string | string[] | undefined, groups: readonly CalendarFilterGroup[]) {
  return resolveCalendarFilter(firstParam(filter), firstParam(category)?.slice(0, maxCategoryLength) || undefined, groups);
}

/** An item shows its linked event's own dates when it has them (#1086), so ordering and "over" use those. */
const shownStart = (item: CalendarItem) => item.eventStartsOn ?? item.startsOn;
const shownEnd = (item: CalendarItem) => item.eventEndsOn ?? item.endsOn;

/**
 * The next items for the widget: in the chosen filter, not yet over, in date order, a repeating series once, an event
 * linked to several items (#1086) once, at most `limit`. An item already under way (a multi-day event that started
 * yesterday) stays until its last day. Dates are the ones the widget shows (the linked event's when set).
 */
export function selectWidgetItems(items: CalendarItem[], options: WidgetOptions) {
  const { slug, category } = resolveWidgetFilter(options.filter, options.category, options.groups);
  const limit = Math.min(maxWidgetLimit, Math.max(minWidgetLimit, options.limit ?? defaultWidgetLimit));
  const upcoming = items.filter((item) => shownEnd(item) >= options.today);
  const filtered = filterByCategory(filterByGroup(upcoming, slug, options.groups), category);
  const ordered = [...filtered].sort((a, b) =>
    shownStart(a).localeCompare(shownStart(b)) || shownEnd(a).localeCompare(shownEnd(b)) || a.startsOn.localeCompare(b.startsOn) || a.endsOn.localeCompare(b.endsOn) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key));
  const seenEvents = new Set<string>();
  const onePerEvent = ordered.filter((item) => {
    if (item.kind !== "EVENT" || !item.href) return true;
    if (seenEvents.has(item.href)) return false;
    seenEvents.add(item.href);
    return true;
  });
  return firstPerSeries(onePerEvent).slice(0, limit);
}

export type CalendarWidgetEmbedInput = {
  origin: string;
  /** The short name from Platform settings, for the frame's accessible title ("<short name> upcoming events"). */
  branding: Pick<Branding, "shortName">;
  filter?: string;
  category?: string;
  limit?: number;
};

/** The query string for the widget page and its "View full calendar" link's own params (limit excluded there). */
export function widgetQuery(input: { filter?: string; category?: string; limit?: number }) {
  const params = new URLSearchParams();
  if (input.filter) params.set("filter", input.filter);
  if (input.category) params.set("category", input.category.slice(0, maxCategoryLength));
  if (input.limit !== undefined) params.set("limit", String(parseWidgetLimit(String(input.limit))));
  const text = params.toString();
  return text ? `?${text}` : "";
}

/** "Iowa-Missouri Conference upcoming events"; just "Upcoming events" when neither a short name nor an organization name is stored (a blank short name takes the organization name). */
export function widgetFrameTitle(branding: Pick<Branding, "shortName">) {
  return branding.shortName === NEUTRAL_ORGANIZATION_NAME ? "Upcoming events" : `${branding.shortName} upcoming events`;
}

export function buildCalendarWidgetEmbedCode(input: CalendarWidgetEmbedInput) {
  const origin = new URL(input.origin).origin;
  const embedUrl = new URL(`/embed/calendar${widgetQuery(input)}`, origin).toString();
  const hostScriptUrl = new URL("/embed/embed-host.js", origin).toString();
  return [
    '<iframe class="imsda-embed"',
    `        src="${escapeHtmlAttribute(embedUrl)}"`,
    `        title="${escapeHtmlAttribute(widgetFrameTitle(input.branding))}"`,
    '        width="100%" height="480" style="border:0;display:block"></iframe>',
    `<script src="${escapeHtmlAttribute(hostScriptUrl)}" async></script>`,
  ].join("\n");
}
