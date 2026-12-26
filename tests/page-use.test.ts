import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Signed-in page use: no identifiers, sensitive pages excluded, small counts hidden, system administrators only. Synthetic data only. */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  executeRaw: vi.fn(), deleteMany: vi.fn(), groupBy: vi.fn(),
  staffSession: vi.fn(), attendee: vi.fn(), acting: vi.fn(), clubs: vi.fn(), coordinator: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }),
}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $executeRaw: mocks.executeRaw, internalPageDaily: { deleteMany: mocks.deleteMany, groupBy: mocks.groupBy } }) }));
vi.mock("@/lib/logger", () => ({ logWarn: vi.fn(), logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: (request: Request) => (request.headers.get("origin") === "https://elsewhere.example" ? new Response(null, { status: 403 }) : null) }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.staffSession, getCurrentSessionPassive: mocks.staffSession }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.acting }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.clubs }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ isAreaCoordinator: mocks.coordinator }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => "/admin/analytics/usage", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/modules/calendar/repository", () => ({ conferenceToday: () => "2026-12-15" }));
vi.mock("@/components/admin-section-header", () => ({ AdminSectionHeaderFor: () => null }));

import { POST } from "@/app/api/page-use/route";
import UsagePage from "@/app/(workspace)/admin/analytics/usage/page";
import { administratorRoute, buildUsageGroups, fewHoldersRoute, foldedRoute, isSensitiveRoute, littleUsedPages, pageUseRoute } from "@/modules/page-use/domain";
import { flushPageUse, getPageUseSummary, pageUseCutoff, prunePageUse, recordPageUse } from "@/modules/page-use/repository";
import { portalPageRoutes, staffPageRoutes } from "@/modules/page-use/routes";

const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request("http://localhost/api/page-use", { method: "POST", body: JSON.stringify(body), headers: { "user-agent": "Synthetic Browser", "x-forwarded-for": "203.0.113.9", ...headers } }));
const written = async () => { await flushPageUse(); return mocks.executeRaw.mock.calls.flatMap(([query]) => query.values as unknown[]); };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-15T15:00:00Z"));
  mocks.executeRaw.mockResolvedValue(1);
  await flushPageUse();
  vi.clearAllMocks();
  mocks.executeRaw.mockResolvedValue(1);
  mocks.staffSession.mockResolvedValue({ user: { id: "usr_synthetic", email: "staff@example.org", globalRole: "SYSTEM_ADMIN" }, sessionId: "ses_synthetic" });
  mocks.attendee.mockResolvedValue({ account: { id: "acc_synthetic", verifiedEmail: "leader@example.org" }, via: "attendee", sessionId: "as_synthetic" });
  mocks.acting.mockResolvedValue(null);
  mocks.clubs.mockResolvedValue([]);
  mocks.coordinator.mockResolvedValue(false);
  mocks.groupBy.mockResolvedValue([]);
});

function walk(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(file) : entry.name === "page.tsx" ? [file] : [];
  });
}
const routeOf = (file: string) => file.replace(/\\/g, "/").replace(/^app/, "").replace(/\/\([^)]*\)/g, "").replace(/\/page\.tsx$/, "") || "/";

describe("the route list", () => {
  it("matches the signed-in pages in the app", () => {
    const extra = ["app/archived-events/page.tsx", "app/select-event/page.tsx", "app/check-in-station/page.tsx"].filter((file) => existsSync(file));
    const counted = (files: string[]) => files.map(routeOf).sort();
    expect([...staffPageRoutes]).toEqual(counted([...walk("app/(workspace)"), ...extra]));
    expect([...portalPageRoutes]).toEqual(counted([...walk("app/(public)/account/(portal)"), ...walk("app/(public)/account/events")]));
  });
  it("counts every listed page under its own pattern or its shared line, unless it is sensitive", () => {
    for (const [area, routes] of [["staff", staffPageRoutes], ["portal", portalPageRoutes]] as const) {
      for (const route of routes) {
        const expected = isSensitiveRoute(route) ? null : { area, route: foldedRoute(route) };
        expect(pageUseRoute(route.replace(/\[[^\]]+\]/g, "x1")), route).toEqual(expected);
      }
    }
  });
  it("applies the sensitive words to the page, not to an event's slug", () => {
    expect(pageUseRoute("/account/events/youth-rally-2027")).toEqual({ area: "portal", route: "/account/events/[eventSlug]" });
    expect(pageUseRoute("/account/events/youth-rally-2027/photos")).toEqual({ area: "portal", route: "/account/events/[eventSlug]/photos" });
    expect(pageUseRoute("/help/health-forms")).toBeNull();
    expect(pageUseRoute("/account/clubs/org_1/forms/health-record/new")).toBeNull();
    expect(pageUseRoute("/account/profile")).toEqual({ area: "portal", route: "/account/profile" });
  });
  it("folds administrator pages and pages for a few role holders", () => {
    for (const path of ["/admin", "/admin/analytics/usage", "/admin/clubs/summary", "/people/matches", "/more/constituency-session/quorum"]) {
      expect(pageUseRoute(path), path).toEqual({ area: "staff", route: administratorRoute });
    }
    expect(pageUseRoute("/finance/closeout")).toEqual({ area: "staff", route: fewHoldersRoute });
    for (const path of ["/account/area-clubs/reports", "/account/area/org_1/orders", "/account/instructor/off_1", "/account/booth-leads"]) {
      expect(pageUseRoute(path), path).toEqual({ area: "portal", route: fewHoldersRoute });
    }
  });
  it("turns ids, slugs and query strings into the pattern, and unknown paths into other", () => {
    expect(pageUseRoute("/account/clubs/org_9/orders?member=per_1")).toEqual({ area: "portal", route: "/account/clubs/[organizationId]/orders" });
    expect(pageUseRoute("/account/events/camporee-2027")).toEqual({ area: "portal", route: "/account/events/[eventSlug]" });
    expect(pageUseRoute("/account/clubs/choose")).toEqual({ area: "portal", route: "/account/clubs/choose" });
    expect(pageUseRoute("/more/nothing-here/secret-id")).toEqual({ area: "staff", route: "other" });
  });
  it("counts nothing for public pages, the API and sensitive pages", () => {
    for (const path of [
      "/events/camporee", "/api/page-use",
      "/account/clubs/org_1/health", "/account/clubs/org_1/roster/mem_1/health", "/account/clubs/org_1/roster-health", "/account/area/health",
      "/more/health", "/more/health-records/org_1/mem_1", "/more/emergency-plan", "/more/incidents", "/admin/health-access", "/admin/background-checks",
      "/more/baptism-follow-up", "/admin/youth", "/more/kitchen-report", "/account/area-clubs/kitchen/evt_1", "/finance/scholarship-fund",
      "/more/honors/rosters", "/more/reports/clubs/packet/org_1", "/account/clubs/org_1/events/evt_1/packet",
    ]) expect(pageUseRoute(path), path).toBeNull();
  });
});

describe("the beacon", () => {
  it("stores only the day, area, route, role group and counts", async () => {
    expect((await post({ path: "/account/clubs/org_synthetic/orders", ttfbMs: 1500 })).status).toBe(204);
    expect(await written()).toEqual([new Date("2026-12-15T00:00:00Z"), "portal", "/account/clubs/[organizationId]/orders", "account-holder", 1, 1, 0]);
    expect((mocks.executeRaw.mock.calls[0][0].strings as string[]).join("")).not.toMatch(/userId|accountId|sessionId|organizationId|eventId|userAgent|address/);
  });
  it("folds every staff role into one group and every leader into another", async () => {
    await post({ path: "/overview" });
    mocks.clubs.mockResolvedValue([{ organizationId: "org_1" }]);
    await post({ path: "/account" });
    mocks.clubs.mockResolvedValue([]);
    mocks.coordinator.mockResolvedValue(true);
    await post({ path: "/account" });
    const values = await written();
    expect(values).toContain("staff");
    expect(values.slice(-7)).toEqual([expect.any(Date), "portal", "/account", "club-leader", 2, 0, 0]);
  });
  it("counts an error without a view", async () => {
    await post({ path: "/overview", error: true });
    expect((await written()).slice(-3)).toEqual([0, 0, 1]);
  });
  it("counts nothing when signed out, acting as a role, staff on the portal, opted out, excluded, cross-origin or malformed", async () => {
    mocks.staffSession.mockResolvedValue({ user: null });
    mocks.attendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    await post({ path: "/overview" });
    await post({ path: "/account" });
    mocks.attendee.mockResolvedValue({ account: { id: "a" }, via: "staff", sessionId: null });
    await post({ path: "/account" });
    mocks.attendee.mockResolvedValue({ account: { id: "a" }, via: "attendee", sessionId: "s" });
    mocks.acting.mockResolvedValue({ role: "CLUB_DIRECTOR" });
    await post({ path: "/account" });
    mocks.acting.mockResolvedValue(null);
    mocks.staffSession.mockResolvedValue({ user: { id: "u" } });
    await post({ path: "/overview" }, { "sec-gpc": "1" });
    await post({ path: "/overview" }, { dnt: "1" });
    await post({ path: "/overview", userId: "usr_1" });
    await post({ path: `/${"x".repeat(2000)}` });
    expect((await post({ path: "/overview" }, { origin: "https://elsewhere.example" })).status).toBe(403);
    mocks.staffSession.mockClear();
    await post({ path: "/more/health" });
    expect(mocks.staffSession).not.toHaveBeenCalled();
    expect(await written()).toEqual([]);
  });
  it("is a separate endpoint: the public beacons still read no session", () => {
    for (const file of ["app/api/public-metrics/route.ts", "app/api/public-metrics/page/route.ts"]) expect(readFileSync(file, "utf8")).not.toMatch(/current-session|current-attendee|cookies\(/);
  });
});

describe("small counts, retention and the report page", () => {
  const totals = [
    { area: "staff", route: "/overview", roleGroup: "staff", views: 40, slowLoads: 4, errors: 6 },
    { area: "staff", route: "/imports", roleGroup: "staff", views: 5, slowLoads: 0, errors: 0 },
    { area: "staff", route: "/rarely-opened", roleGroup: "staff", views: 4, slowLoads: 4, errors: 9 },
  ];
  const asRows = totals.map(({ views, slowLoads, errors, ...key }) => ({ ...key, _sum: { views, slowLoads, errors } }));

  it("never returns a number under 5", () => {
    const staff = buildUsageGroups(totals)[0];
    expect(staff.rows).toEqual([
      { area: "staff", route: "/overview", views: 40, slowLoads: null, errors: 6 },
      { area: "staff", route: "/imports", views: 5, slowLoads: null, errors: null },
    ]);
  });
  it("names little-used and never-opened pages without a number", () => {
    const little = littleUsedPages([{ area: "staff", route: "/overview", roleGroup: "staff", views: 40, slowLoads: 0, errors: 0 }, { area: "staff", route: "/imports", roleGroup: "staff", views: 4, slowLoads: 0, errors: 0 }]);
    expect(little.staff).not.toContain("/overview");
    expect(little.staff).toContain("/check-in");
    expect(little.staff).not.toContain("/more/health");
    expect(little.portal).toContain("/account/registrations");
  });
  it("totals the period only and keeps 13 months", async () => {
    await getPageUseSummary("2026-12-15", 90);
    expect(mocks.groupBy.mock.calls[0][0]).toMatchObject({ by: ["area", "route", "roleGroup"], where: { day: { gte: new Date("2026-09-17T00:00:00Z"), lte: new Date("2026-12-15T00:00:00Z") } } });
    expect(pageUseCutoff("2026-12-15")).toEqual(new Date("2025-11-15T00:00:00Z"));
    mocks.deleteMany.mockResolvedValue({ count: 3 });
    expect(await prunePageUse()).toBe(3);
    expect(mocks.deleteMany).toHaveBeenCalledWith({ where: { day: { lt: new Date("2025-11-15T00:00:00Z") } } });
  });
  it("is for system administrators only", async () => {
    for (const [user, to] of [[null, "/login"], [{ id: "u", globalRole: null }, "/no-access"]] as const) {
      mocks.staffSession.mockResolvedValue({ user });
      await expect(UsagePage({ searchParams: Promise.resolve({}) })).rejects.toThrow(`redirect:${to}`);
    }
    expect(mocks.groupBy).not.toHaveBeenCalled();
    mocks.staffSession.mockResolvedValue({ user: { id: "u", globalRole: "SYSTEM_ADMIN" } });
    mocks.groupBy.mockResolvedValue(asRows);
    const html = renderToStaticMarkup(createElement("div", null, await UsagePage({ searchParams: Promise.resolve({ days: "365" }) })));
    expect(html).toContain("/overview");
    expect(html).not.toContain("/rarely-opened");
    expect(html).toContain("/check-in: fewer than 5 views");
  });
  it("uses a recorded hit's time only to decide slow or not", async () => {
    recordPageUse({ area: "staff", route: "/overview", roleGroup: "staff", ttfbMs: 999 });
    expect((await written()).slice(-3)).toEqual([1, 0, 0]);
  });
});
