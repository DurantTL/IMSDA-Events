import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { summarizeClub } from "@/modules/club-reports/area-summary-domain";
import { clubDirectoryClubHref, clubSummaryHref } from "@/modules/club-reports/club-directory-domain";

const mocks = vi.hoisted(() => ({ session: vi.fn(), allowed: vi.fn(), clubs: vi.fn(), events: vi.fn(), newYear: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); }, useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => "/admin/clubs/summary", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/access/admin-roles", () => ({ hasClubsAdministration: mocks.allowed }));
vi.mock("@/modules/club-reports/area-summary-repository", () => ({ getAreaClubsSummary: mocks.clubs, listAreaClubEvents: mocks.events }));
vi.mock("@/modules/club-rosters/carry-forward", () => ({ listClubsNewYearStatus: mocks.newYear }));
vi.mock("@/components/admin-page-header", () => ({ AdminPageHeader: () => null }));
import Page from "@/app/(workspace)/admin/clubs/summary/page";

const now = new Date("2026-10-26T18:00:00Z");
const clubYear = "2026-27";
const synthetic = (i: number) => summarizeClub({ id: `club-${i}`, name: `Synthetic Club ${String(i).padStart(2, "0")}`, church: "Cedar Church", directors: [], rosterSize: i, registrationOnTime: false, reports: [], backgroundChecks: { missing: 0, notInCompliance: 0, expiringSoon: 0 } }, clubYear, now);
const render = async (search: Parameters<typeof Page>[0]["searchParams"] extends Promise<infer S> ? S : never = {}) => renderToStaticMarkup(await Page({ searchParams: Promise.resolve(search) }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now); vi.clearAllMocks();
  mocks.session.mockResolvedValue({ user: { id: "synthetic-admin", globalRole: null } });
  mocks.allowed.mockResolvedValue(true);
  mocks.clubs.mockResolvedValue(Array.from({ length: 15 }, (_, i) => synthetic(i)));
  mocks.events.mockResolvedValue([]); mocks.newYear.mockResolvedValue(null);
});
afterEach(() => vi.useRealTimers());

describe("staff club directory page", () => {
  it("gates all reads for signed-out or unauthorized visitors", async () => {
    mocks.session.mockResolvedValue({ user: null });
    await expect(render()).rejects.toThrow("redirect:/login");
    mocks.session.mockResolvedValue({ user: { id: "ordinary-user" } }); mocks.allowed.mockResolvedValue(false);
    await expect(render()).rejects.toThrow("redirect:/no-access");
    expect(mocks.clubs).not.toHaveBeenCalled(); expect(mocks.events).not.toHaveBeenCalled(); expect(mocks.newYear).not.toHaveBeenCalled();
  });

  it("defaults to 12 club cards with year-aware name and Open club links, without the report tables", async () => {
    const html = await render({ year: "2024-25" });
    expect(html.match(/Open club /g)).toHaveLength(12);
    // 2024-25 is a year the directory offers, and the club page opens it (#1304).
    const returnTo = clubSummaryHref({ clubYear: "2024-25" });
    expect(html).toContain(`href="${clubDirectoryClubHref("club-0", "2024-25", returnTo).replaceAll("&", "&amp;")}"`);
    expect(html).toContain("club?year=2024-25&amp;from=%2Fadmin%2Fclubs%2Fsummary%3Fyear%3D2024-25");
    expect(html).toContain("Cedar Church"); expect(html).toContain("roster members");
    expect(html).toContain("Showing 1–12 of 15 active clubs");
    expect(html).not.toContain("<table"); expect(mocks.events).not.toHaveBeenCalled();
    expect(html).toContain("Summary CSV"); expect(html).toContain("Points CSV");
  });

  it("preserves search/filter/year in paging and distinguishes no matches from an empty directory", async () => {
    const html = await render({ year: clubYear, q: "Cedar", attention: "needs-attention", page: "2" });
    expect(html.match(/Open club /g)).toHaveLength(3);
    expect(html).toContain("Showing 13–15 of 15 matching clubs (15 active clubs in total)");
    expect(html).toContain('q=Cedar&amp;attention=needs-attention');
    expect(html).toContain("Clear filters");
    expect(await render({ q: "absent" })).toContain("No clubs match these filters");
    mocks.clubs.mockResolvedValue([]);
    expect(await render()).toContain("No active clubs for this club year");
  });

  it("shows only the chosen report and keeps points sort links in that view", async () => {
    const points = await render({ year: clubYear, view: "points", sort: "name" });
    expect(points).toContain('id="points"'); expect(points).toContain("Top 10 clubs by total points");
    // The staff points view has no sort links any more (#1314); the nav link keeps whatever sort it was opened with.
    expect(points).toContain('view=points&amp;sort=name#points');
    expect(await render({ year: clubYear, view: "points" })).toContain('view=points&amp;sort=points#points');
    expect(points).not.toContain('aria-label="Clubs"'); expect(points).not.toContain('id="monthly-records"');
    const records = await render({ year: clubYear, view: "records" });
    expect(records).toContain('id="monthly-records"'); expect(records).toContain("Full-year grid and yearly totals");
    expect(records).toContain("Sterling Volunteers counts"); expect(records).not.toContain('id="points"');
    const events = await render({ year: clubYear, view: "events" });
    expect(events).toContain("No club events this club year"); expect(events).not.toContain('id="points"');
    expect(mocks.events).toHaveBeenCalledWith(clubYear, { kinds: ["PATHFINDER", "ADVENTURER"] });
  });

  it("keeps one link per club card and the club name as a plain heading (#1304)", async () => {
    const html = await render();
    expect(html.match(/href="\/admin\/organizations\/club-0\/club/g)).toHaveLength(1);
    expect(html).toContain('<h3 translate="no">Synthetic Club 00</h3>');
  });

  it("offers the delete and deactivate page on each card to system administrators only", async () => {
    expect(await render()).not.toContain("/admin/organizations?kind=CLUB");
    mocks.session.mockResolvedValue({ user: { id: "synthetic-sysadmin", globalRole: "SYSTEM_ADMIN" } });
    const html = await render();
    expect(html).toContain("/admin/organizations?kind=CLUB&amp;q=Synthetic%20Club%2000");
    expect(html).toContain("Edit, deactivate or delete");
  });

  it("drops search and attention from report links but keeps the year (#1304)", async () => {
    const html = await render({ year: "2024-25", q: "Cedar", attention: "needs-attention", view: "records" });
    expect(html).toContain('href="/admin/clubs/summary?year=2024-25&amp;view=points&amp;sort=points#points"');
    expect(html).toContain('href="/admin/clubs/summary?year=2024-25&amp;view=events#club-events"');
    // The records view has its own search (#1313), so only the other views' links are checked for dropped filters.
    expect(html).not.toContain("attention=needs-attention");
    expect(html).not.toContain('name="attention"');
    // The points view has its own search (#1314).
    for (const view of ["events"]) {
      const other = await render({ year: "2024-25", q: "Cedar", attention: "needs-attention", view });
      expect(other).not.toContain("q=Cedar");
      expect(other).not.toContain("attention=needs-attention");
      expect(other).not.toContain('name="q"');
      expect(other).not.toContain('name="attention"');
    }
    // The directory view still carries its own filters.
    expect(await render({ q: "Cedar", attention: "needs-attention" })).toContain("q=Cedar&amp;attention=needs-attention");
  });

  it("shows the carry-forward status only when clubs exist, as before #1298 (#1304)", async () => {
    mocks.newYear.mockResolvedValue({ toClubYear: "2026-27", clubs: [], notStarted: [] });
    expect(await render()).not.toContain("Roster carry-forward status");
    mocks.newYear.mockResolvedValue({ toClubYear: "2026-27", clubs: [{ organizationId: "club-1" }], notStarted: [] });
    expect(await render()).toContain("Roster carry-forward status");
  });
});
