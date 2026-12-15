import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: public page analytics. Synthetic paths, agents and errors only; the clock is pinned. */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  executeRaw: vi.fn(), pageFindMany: vi.fn(), errorFindMany: vi.fn(), pageDelete: vi.fn(), errorDelete: vi.fn(), pageGroupBy: vi.fn(), errorGroupBy: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $executeRaw: mocks.executeRaw,
    publicPageDaily: { findMany: mocks.pageFindMany, deleteMany: mocks.pageDelete, groupBy: mocks.pageGroupBy },
    publicErrorDaily: { findMany: mocks.errorFindMany, deleteMany: mocks.errorDelete, groupBy: mocks.errorGroupBy },
  }),
}));
vi.mock("@/lib/logger", () => ({ logWarn: vi.fn(), logError: vi.fn(), logInfo: vi.fn() }));

import {
  bucketPageDays, fillPageDays, looksLikeBot, normalizePublicRoute, normalizeRoutePattern, redactErrorMessage, slowShare, speedBucketFor,
} from "@/modules/public-metrics/pages-domain";
import { flushPageTallies, getPageAnalyticsSummary, prunePageMetrics, recordPageHit, recordServerError } from "@/modules/public-metrics/pages-repository";

const browser = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const sqlText = () => mocks.executeRaw.mock.calls.map(([query]) => (query.strings as string[]).join("?")).join("\n");
const sqlValues = () => mocks.executeRaw.mock.calls.flatMap(([query]) => query.values as unknown[]);

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
  mocks.executeRaw.mockResolvedValue(1);
  mocks.pageFindMany.mockResolvedValue([]);
  mocks.errorFindMany.mockResolvedValue([]);
  await flushPageTallies();
  vi.clearAllMocks();
  mocks.pageFindMany.mockResolvedValue([]);
  mocks.errorFindMany.mockResolvedValue([]);
  mocks.executeRaw.mockResolvedValue(1);
});

describe("route patterns", () => {
  it("never keeps a raw slug or private code", () => {
    expect(normalizePublicRoute("/events/summer-camporee-2027")).toBe("/events/[slug]");
    expect(normalizePublicRoute("/events/summer-camporee-2027/?utm_source=x#top")).toBe("/events/[slug]");
    expect(normalizePublicRoute("/manage/AbCd1234SyntheticToken")).toBe("/manage/[link]");
    expect(normalizePublicRoute("/pay/club/AbCd1234")).toBe("/pay/[method]/[link]");
    expect(normalizePublicRoute("/register/some-event/general")).toBe("/register/[event]/general");
    expect(normalizePublicRoute("/")).toBe("/");
    expect(normalizePublicRoute("/events")).toBe("/events");
  });
  it("buckets the signed-in club area and skips the staff workspace and API", () => {
    expect(normalizePublicRoute("/account/clubs/club_1/orders")).toBe("/account/[signed-in area]");
    expect(normalizePublicRoute("/admin/analytics")).toBeNull();
    expect(normalizePublicRoute("/overview")).toBeNull();
    expect(normalizePublicRoute("/api/public-metrics")).toBeNull();
  });
  it("turns an unknown path into a plain first word or other", () => {
    expect(normalizePublicRoute("/old-camp-page/deep/path")).toBe("/old-camp-page/…");
    expect(normalizePublicRoute("/X9f2aB77Qz")).toBe("other");
    expect(normalizePublicRoute("/wp-login.php")).toBe("other");
    expect(normalizePublicRoute(42)).toBeNull();
  });
  it("reads a Next route pattern", () => {
    expect(normalizeRoutePattern("/(public)/events/[eventSlug]")).toBe("/events/[slug]");
    expect(normalizeRoutePattern("/(public)/pay/club/[token]")).toBe("/pay/[method]/[link]");
    expect(normalizeRoutePattern("/(workspace)/admin/analytics")).toBeNull();
    expect(normalizeRoutePattern(undefined)).toBeNull();
  });
});

describe("bots, speed and error text", () => {
  it("flags obvious bots by a simple rule", () => {
    expect(looksLikeBot(browser)).toBe(false);
    expect(looksLikeBot("Googlebot/2.1 (+http://www.google.com/bot.html)")).toBe(true);
    expect(looksLikeBot("curl/8.0.1")).toBe(true);
    expect(looksLikeBot(null)).toBe(true);
    expect(looksLikeBot(browser, true)).toBe(true);
  });
  it("buckets time to first byte and rejects nonsense", () => {
    expect(speedBucketFor(120)).toBe("under200");
    expect(speedBucketFor(200)).toBe("under500");
    expect(speedBucketFor(999)).toBe("under1000");
    expect(speedBucketFor(1999)).toBe("under2000");
    expect(speedBucketFor(5000)).toBe("over2000");
    expect(speedBucketFor(-1)).toBeNull();
    expect(speedBucketFor("fast")).toBeNull();
    expect(slowShare({ under200: 3, under500: 0, under1000: 0, under2000: 1, over2000: 0 })).toBe(0.25);
    expect(slowShare({ under200: 0, under500: 0, under1000: 0, under2000: 0, over2000: 0 })).toBeNull();
  });
  it("removes anything personal from an error message", () => {
    const error = new Error('Unique constraint failed on the fields: ("email") for pat@example.org phone (515) 555-0100 id 3f2b8c1e-1111-4222-8333-444455556666\nsecond line');
    const text = redactErrorMessage(error);
    expect(text).not.toMatch(/pat@example|555-0100|3f2b8c1e|second line|"email"/);
    expect(text).toContain("Error: Unique constraint failed");
    expect(redactErrorMessage(new Error("x".repeat(500))).length).toBeLessThanOrEqual(120);
    expect(redactErrorMessage(new Error("Fetch https://example.org/secret?token=abc failed 404404"))).toBe("Error: Fetch [link] failed [number]");
  });
});

describe("series", () => {
  it("fills missing days and folds a leftover day into the oldest week", () => {
    const filled = fillPageDays("2026-12-01", "2026-12-03", [{ day: "2026-12-02", views: 4, visits: 2, botViews: 1 }]);
    expect(filled.map((d) => d.views)).toEqual([0, 4, 0]);
    const year = fillPageDays("2025-12-16", "2026-12-15", []);
    const weekly = bucketPageDays(year, 365);
    expect(weekly[0]!.days).toBe(8);
    expect(weekly.slice(1).every((bucket) => bucket.days === 7)).toBe(true);
    expect(bucketPageDays(year.slice(-30), 30)).toHaveLength(30);
  });
});

describe("batched recording", () => {
  it("does not touch the database when a hit is recorded, then writes one statement", async () => {
    expect(recordPageHit({ path: "/events/camp-2027", userAgent: browser, landing: true, ttfbMs: 150 })).toBe(true);
    expect(recordPageHit({ path: "/events/other-camp", userAgent: browser })).toBe(true);
    expect(recordPageHit({ path: "/events/camp-2027", userAgent: "Googlebot/2.1" })).toBe(true);
    expect(mocks.executeRaw).not.toHaveBeenCalled();
    await flushPageTallies();
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1);
    expect(sqlText()).toContain('INSERT INTO "PublicPageDaily"');
    const values = sqlValues();
    expect(values).toContain("/events/[slug]");
    expect(values.some((value) => typeof value === "string" && /camp-2027|other-camp/.test(value))).toBe(false);
  });
  it("skips staff pages and counts a missing page apart from its view", async () => {
    expect(recordPageHit({ path: "/admin/analytics", userAgent: browser })).toBe(false);
    expect(recordPageHit({ path: "/old-camp-page", userAgent: browser })).toBe(true);
    expect(recordPageHit({ path: "/old-camp-page", userAgent: browser, notFound: true })).toBe(true);
    await flushPageTallies();
    expect(sqlValues()).toContain("/old-camp-page/…");
  });
  it("records a server error with a redacted message and no address", async () => {
    expect(recordServerError({ routePath: "/(public)/events/[eventSlug]", error: new Error("Boom for pat@example.org"), userAgent: browser })).toBe(true);
    expect(recordServerError({ routePath: "/(workspace)/admin/analytics", error: new Error("x") })).toBe(false);
    await flushPageTallies();
    expect(sqlText()).toContain('INSERT INTO "PublicErrorDaily"');
    expect(sqlValues().some((value) => typeof value === "string" && value.includes("pat@example.org"))).toBe(false);
    expect(sqlValues()).toContain("Error: Boom for [email]");
  });
  it("drops a new route beyond the daily cap but keeps counting a known one", async () => {
    mocks.pageFindMany.mockResolvedValue(Array.from({ length: 150 }, (_, index) => ({ route: `/known-${index}/…` })));
    recordPageHit({ path: "/events/x", userAgent: browser });
    await flushPageTallies();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });
});

describe("retention and summary", () => {
  it("deletes rows older than 25 months", async () => {
    mocks.pageDelete.mockResolvedValue({ count: 2 });
    mocks.errorDelete.mockResolvedValue({ count: 1 });
    expect(await prunePageMetrics(new Date("2026-12-15T15:00:00Z"))).toBe(3);
    const cutoff = mocks.pageDelete.mock.calls[0]![0].where.day.lt as Date;
    expect(cutoff.toISOString().slice(0, 10)).toBe("2024-11-15");
  });
  it("separates people from bots, hides rare unmatched words and sorts errors", async () => {
    const speed = { under200: 0, under500: 0, under1000: 0, under2000: 0, over2000: 0, timed: 0 };
    mocks.pageGroupBy
      .mockResolvedValueOnce([
        { route: "/events/[slug]", bot: false, _sum: { views: 10, visits: 6, notFound: 0, serverErrors: 1, ...speed, timed: 4, under200: 2, over2000: 2 }, _max: { lastNotFoundAt: null, lastErrorAt: new Date("2026-12-14T10:00:00Z") } },
        { route: "/events/[slug]", bot: true, _sum: { views: 7, visits: 0, notFound: 0, serverErrors: 0, ...speed }, _max: { lastNotFoundAt: null, lastErrorAt: null } },
        { route: "/rare-word/…", bot: false, _sum: { views: 0, visits: 0, notFound: 2, serverErrors: 0, ...speed }, _max: { lastNotFoundAt: new Date("2026-12-10T10:00:00Z"), lastErrorAt: null } },
        { route: "/old-page/…", bot: false, _sum: { views: 0, visits: 0, notFound: 9, serverErrors: 0, ...speed }, _max: { lastNotFoundAt: new Date("2026-12-12T10:00:00Z"), lastErrorAt: null } },
      ])
      .mockResolvedValueOnce([
        { day: new Date("2026-12-14T00:00:00Z"), bot: false, _sum: { views: 10, visits: 6 } },
        { day: new Date("2026-12-14T00:00:00Z"), bot: true, _sum: { views: 7, visits: 0 } },
      ]);
    mocks.errorGroupBy.mockResolvedValueOnce([
      { route: "/events/[slug]", message: "Error: B", _sum: { count: 1 }, _max: { lastSeenAt: new Date("2026-12-14T10:00:00Z") } },
      { route: "/events/[slug]", message: "Error: A", _sum: { count: 5 }, _max: { lastSeenAt: new Date("2026-12-13T10:00:00Z") } },
    ]);
    const summary = await getPageAnalyticsSummary("2026-12-15", 30);
    expect(summary.totals).toMatchObject({ views: 10, visits: 6, botViews: 7, notFound: 11, serverErrors: 1 });
    expect(summary.pages).toHaveLength(1);
    expect(summary.pages[0]).toMatchObject({ route: "/events/[slug]", views: 10, botViews: 7, timed: 4, slowShare: 0.5 });
    expect(summary.unmatched.shown.map((row) => row.route)).toEqual(["/old-page/…"]);
    expect(summary.unmatched).toMatchObject({ hiddenCount: 1, hiddenTotal: 2 });
    expect(summary.errors.map((row) => row.message)).toEqual(["Error: A", "Error: B"]);
    expect(summary.daily).toHaveLength(30);
    expect(summary.daily[29]).toMatchObject({ day: "2026-12-15", views: 0 });
    expect(summary.daily[28]).toMatchObject({ day: "2026-12-14", views: 10, visits: 6, botViews: 7 });
  });
});
