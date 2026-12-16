import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: /admin/analytics/site is for system administrators only. Synthetic data only. */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  summary: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => "/admin/analytics/site", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/modules/calendar/repository", () => ({ conferenceToday: () => "2026-12-15" }));
vi.mock("@/components/admin-section-header", () => ({ AdminSectionHeaderFor: () => null }));
vi.mock("@/modules/public-metrics/pages-repository", () => ({ getPageAnalyticsSummary: mocks.summary }));

import SitePage from "@/app/(workspace)/admin/analytics/site/page";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.summary.mockResolvedValue({
    from: "2026-11-16", to: "2026-12-15", days: 30,
    totals: { views: 0, visits: 0, botViews: 0, notFound: 0, serverErrors: 0 },
    daily: [{ day: "2026-12-15", start: "2026-12-15", end: "2026-12-15", days: 1, views: 0, visits: 0, botViews: 0 }],
    pages: [], unmatched: { shown: [], hiddenCount: 0, hiddenTotal: 0 }, errors: [],
  });
});

describe("the public site pages page", () => {
  it("sends a signed-out visitor to sign in and a non-administrator away, without reading counts", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    await expect(SitePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/login");
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u", globalRole: null } });
    await expect(SitePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/no-access");
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u", globalRole: "EVENT_STAFF" } });
    await expect(SitePage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/no-access");
    expect(mocks.summary).not.toHaveBeenCalled();
  });
  it("shows the page to a system administrator", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u", globalRole: "SYSTEM_ADMIN" } });
    const html = renderToStaticMarkup(createElement("div", null, await SitePage({ searchParams: Promise.resolve({}) })));
    expect(html).toContain("Public site pages and problems");
  });
});
