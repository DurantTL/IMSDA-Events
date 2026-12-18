import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: a club's own numbers for its director and deputy. Synthetic data only. */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  getClubRoleAccessForPage: vi.fn(),
  loadOwnClubUsage: vi.fn(),
  loadClubUsage: vi.fn(),
}));
vi.mock("@/modules/club-rosters/access", () => ({ getClubRoleAccessForPage: mocks.getClubRoleAccessForPage }));
vi.mock("@/modules/club-analytics/repository", () => ({ loadOwnClubUsage: mocks.loadOwnClubUsage, loadClubUsage: mocks.loadClubUsage }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("not-found"); }, redirect: vi.fn(), usePathname: () => "/", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import ClubNumbersPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/numbers/page";
import { buildOwnClubAnalytics } from "@/modules/club-analytics/page-model";

const NOW = new Date("2026-12-15T18:00:00Z");
const at = (value: string) => new Date(value);
const own = { id: "a", name: "Synthetic Eagles", joinedOn: null };
const usage = () => ({
  clubs: [own],
  signals: [{ clubId: "a", module: "roster", at: at("2026-12-10T15:00:00Z") }],
  items: [{ clubId: "a", kind: "orderPlaced", at: at("2026-12-01T15:00:00Z") }],
  records: [{ clubId: "a", clubYear: "2026-27", reportMonth: "2026-10", status: "SUBMITTED", firstSubmittedAt: at("2026-11-05T20:00:00Z"), onTimePoints: 25 }],
});
const open = (role: string) => ({ state: "OK", club: { organizationId: "a", name: "Synthetic Eagles", role }, capabilities: {}, actor: { kind: "ATTENDEE" } });
const render = async () => renderToStaticMarkup(createElement("div", null, await ClubNumbersPage({ params: Promise.resolve({ organizationId: "a" }), searchParams: Promise.resolve({}) })));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.loadOwnClubUsage.mockResolvedValue(usage());
});

describe("buildOwnClubAnalytics", () => {
  it("reads only the one club, never the conference-wide counts", async () => {
    const model = await buildOwnClubAnalytics("a", NOW, "2026-27");
    expect(mocks.loadOwnClubUsage).toHaveBeenCalledWith("a", NOW, expect.any(Array));
    expect(mocks.loadClubUsage).not.toHaveBeenCalled();
    expect(model?.lastActivityOn).toBe("2026-12-10");
    expect(model?.partsUsedLast90).toEqual(["roster"]);
    expect(model?.recordsByMonth.find((row) => row.month === "2026-10")).toMatchObject({ submitted: 1, onTime: 1 });
    expect(model?.itemsByMonth.at(-1)?.ordersPlaced).toBe(1);
  });

  it("answers null for a club that is not an active club", async () => {
    mocks.loadOwnClubUsage.mockResolvedValue(null);
    expect(await buildOwnClubAnalytics("zzz", NOW, "2026-27")).toBeNull();
  });
});

describe("the Club numbers page", () => {
  it("shows a director this club's numbers and no names of people", async () => {
    mocks.getClubRoleAccessForPage.mockResolvedValue(open("DIRECTOR"));
    const html = await render();
    expect(html).toContain("Club numbers");
    expect(html).toContain("Monthly Records");
    expect(html).toContain("Dec 10, 2026");
    expect(mocks.loadOwnClubUsage).toHaveBeenCalledWith("a", expect.any(Date), expect.any(Array));
  });

  it("shows a deputy the page too", async () => {
    mocks.getClubRoleAccessForPage.mockResolvedValue(open("DEPUTY"));
    expect(await render()).toContain("Club numbers");
  });

  it.each(["REGISTRAR", "REPORTER"])("turns a %s away without reading anything", async (role) => {
    mocks.getClubRoleAccessForPage.mockResolvedValue(open(role));
    const html = await render();
    expect(html).toContain("isn&#x27;t part of your club role");
    expect(mocks.loadOwnClubUsage).not.toHaveBeenCalled();
  });

  it("reads nothing when access is not open", async () => {
    mocks.getClubRoleAccessForPage.mockResolvedValue({ state: "NOT_FOUND" });
    expect(await render()).toBe("<div></div>");
    expect(mocks.loadOwnClubUsage).not.toHaveBeenCalled();
  });

  it("says unavailable, not zero, when the read fails", async () => {
    mocks.getClubRoleAccessForPage.mockResolvedValue(open("DIRECTOR"));
    mocks.loadOwnClubUsage.mockRejectedValue(new Error("db down"));
    const html = await render();
    expect(html).toContain("unavailable");
    expect(html).not.toContain("Latest activity");
  });

  it("answers not found for a club that is not active", async () => {
    mocks.getClubRoleAccessForPage.mockResolvedValue(open("DIRECTOR"));
    mocks.loadOwnClubUsage.mockResolvedValue(null);
    await expect(render()).rejects.toThrow("not-found");
  });
});
