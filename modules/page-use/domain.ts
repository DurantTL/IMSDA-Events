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
 * Deliberately broad. Roles that only a few people hold (a system administrator, an Area Coordinator, a kitchen or
 * check-in role) are folded into a larger group, so a group never stands for one person.
 */
export const roleGroups = ["staff", "club-leader", "account-holder"] as const;
export type RoleGroup = (typeof roleGroups)[number];
export const roleGroupLabels: Record<RoleGroup, string> = {
  staff: "Conference and event staff",
  "club-leader": "Club and area leaders",
  "account-holder": "Families and other account holders",
};

export const otherPageRoute = "other";
/** A count below this is never shown. */
export const minimumShownUse = 5;
/** Daily rows are kept this many calendar months. */
export const pageUseRetentionMonths = 13;
/** A full page load is "slow" when its time to first byte is at least this. */
export const slowLoadMs = 1000;

/**
 * Health, incident and similarly sensitive pages: nothing about them is counted, not even as "other". Matched against the
 * whole path, so a new page with one of these words in its address is excluded without being listed.
 */
const sensitiveWords = /health|emergency|incident|medic|background-check|baptism|youth|kitchen|scholarship|check-in-book/;
export const isSensitivePath = (path: string) => sensitiveWords.test(path.toLowerCase());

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
 * The area and route pattern a signed-in path is counted under, or null when it must not be counted (a public page, the
 * API or a sensitive page). A signed-in path that matches no page is "other". The raw path is never kept.
 */
export function pageUseRoute(path: unknown): { area: PageUseArea; route: string } | null {
  if (typeof path !== "string" || path.length > 300 || !path.startsWith("/")) return null;
  const clean = path.split("?")[0].split("#")[0];
  if (isSensitivePath(clean)) return null;
  const segments = clean.split("/").filter(Boolean);
  const first = firstPathSegment(clean);
  if (first === "api") return null;
  const area: PageUseArea | null = first === "account" ? "portal" : isStaffWorkspacePath(clean) ? "staff" : null;
  if (!area) return null;
  return { area, route: compiled[area].find((entry) => matches(entry, segments))?.pattern ?? otherPageRoute };
}

export type UsageTotals = { area: string; route: string; roleGroup: string; views: number; slowLoads: number; errors: number };
export type UsageRow = { area: PageUseArea; route: string; views: number; /** Null: below the minimum, so not shown. */ slowLoads: number | null; errors: number | null };
export type UsageGroup = { roleGroup: RoleGroup; /** Most used first. Only pages with at least `minimumShownUse` views. */ rows: UsageRow[]; /** Recorded pages left out for being below the minimum: how many, nothing else. */ hiddenPages: number };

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
    return { roleGroup, rows, hiddenPages: own.length - rows.length };
  });
}
