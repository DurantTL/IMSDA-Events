import { DELEGATE_TYPES, normalizeKey, type DelegateType } from "@/modules/constituency-session/domain";

/**
 * Which delegates get a badge (#2047, slice 3). Pure: no database, no clock. The filter is the delegate type and, to print one
 * church's badges, the church. Both come from the query string, so anything that is not a known type is ignored rather than
 * trusted. The order is the list's own: last name, then first name.
 */

export type BadgeFilters = { type: DelegateType | ""; church: string };

export type BadgeRow = {
  id: string;
  firstName: string;
  lastName: string;
  churchName: string;
  area: string;
  delegateType: DelegateType;
};

/** A cap on one sheet. A bigger PDF takes many seconds and a lot of memory to build, so a long list is printed in parts. */
export const MAX_BADGES_PER_SHEET = 500;

/** Said by the page and the PDF route when a choice is over the cap. */
export const BADGES_OVER_CAP_MESSAGE = `That is more than ${MAX_BADGES_PER_SHEET} badges, which is too many for one file. Filter by delegate type or by church and print the sheets one at a time.`;

export function parseBadgeFilters(params: Record<string, string | string[] | undefined>): BadgeFilters {
  const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? "";
  const type = one(params.type);
  return {
    type: (DELEGATE_TYPES as readonly string[]).includes(type) ? (type as DelegateType) : "",
    church: one(params.church).trim().slice(0, 160),
  };
}

export const hasBadgeFilters = (filters: BadgeFilters) => filters.type !== "" || filters.church !== "";

export function filterBadgeRows<T extends BadgeRow>(rows: readonly T[], filters: BadgeFilters): T[] {
  return rows.filter((row) => (!filters.type || row.delegateType === filters.type) && (!filters.church || normalizeKey(row.churchName) === normalizeKey(filters.church)));
}

/** `?event=…&type=…&church=…` for the page and the PDF link; empty filters are left out. */
export function badgeQueryString(filters: BadgeFilters, extra: Record<string, string> = {}): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(extra)) query.set(key, value);
  if (filters.type) query.set("type", filters.type);
  if (filters.church) query.set("church", filters.church);
  const text = query.toString();
  return text ? `?${text}` : "";
}

/** The part of the PDF's file name that says which badges it holds: a fixed word, never a church or person's name. */
export function badgeFileKind(filters: BadgeFilters): string {
  return filters.type ? `badges-${filters.type.toLowerCase().replace(/_/g, "-")}` : "badges";
}
