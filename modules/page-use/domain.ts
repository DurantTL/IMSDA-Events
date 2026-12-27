/**
 * Signed-in page use: the rules, all pure. The owner's rule is "measure page use, never what named people do". A count is
 * one day, area, route pattern and coarse role group; no person, club, event, session, device or address is ever part of
 * it. See docs/PUBLIC-ANALYTICS.md.
 */

import { firstPathSegment, isStaffWorkspacePath } from "@/modules/public-metrics/domain";
import { portalPageRoutes, staffPageRoutes } from "@/modules/page-use/routes";

export const pageUseAreas = ["staff", "portal"] as const;
export type PageUseArea = (typeof pageUseAreas)[number];

/**
 * Broad on purpose: every staff role is one group, and Area Coordinators count with club leaders. A broad group does not
 * by itself stop a row standing for one person, because a page only one person can open shows that person's use.
 * `foldedRoute` merges the narrowest pages; docs/PUBLIC-ANALYTICS.md states what remains.
 */
export const roleGroups = ["staff", "club-leader", "account-holder"] as const;
export type RoleGroup = (typeof roleGroups)[number];
export const roleGroupLabels: Record<RoleGroup, string> = {
  staff: "Conference and event staff",
  "club-leader": "Club and area leaders",
  "account-holder": "Families and other account holders",
};

export const otherPageRoute = "other";
/** Every `/admin` page and the other system-administrator-only pages are counted as this one line. */
export const administratorRoute = "Administrator pages";
/** Pages that only a few role holders open are counted as one line in each area. */
export const fewHoldersRoute = "Pages for a few role holders";
/** A count below this is never shown. */
export const minimumShownUse = 5;
/** Daily rows are kept this many calendar months. */
export const pageUseRetentionMonths = 13;
/** A full page load is "slow" when its time to first byte is at least this. */
export const slowLoadMs = 1000;

/**
 * Health, incident and similarly sensitive pages: nothing about them is counted, not even as "other". The words are
 * matched against route patterns (never a slug or id that happens to hold one), and against paths that match no page.
 */
const sensitiveWords = /health|emergency|incident|medic|background[-]check|baptism|youth|kitchen|scholarship|check-in-book/;
/** Pages that show dietary or similar details without saying so in their address. */
const sensitiveRoutes: ReadonlySet<string> = new Set([
  "/more/honors/rosters",
  "/more/reports/clubs/packet/[organizationId]",
  "/account/clubs/[organizationId]/events/[eventId]/packet",
]);
export const isSensitiveRoute = (route: string) => sensitiveRoutes.has(route) || sensitiveWords.test(route);
/** Placeholders whose value names a subject (a form template, a help guide), so the value is checked too. */
const namedPlaceholders: ReadonlySet<string> = new Set(["[templateKey]", "[guideId]"]);

const under = (route: string, prefixes: readonly string[]) => prefixes.some((prefix) => route === prefix || route.startsWith(`${prefix}/`));
const administratorPrefixes = ["/admin", "/more/constituency-session", "/people/matches"];
const fewHolderPrefixes = [
  // Staff: finance, communications, imports, team, form building, event setup and club-wide or people-merging tools.
  "/finance", "/communications", "/community", "/imports", "/staff", "/registration-builder", "/information-forms",
  "/event-setup", "/events-admin", "/more/budget", "/more/clubs", "/more/club-forms", "/more/event-patches", "/more/promo-codes",
  "/people/anonymize", "/people/directory-review", "/people/duplicates", "/people/profile-updates", "/people/review-queues",
  // Portal: Area Coordinator (and TLT director), instructor, exhibitor booth and visiting club pages.
  "/account/area-clubs", "/account/area", "/account/instructor", "/account/booth", "/account/booth-leads", "/account/visiting-club",
];

/** The line a page is counted on: its own pattern, or a shared line when only a few people can open it. */
export function foldedRoute(route: string): string {
  if (under(route, administratorPrefixes)) return administratorRoute;
  return under(route, fewHolderPrefixes) ? fewHoldersRoute : route;
}

/** Every line that can be counted in an area, for naming the pages that are little used or never opened. */
export function countableRoutes(area: PageUseArea): string[] {
  const all = area === "staff" ? staffPageRoutes : portalPageRoutes;
  return [...new Set(all.filter((route) => !isSensitiveRoute(route)).map(foldedRoute))].sort();
}

type Compiled = { pattern: string; segments: string[] };
const compile = (patterns: readonly string[]): Compiled[] =>
  patterns
    .map((pattern) => ({ pattern, segments: pattern.split("/").filter(Boolean) }))
    // A fixed segment beats a placeholder at the same position: "/clubs/choose" before "/clubs/[organizationId]".
    .sort((a, b) => shape(a.segments).localeCompare(shape(b.segments)));
function shape(segments: string[]) { return segments.map((segment) => (segment.startsWith("[") ? "1" : "0")).join(""); }

const compiled: Record<PageUseArea, Compiled[]> = { staff: compile(staffPageRoutes), portal: compile(portalPageRoutes) };

const matches = (entry: Compiled, segments: string[]) =>
  entry.segments.length === segments.length && entry.segments.every((segment, index) => segment.startsWith("[") || segment === segments[index]);

/**
 * The area and line a signed-in path is counted under, or null when it must not be counted (a public page, the API or a
 * sensitive page). A signed-in path that matches no page is "other". The raw path is never kept.
 */
export function pageUseRoute(path: unknown): { area: PageUseArea; route: string } | null {
  if (typeof path !== "string" || path.length > 300 || !path.startsWith("/")) return null;
  const clean = path.split("?")[0].split("#")[0];
  const segments = clean.split("/").filter(Boolean);
  const first = firstPathSegment(clean);
  if (first === "api") return null;
  const area: PageUseArea | null = first === "account" ? "portal" : isStaffWorkspacePath(clean) || first === "archived-events" || first === "check-in-station" || first === "select-event" ? "staff" : null;
  if (!area) return null;
  const hit = compiled[area].find((entry) => matches(entry, segments));
  if (!hit) return sensitiveWords.test(clean.toLowerCase()) ? null : { area, route: otherPageRoute };
  const sensitiveValue = hit.segments.some((segment, index) => namedPlaceholders.has(segment) && sensitiveWords.test(segments[index].toLowerCase()));
  return isSensitiveRoute(hit.pattern) || sensitiveValue ? null : { area, route: foldedRoute(hit.pattern) };
}

export type UsageTotals = { area: string; route: string; roleGroup: string; views: number; slowLoads: number; errors: number };
export type UsageRow = { area: PageUseArea; route: string; views: number; /** Null: below the minimum, so not shown. */ slowLoads: number | null; errors: number | null };
export type UsageGroup = { roleGroup: RoleGroup; /** Most used first. Only pages with at least `minimumShownUse` views. */ rows: UsageRow[] };
export type LittleUsed = Record<PageUseArea, string[]>;

/**
 * Totals for the period, per role group, with every number below the minimum removed here on the server: a page under
 * 5 views is left out entirely, and a slow-load or error count under 5 becomes null.
 */
export function buildUsageGroups(totals: readonly UsageTotals[]): UsageGroup[] {
  const shown = (count: number) => (count >= minimumShownUse ? count : null);
  return roleGroups.map((roleGroup) => {
    const own = totals.filter((row) => row.roleGroup === roleGroup);
    const rows = own
      .filter((row) => row.views >= minimumShownUse)
      .map((row) => ({ area: row.area as PageUseArea, route: row.route, views: row.views, slowLoads: shown(row.slowLoads), errors: shown(row.errors) }))
      .sort((a, b) => b.views - a.views || a.route.localeCompare(b.route) || a.area.localeCompare(b.area));
    return { roleGroup, rows };
  });
}

/**
 * Per area, the pages that no role group viewed `minimumShownUse` times in the period, never-opened ones included. Names
 * only: a page with four views and one with none read the same.
 */
export function littleUsedPages(totals: readonly UsageTotals[]): LittleUsed {
  const names = (area: PageUseArea) => {
    const used = new Set(totals.filter((row) => row.area === area && row.views >= minimumShownUse).map((row) => row.route));
    return countableRoutes(area).filter((route) => !used.has(route));
  };
  return { staff: names("staff"), portal: names("portal") };
}
