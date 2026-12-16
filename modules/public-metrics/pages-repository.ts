import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logWarn } from "@/lib/logger";
import { addDays, calendarDateIn } from "@/modules/calendar/domain";
import { applyMinimumCount, minimumShownCount, rareFreeTextRetentionDays, type AnalyticsPeriod, type MinimumCounted } from "@/modules/public-metrics/domain";
import {
  bucketPageDays, errorMessageDailyCap, fillPageDays, isUnmatchedRoute, isWordRoute, looksLikeBot, minimumUnmatchedCount, normalizePublicRoute, normalizeRoutePattern,
  pageRetentionDays, safeErrorLabel, wordRouteDailyCap, speedBucketFor, speedBuckets, slowShare, type DailyPageCounts, type PageTrendBucket, type SpeedBucketKey,
} from "@/modules/public-metrics/pages-domain";

/**
 * Batched, non-blocking page counts (#1560). A hit is added to a small in-memory tally and the request moves on; the tally
 * is written in one statement a few seconds later, or sooner when it grows. Only counts live in memory: no address, agent
 * or identifier is held. If the process stops first, the last few seconds of counts are lost, which is fine for trends.
 */
type PageTally = {
  day: string; route: string; bot: boolean;
  views: number; visits: number; notFound: number; serverErrors: number; timed: number;
  speed: Record<SpeedBucketKey, number>;
  lastNotFoundAt: Date | null; lastErrorAt: Date | null;
};
type ErrorTally = { day: string; route: string; message: string; count: number; lastSeenAt: Date };

const pageTallies = new Map<string, PageTally>();
const errorTallies = new Map<string, ErrorTally>();
let timer: ReturnType<typeof setTimeout> | null = null;
/** The write now running, and the one write waiting behind it (never more than one: later hits just join the next write). */
let running: Promise<void> | null = null;
let queued: Promise<void> | null = null;
/** Distinct "/word/…" routes and error labels held in memory for each day, so the tally itself stays bounded. */
const wordRoutesHeld = new Map<string, Set<string>>();
const errorKeysHeld = new Map<string, number>();
export const flushDelayMs = 5_000;
const flushSize = 200;

function pageTally(day: string, route: string, bot: boolean): PageTally {
  const key = `${day}|${route}|${bot ? 1 : 0}`;
  let tally = pageTallies.get(key);
  if (!tally) {
    tally = { day, route, bot, views: 0, visits: 0, notFound: 0, serverErrors: 0, timed: 0, speed: { under200: 0, under500: 0, under1000: 0, under2000: 0, over2000: 0 }, lastNotFoundAt: null, lastErrorAt: null };
    pageTallies.set(key, tally);
  }
  return tally;
}

/** Whether a hit under this route may be added now: known pages always, a new "/word/…" only while the day's budget has room. */
function roomForRoute(day: string, route: string): boolean {
  if (!isWordRoute(route)) return true;
  let held = wordRoutesHeld.get(day);
  if (!held) { held = new Set(); wordRoutesHeld.set(day, held); }
  if (held.has(route)) return true;
  if (held.size >= wordRouteDailyCap) return false;
  held.add(route);
  return true;
}

function schedule() {
  if (pageTallies.size + errorTallies.size >= flushSize) { void flushPageTallies(); return; }
  if (timer) return;
  timer = setTimeout(() => { timer = null; void flushPageTallies(); }, flushDelayMs);
  timer.unref?.();
}

export type PageHit = { path: unknown; userAgent?: string | null; automated?: boolean; /** The first page of a page load. */ landing?: boolean; ttfbMs?: unknown; /** A missing page: counted as such only, the view itself is a separate hit. */ notFound?: boolean };

/** Adds one page hit to the tally. Returns whether it was kept (false: staff workspace, API or bad input). Never throws, never waits on the database. */
export function recordPageHit(hit: PageHit, now = new Date()): boolean {
  try {
    const route = normalizePublicRoute(hit.path);
    if (!route) return false;
    const day = calendarDateIn(now);
    if (!roomForRoute(day, route)) return false;
    const tally = pageTally(day, route, looksLikeBot(hit.userAgent, hit.automated === true));
    if (hit.notFound) {
      tally.notFound += 1;
      tally.lastNotFoundAt = now;
    } else {
      tally.views += 1;
      if (hit.landing) tally.visits += 1;
      const bucket = speedBucketFor(hit.ttfbMs);
      if (bucket) { tally.timed += 1; tally.speed[bucket] += 1; }
    }
    schedule();
    return true;
  } catch (error) {
    logWarn("A page count could not be recorded", { reason: error instanceof Error ? error.name : "unknown" });
    return false;
  }
}

/** Adds one server error on a public page (route pattern from Next, never the address). Returns whether it was kept. */
export function recordServerError(input: { routePath: unknown; error: unknown; userAgent?: string | null }, now = new Date()): boolean {
  try {
    const route = normalizeRoutePattern(input.routePath);
    if (!route) return false;
    const day = calendarDateIn(now);
    if (!roomForRoute(day, route)) return false;
    const message = safeErrorLabel(input.error);
    const key = `${day}|${route}|${message}`;
    const existing = errorTallies.get(key);
    if (!existing && (errorKeysHeld.get(day) ?? 0) >= errorMessageDailyCap) return false;
    const tally = pageTally(day, route, looksLikeBot(input.userAgent));
    tally.serverErrors += 1;
    tally.lastErrorAt = now;
    if (existing) { existing.count += 1; existing.lastSeenAt = now; } else {
      errorTallies.set(key, { day, route, message, count: 1, lastSeenAt: now });
      errorKeysHeld.set(day, (errorKeysHeld.get(day) ?? 0) + 1);
    }
    schedule();
    return true;
  } catch (error) {
    logWarn("A server error count could not be recorded", { reason: error instanceof Error ? error.name : "unknown" });
    return false;
  }
}

const dayDate = (day: string) => new Date(`${day}T00:00:00Z`);

/** Writes and clears the tally: one statement for pages, one for error messages. A failure drops that batch with a warning that holds no request data. */
export function flushPageTallies(): Promise<void> {
  if (!running) {
    running = writeTallies().finally(() => { running = null; });
    return running;
  }
  // A write is already running: one more waits behind it and takes everything tallied by then.
  queued ??= running.then(() => {
    queued = null;
    running = writeTallies().finally(() => { running = null; });
    return running;
  });
  return queued;
}

async function writeTallies(): Promise<void> {
  {
    if (timer) { clearTimeout(timer); timer = null; }
    const pages = [...pageTallies.values()];
    const errors = [...errorTallies.values()];
    pageTallies.clear();
    errorTallies.clear();
    wordRoutesHeld.clear();
    errorKeysHeld.clear();
    try {
      const prisma = getPrisma();
      const days = [...new Set([...pages, ...errors].map((tally) => tally.day))];
      for (const day of days) {
        const dayPages = pages.filter((tally) => tally.day === day);
        const dayErrors = errors.filter((tally) => tally.day === day);
        if (dayPages.length > 0) {
          // Budget for free-form "/word/…" routes only: a stored one still counts up, a new one beyond the budget is dropped.
          // Known pages, the signed-in area bucket and "other" are never dropped.
          let allowedWords: Set<string> | null = null;
          if (dayPages.some((tally) => isWordRoute(tally.route))) {
            const known = await prisma.publicPageDaily.findMany({ where: { day: dayDate(day), route: { endsWith: "/…" } }, distinct: ["route"], select: { route: true } });
            const knownWords = new Set(known.map((row) => row.route));
            const room = Math.max(0, wordRouteDailyCap - knownWords.size);
            const fresh = [...new Set(dayPages.map((tally) => tally.route))].filter((route) => isWordRoute(route) && !knownWords.has(route)).slice(0, room);
            allowedWords = new Set([...knownWords, ...fresh]);
          }
          const kept = dayPages.filter((tally) => !isWordRoute(tally.route) || allowedWords!.has(tally.route));
          if (kept.length > 0) {
            const values = Prisma.join(kept.map((t) => Prisma.sql`(${dayDate(day)}::date, ${t.route}, ${t.bot}, ${t.views}, ${t.visits}, ${t.notFound}, ${t.serverErrors}, ${t.timed}, ${t.speed.under200}, ${t.speed.under500}, ${t.speed.under1000}, ${t.speed.under2000}, ${t.speed.over2000}, ${t.lastNotFoundAt}::timestamp, ${t.lastErrorAt}::timestamp)`));
            await prisma.$executeRaw(Prisma.sql`
              INSERT INTO "PublicPageDaily" ("day", "route", "bot", "views", "visits", "notFound", "serverErrors", "timed", "under200", "under500", "under1000", "under2000", "over2000", "lastNotFoundAt", "lastErrorAt")
              VALUES ${values}
              ON CONFLICT ("day", "route", "bot") DO UPDATE SET
                "views" = "PublicPageDaily"."views" + EXCLUDED."views",
                "visits" = "PublicPageDaily"."visits" + EXCLUDED."visits",
                "notFound" = "PublicPageDaily"."notFound" + EXCLUDED."notFound",
                "serverErrors" = "PublicPageDaily"."serverErrors" + EXCLUDED."serverErrors",
                "timed" = "PublicPageDaily"."timed" + EXCLUDED."timed",
                "under200" = "PublicPageDaily"."under200" + EXCLUDED."under200",
                "under500" = "PublicPageDaily"."under500" + EXCLUDED."under500",
                "under1000" = "PublicPageDaily"."under1000" + EXCLUDED."under1000",
                "under2000" = "PublicPageDaily"."under2000" + EXCLUDED."under2000",
                "over2000" = "PublicPageDaily"."over2000" + EXCLUDED."over2000",
                "lastNotFoundAt" = GREATEST("PublicPageDaily"."lastNotFoundAt", EXCLUDED."lastNotFoundAt"),
                "lastErrorAt" = GREATEST("PublicPageDaily"."lastErrorAt", EXCLUDED."lastErrorAt")`);
          }
        }
        if (dayErrors.length > 0) {
          const known = await prisma.publicErrorDaily.findMany({ where: { day: dayDate(day) }, select: { route: true, message: true } });
          const knownKeys = new Set(known.map((row) => `${row.route}|${row.message}`));
          let room = Math.max(0, errorMessageDailyCap - knownKeys.size);
          const kept = dayErrors.filter((t) => {
            if (knownKeys.has(`${t.route}|${t.message}`)) return true;
            if (room <= 0) return false;
            room -= 1;
            return true;
          });
          if (kept.length > 0) {
            const values = Prisma.join(kept.map((t) => Prisma.sql`(${dayDate(day)}::date, ${t.route}, ${t.message}, ${t.count}, ${t.lastSeenAt}::timestamp)`));
            await prisma.$executeRaw(Prisma.sql`
              INSERT INTO "PublicErrorDaily" ("day", "route", "message", "count", "lastSeenAt") VALUES ${values}
              ON CONFLICT ("day", "route", "message") DO UPDATE SET
                "count" = "PublicErrorDaily"."count" + EXCLUDED."count",
                "lastSeenAt" = GREATEST("PublicErrorDaily"."lastSeenAt", EXCLUDED."lastSeenAt")`);
          }
        }
      }
    } catch (error) {
      logWarn("Page counts could not be saved", { reason: error instanceof Error ? error.name : "unknown" });
    }
  }
}

/**
 * Deletes page and error rows older than 25 months, and "/word/…" rows older than 30 days whose route was seen fewer than 5
 * times in total (views, missing pages and errors, added up over every stored day). Returns how many went.
 */
export async function prunePageMetrics(now = new Date()): Promise<number> {
  const today = calendarDateIn(now);
  const cutoff = dayDate(addDays(today, -pageRetentionDays));
  const rareCutoff = dayDate(addDays(today, -rareFreeTextRetentionDays));
  const pages = await getPrisma().publicPageDaily.deleteMany({ where: { day: { lt: cutoff } } });
  const errors = await getPrisma().publicErrorDaily.deleteMany({ where: { day: { lt: cutoff } } });
  const rare = await getPrisma().$executeRaw(Prisma.sql`
    WITH totals AS (
      SELECT "route", SUM("views" + "notFound" + "serverErrors") AS total FROM "PublicPageDaily" WHERE "route" LIKE '%/…' GROUP BY "route"
    )
    DELETE FROM "PublicPageDaily" AS d USING totals AS t
    WHERE d."route" = t."route" AND t.total < ${minimumShownCount} AND d."day" < ${rareCutoff}::date`);
  return pages.count + errors.count + rare;
}

export type PageRow = {
  route: string; views: number; botViews: number; visits: number;
  notFound: number; serverErrors: number; lastNotFoundAt: Date | null; lastErrorAt: Date | null;
  timed: number; speed: Record<SpeedBucketKey, number>; slowShare: number | null;
};
export type ErrorRow = { route: string; message: string; count: number; lastSeenAt: Date };
export type PageAnalyticsSummary = {
  from: string; to: string; days: AnalyticsPeriod;
  /** Human page views, visits and bot views for the whole period. */
  totals: { views: number; visits: number; botViews: number; notFound: number; serverErrors: number };
  daily: PageTrendBucket[];
  /** Known public pages, most viewed first (people only; bots are in `botViews`). */
  pages: PageRow[];
  /** Words that matched no page, shown from a minimum count; the rest are a count only. */
  unmatched: MinimumCounted<PageRow & { count: number }>;
  errors: ErrorRow[];
};

/** Page counts for the last 30, 90 or 365 days (#1560). Counts only. */
export async function getPageAnalyticsSummary(today: string, days: AnalyticsPeriod): Promise<PageAnalyticsSummary> {
  const from = addDays(today, -(days - 1));
  const where = { day: { gte: dayDate(from), lte: dayDate(today) } };
  const prisma = getPrisma();
  const [byRoute, byDay, errorRows] = await Promise.all([
    prisma.publicPageDaily.groupBy({
      by: ["route", "bot"], where,
      _sum: { views: true, visits: true, notFound: true, serverErrors: true, timed: true, under200: true, under500: true, under1000: true, under2000: true, over2000: true },
      _max: { lastNotFoundAt: true, lastErrorAt: true },
    }),
    prisma.publicPageDaily.groupBy({ by: ["day", "bot"], where, _sum: { views: true, visits: true } }),
    prisma.publicErrorDaily.groupBy({ by: ["route", "message"], where, _sum: { count: true }, _max: { lastSeenAt: true } }),
  ]);

  const rowsByRoute = new Map<string, PageRow>();
  for (const row of byRoute) {
    const entry = rowsByRoute.get(row.route) ?? {
      route: row.route, views: 0, botViews: 0, visits: 0, notFound: 0, serverErrors: 0, lastNotFoundAt: null, lastErrorAt: null, timed: 0,
      speed: { under200: 0, under500: 0, under1000: 0, under2000: 0, over2000: 0 }, slowShare: null,
    };
    const sum = row._sum;
    if (row.bot) entry.botViews += sum.views ?? 0;
    else {
      entry.views += sum.views ?? 0;
      entry.visits += sum.visits ?? 0;
      // Load times are measured in the visitor's browser, so only people are timed.
      entry.timed += sum.timed ?? 0;
      for (const bucket of speedBuckets) entry.speed[bucket.key] += sum[bucket.key] ?? 0;
    }
    entry.notFound += sum.notFound ?? 0;
    entry.serverErrors += sum.serverErrors ?? 0;
    const later = (a: Date | null, b: Date | null) => (a && b ? (a > b ? a : b) : a ?? b);
    entry.lastNotFoundAt = later(entry.lastNotFoundAt, row._max.lastNotFoundAt);
    entry.lastErrorAt = later(entry.lastErrorAt, row._max.lastErrorAt);
    rowsByRoute.set(row.route, entry);
  }
  const rows = [...rowsByRoute.values()].map((row) => ({ ...row, slowShare: slowShare(row.speed) }));
  const byViews = (a: PageRow, b: PageRow) => b.views - a.views || a.route.localeCompare(b.route);
  const known = rows.filter((row) => !isUnmatchedRoute(row.route)).sort(byViews);
  const unmatchedRows = rows.filter((row) => isUnmatchedRoute(row.route)).map((row) => ({ ...row, count: row.views + row.notFound + row.botViews })).sort((a, b) => b.count - a.count || a.route.localeCompare(b.route));

  const dayRows: DailyPageCounts[] = [];
  for (const row of byDay) {
    const key = row.day.toISOString().slice(0, 10);
    let entry = dayRows.find((existing) => existing.day === key);
    if (!entry) { entry = { day: key, views: 0, visits: 0, botViews: 0 }; dayRows.push(entry); }
    if (row.bot) entry.botViews += row._sum.views ?? 0;
    else { entry.views += row._sum.views ?? 0; entry.visits += row._sum.visits ?? 0; }
  }

  return {
    from, to: today, days,
    totals: {
      views: rows.reduce((s, r) => s + r.views, 0), visits: rows.reduce((s, r) => s + r.visits, 0), botViews: rows.reduce((s, r) => s + r.botViews, 0),
      notFound: rows.reduce((s, r) => s + r.notFound, 0), serverErrors: rows.reduce((s, r) => s + r.serverErrors, 0),
    },
    daily: bucketPageDays(fillPageDays(from, today, dayRows), days),
    pages: known,
    unmatched: applyMinimumCount(unmatchedRows, minimumUnmatchedCount),
    errors: errorRows
      .map((row) => ({ route: row.route, message: row.message, count: row._sum.count ?? 0, lastSeenAt: row._max.lastSeenAt ?? new Date(0) }))
      .sort((a, b) => b.count - a.count || a.message.localeCompare(b.message))
      .slice(0, 20),
  };
}
