import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { addDays, calendarDateIn } from "@/modules/calendar/domain";
import type { AnalyticsPeriod } from "@/modules/public-metrics/domain";
import { buildUsageGroups, littleUsedPages, pageUseRetentionMonths, slowLoadMs, type LittleUsed, type PageUseArea, type RoleGroup, type UsageGroup } from "@/modules/page-use/domain";

/**
 * Batched, non-blocking counts of signed-in page use, the same way as the public page counts: a hit is added to a small
 * in-memory tally and written a few seconds later in one statement. Only counts live in memory. The keys come from a
 * fixed route list and three role groups, so the tally is bounded. If the process stops, the last few seconds are lost.
 */
type Tally = { day: string; area: PageUseArea; route: string; roleGroup: RoleGroup; views: number; slowLoads: number; errors: number };

const tallies = new Map<string, Tally>();
let timer: ReturnType<typeof setTimeout> | null = null;
let writing: Promise<void> = Promise.resolve();
const flushDelayMs = 5_000;

export type PageUseHit = { area: PageUseArea; route: string; roleGroup: RoleGroup; /** The error screen was shown: adds to errors, not views (the view was sent when the page was shown). */ error?: boolean; ttfbMs?: number };

export function recordPageUse(hit: PageUseHit, now = new Date()): void {
  const day = calendarDateIn(now);
  const key = `${day}|${hit.area}|${hit.route}|${hit.roleGroup}`;
  let tally = tallies.get(key);
  if (!tally) {
    tally = { day, area: hit.area, route: hit.route, roleGroup: hit.roleGroup, views: 0, slowLoads: 0, errors: 0 };
    tallies.set(key, tally);
  }
  if (hit.error) tally.errors += 1;
  else {
    tally.views += 1;
    if (hit.ttfbMs !== undefined && hit.ttfbMs >= slowLoadMs) tally.slowLoads += 1;
  }
  if (!timer) {
    timer = setTimeout(() => { timer = null; void flushPageUse(); }, flushDelayMs);
    timer.unref?.();
  }
}

/** Writes and clears the tally. A failure drops that batch with a warning that holds no request data. */
export function flushPageUse(): Promise<void> {
  writing = writing.then(async () => {
    if (timer) { clearTimeout(timer); timer = null; }
    const batch = [...tallies.values()];
    tallies.clear();
    if (batch.length === 0) return;
    try {
      const values = Prisma.join(batch.map((t) => Prisma.sql`(${new Date(`${t.day}T00:00:00Z`)}::date, ${t.area}, ${t.route}, ${t.roleGroup}, ${t.views}, ${t.slowLoads}, ${t.errors})`));
      await getPrisma().$executeRaw(Prisma.sql`
        INSERT INTO "InternalPageDaily" ("day", "area", "route", "roleGroup", "views", "slowLoads", "errors")
        VALUES ${values}
        ON CONFLICT ("day", "area", "route", "roleGroup") DO UPDATE SET
          "views" = "InternalPageDaily"."views" + EXCLUDED."views",
          "slowLoads" = "InternalPageDaily"."slowLoads" + EXCLUDED."slowLoads",
          "errors" = "InternalPageDaily"."errors" + EXCLUDED."errors"`);
    } catch (error) {
      logWarn("Signed-in page counts could not be saved", { reason: error instanceof Error ? error.name : "unknown" });
    }
  });
  return writing;
}

/** The oldest day still kept: the same date 13 months before `today` (the 1st of the next month when that date does not exist). */
export function pageUseCutoff(today: string): Date {
  const [year, month, day] = today.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 - pageUseRetentionMonths, day));
}

/** Deletes daily rows older than 13 months. Returns how many went. */
export async function prunePageUse(now = new Date()): Promise<number> {
  const result = await getPrisma().internalPageDaily.deleteMany({ where: { day: { lt: pageUseCutoff(calendarDateIn(now)) } } });
  return result.count;
}

export type PageUseSummary = { from: string; to: string; groups: UsageGroup[]; littleUsed: LittleUsed };

/** Page use for the last 30, 90 or 365 days. Numbers below the minimum never leave this function. */
export async function getPageUseSummary(today: string, days: AnalyticsPeriod): Promise<PageUseSummary> {
  const from = addDays(today, -(days - 1));
  const rows = await getPrisma().internalPageDaily.groupBy({
    by: ["area", "route", "roleGroup"],
    where: { day: { gte: new Date(`${from}T00:00:00Z`), lte: new Date(`${today}T00:00:00Z`) } },
    _sum: { views: true, slowLoads: true, errors: true },
  });
  const totals = rows.map((row) => ({ area: row.area, route: row.route, roleGroup: row.roleGroup, views: row._sum.views ?? 0, slowLoads: row._sum.slowLoads ?? 0, errors: row._sum.errors ?? 0 }));
  return { from, to: today, groups: buildUsageGroups(totals), littleUsed: littleUsedPages(totals) };
}
