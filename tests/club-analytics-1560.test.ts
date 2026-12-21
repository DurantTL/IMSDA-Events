import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560 slice 2: club portal usage numbers. Pure counting plus who may open the page. Synthetic data only. */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  hasClubsAdministration: vi.fn(),
  isActiveYouthAdministrator: vi.fn(),
  getAreaMembership: vi.fn(),
  loadClubUsage: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/admin-roles", () => ({ hasClubsAdministration: mocks.hasClubsAdministration, isActiveYouthAdministrator: mocks.isActiveYouthAdministrator }));
vi.mock("@/modules/area-membership/repository", () => ({ getAreaMembership: mocks.getAreaMembership }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("@/modules/club-analytics/repository", () => ({ loadClubUsage: mocks.loadClubUsage }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => "/admin/analytics/clubs", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/admin-page-header", () => ({ AdminPageHeader: () => null }));

import { staffPlaceFor } from "@/components/staff-areas";
import { buildClubAnalytics } from "@/modules/club-analytics/page-model";
import ClubPortalUsagePage from "@/app/(workspace)/admin/analytics/clubs/page";
import {
  activeClubsByMonth,
  clubActivityRows,
  clubYearsToShow,
  itemsByMonth,
  lastTwelveMonths,
  moduleUsage,
  recordOnTime,
  recordsByClubYear,
  recordsByMonth,
  type AnalyticsClub,
  type ClubItem,
  type ClubSignal,
  type RecordFact,
} from "@/modules/club-analytics/domain";

const NOW = new Date("2026-12-15T18:00:00Z");
const clubs: AnalyticsClub[] = [
  { id: "a", name: "Synthetic Eagles", joinedOn: null },
  { id: "b", name: "Synthetic Falcons", joinedOn: null },
  { id: "c", name: "Synthetic Hawks", joinedOn: "2026-11-20" },
];
const ids = new Set(clubs.map((club) => club.id));
const at = (iso: string) => new Date(iso);

describe("lastTwelveMonths", () => {
  it("ends with the current conference month and runs across a year change", () => {
    const months = lastTwelveMonths(NOW);
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2026-01");
    expect(months[11]).toBe("2026-12");
    expect(lastTwelveMonths(at("2027-02-10T18:00:00Z"))[0]).toBe("2026-03");
  });

  it("uses conference time at a month edge", () => {
    // 2027-01-01 03:00 UTC is still December 31 in Central time.
    expect(lastTwelveMonths(at("2027-01-01T03:00:00Z"))[11]).toBe("2026-12");
  });
});

describe("activeClubsByMonth", () => {
  const signals: ClubSignal[] = [
    { clubId: "a", module: "roster", at: at("2026-11-05T15:00:00Z") },
    { clubId: "a", module: "roster", at: at("2026-11-06T15:00:00Z") },
    { clubId: "a", module: "orders", at: at("2026-11-07T15:00:00Z") },
    { clubId: "b", module: "monthlyRecords", at: at("2026-11-08T15:00:00Z") },
    { clubId: "b", module: "roster", at: at("2026-12-02T15:00:00Z") },
    { clubId: "gone", module: "roster", at: at("2026-12-02T15:00:00Z") },
  ];

  it("counts each club once a month, overall and by part", () => {
    const rows = activeClubsByMonth(signals, lastTwelveMonths(NOW), ids);
    const november = rows.find((row) => row.month === "2026-11")!;
    expect(november.active).toBe(2);
    expect(november.percent).toBe(67);
    expect(november.byModule.roster).toBe(1);
    expect(november.byModule.orders).toBe(1);
    expect(november.byModule.monthlyRecords).toBe(1);
    expect(november.byModule.money).toBe(0);
  });

  it("ignores clubs that are not in the list and months with nothing", () => {
    const rows = activeClubsByMonth(signals, lastTwelveMonths(NOW), ids);
    expect(rows.find((row) => row.month === "2026-12")!.active).toBe(1);
    expect(rows.find((row) => row.month === "2026-05")!.active).toBe(0);
  });

  it("gives no percent with no clubs", () => {
    expect(activeClubsByMonth([], ["2026-12"], new Set())[0]!.percent).toBeNull();
  });
});

describe("itemsByMonth", () => {
  it("counts forms, replies and orders, and how many clubs did them", () => {
    const items: ClubItem[] = [
      { clubId: "a", kind: "formSubmitted", at: at("2026-10-03T15:00:00Z") },
      { clubId: "a", kind: "formSubmitted", at: at("2026-10-04T15:00:00Z") },
      { clubId: "b", kind: "formSubmitted", at: at("2026-10-05T15:00:00Z") },
      { clubId: "b", kind: "madeFormReply", at: at("2026-10-05T15:00:00Z") },
      { clubId: "b", kind: "orderPlaced", at: at("2026-10-09T15:00:00Z") },
    ];
    const october = itemsByMonth(items, lastTwelveMonths(NOW), ids).find((row) => row.month === "2026-10")!;
    expect(october).toMatchObject({ formsSubmitted: 3, clubsSubmittingForms: 2, madeFormReplies: 1, ordersPlaced: 1, clubsOrdering: 1 });
  });
});

describe("moduleUsage", () => {
  it("lists the least used part first and counts the last 90 days", () => {
    const signals: ClubSignal[] = [
      { clubId: "a", module: "roster", at: at("2026-12-01T15:00:00Z") },
      { clubId: "b", module: "roster", at: at("2026-11-01T15:00:00Z") },
      { clubId: "a", module: "orders", at: at("2026-12-01T15:00:00Z") },
      { clubId: "b", module: "money", at: at("2026-06-01T15:00:00Z") },
    ];
    const rows = moduleUsage(signals, ids, NOW);
    expect(rows[0]!.clubsLast90).toBe(0);
    expect(rows.at(-1)!.key).toBe("roster");
    expect(rows.at(-1)!.clubsLast90).toBe(2);
    const money = rows.find((row) => row.key === "money")!;
    expect(money.clubsLast90).toBe(0);
    expect(money.clubsLast12Months).toBe(1);
    expect(rows.map((row) => row.clubsLast90)).toEqual([...rows.map((row) => row.clubsLast90)].sort((a, b) => a - b));
  });
});

describe("clubActivityRows", () => {
  it("gives the last activity day and the parts used in 90 days, by club name only", () => {
    const signals: ClubSignal[] = [
      { clubId: "a", module: "roster", at: at("2026-12-01T15:00:00Z") },
      { clubId: "a", module: "orders", at: at("2026-12-10T15:00:00Z") },
      { clubId: "b", module: "health", at: at("2026-04-01T15:00:00Z") },
    ];
    const rows = clubActivityRows(clubs, signals, NOW);
    expect(rows.find((row) => row.id === "a")).toEqual({ id: "a", name: "Synthetic Eagles", lastActivityOn: "2026-12-10", modulesLast90: ["roster", "orders"] });
    expect(rows.find((row) => row.id === "b")).toMatchObject({ lastActivityOn: "2026-04-01", modulesLast90: [] });
    expect(rows.find((row) => row.id === "c")).toMatchObject({ lastActivityOn: null, modulesLast90: [] });
    expect(Object.keys(rows[0]!).sort()).toEqual(["id", "lastActivityOn", "modulesLast90", "name"]);
  });
});

describe("Monthly Records submitted against due", () => {
  const record = (clubId: string, reportMonth: string, status: "DRAFT" | "SUBMITTED", first: string | null, onTimePoints = 0): RecordFact => ({ clubId, clubYear: "2026-27", reportMonth, status, firstSubmittedAt: first ? at(first) : null, onTimePoints });

  it("decides on time from the first submission, else from the stored points", () => {
    expect(recordOnTime({ reportMonth: "2026-10", firstSubmittedAt: at("2026-11-10T20:00:00Z"), onTimePoints: 0 })).toBe(true);
    expect(recordOnTime({ reportMonth: "2026-10", firstSubmittedAt: at("2026-11-11T20:00:00Z"), onTimePoints: 25 })).toBe(false);
    expect(recordOnTime({ reportMonth: "2026-10", firstSubmittedAt: null, onTimePoints: 25 })).toBe(true);
    expect(recordOnTime({ reportMonth: "2026-10", firstSubmittedAt: null, onTimePoints: 0 })).toBe(false);
  });

  const records = [
    record("a", "2026-10", "SUBMITTED", "2026-11-05T20:00:00Z"),
    record("b", "2026-10", "SUBMITTED", "2026-11-14T20:00:00Z"),
    record("a", "2026-11", "SUBMITTED", "2026-12-02T20:00:00Z"),
    record("b", "2026-11", "DRAFT", null),
  ];

  it("counts due, on time, late and missing for each closed month", () => {
    const rows = recordsByMonth("2026-27", clubs, records, NOW);
    const october = rows.find((row) => row.month === "2026-10")!;
    // Hawks joined Nov 20, so it owes nothing for October.
    expect(october).toMatchObject({ due: 2, submitted: 2, onTime: 1, late: 1, missing: 0, notYetDue: null, onTimePercent: 50, closed: true });
    const november = rows.find((row) => row.month === "2026-11")!;
    expect(november).toMatchObject({ due: 3, submitted: 1, onTime: 1, late: 0, missing: 2, closed: true });
  });

  it("shows an open month as not yet due, never missing, and stops at the current month", () => {
    const rows = recordsByMonth("2026-27", clubs, records, NOW);
    const december = rows.at(-1)!;
    expect(december.month).toBe("2026-12");
    expect(december).toMatchObject({ closed: false, missing: null, notYetDue: 3, submitted: 0 });
    expect(rows).toHaveLength(4);
  });

  it("keeps a month a late-joining club filed anyway", () => {
    const filed = [...records, record("c", "2026-10", "SUBMITTED", "2026-11-25T20:00:00Z")];
    expect(recordsByMonth("2026-27", clubs, filed, NOW).find((row) => row.month === "2026-10")!.due).toBe(3);
  });

  it("adds up a club year over months already past their due date only", () => {
    const [year] = recordsByClubYear(["2026-27"], clubs, records, NOW);
    expect(year).toMatchObject({ clubYear: "2026-27", due: 7, submitted: 3, onTime: 2, late: 1, missing: 4 });
  });
});

describe("clubYearsToShow", () => {
  it("is the current club year and two before, plus a selected older one", () => {
    expect(clubYearsToShow("2026-27", "2026-27")).toEqual(["2026-27", "2025-26", "2024-25"]);
    expect(clubYearsToShow("2021-22", "2026-27")[0]).toBe("2021-22");
  });
});

describe("the page", () => {
  const model = (clubYear = "2026-27") => ({
    clubs,
    signals: [
      { clubId: "a", module: "roster", at: at("2026-12-10T15:00:00Z") },
      { clubId: "b", module: "orders", at: at("2026-12-09T15:00:00Z") },
    ] as ClubSignal[],
    items: [] as ClubItem[],
    records: [{ clubId: "a", clubYear, reportMonth: "2026-10", status: "SUBMITTED", firstSubmittedAt: at("2026-11-05T20:00:00Z"), onTimePoints: 25 }] as RecordFact[],
  });
  const render = async (search: Record<string, string> = {}) => renderToStaticMarkup(createElement("div", null, await ClubPortalUsagePage({ searchParams: Promise.resolve(search) })));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    mocks.getCurrentSession.mockReset();
    mocks.hasClubsAdministration.mockReset();
    mocks.isActiveYouthAdministrator.mockReset();
    mocks.isActiveYouthAdministrator.mockResolvedValue(false);
    mocks.getAreaMembership.mockReset();
    mocks.getAreaMembership.mockRejectedValue(new Error("down"));
    mocks.loadClubUsage.mockReset();
    mocks.loadClubUsage.mockResolvedValue(model());
  });

  it("sends a signed-out visitor to sign in and anyone without Clubs administration to no access", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    await expect(render()).rejects.toThrow("redirect:/login");
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", globalRole: null } });
    mocks.hasClubsAdministration.mockResolvedValue(false);
    await expect(render()).rejects.toThrow("redirect:/no-access");
    expect(mocks.loadClubUsage).not.toHaveBeenCalled();
  });

  it("shows Youth Admin the membership panel for every club and nothing else", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u3", globalRole: null } });
    mocks.hasClubsAdministration.mockResolvedValue(false);
    mocks.isActiveYouthAdministrator.mockResolvedValue(true);
    const html = await render();
    expect(html).toContain("Membership, honors and event attendance");
    expect(html).toContain("always show the current club year and the three before it");
    expect(html).toContain("is unavailable"); // the membership read failed in this test: said plainly, not zero
    expect(mocks.getAreaMembership).toHaveBeenCalled();
    expect(mocks.loadClubUsage).not.toHaveBeenCalled();
    expect(html).not.toContain("Clubs active each month");
  });

  it("shows club names, the definition of active and the sections, and nothing about people", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u2", globalRole: null } });
    mocks.hasClubsAdministration.mockResolvedValue(true);
    const html = await render();
    expect(html).toContain("A club counts as active in a month");
    expect(html).toContain("Synthetic Eagles");
    expect(html).toContain("Clubs active each month");
    expect(html).toContain("Monthly Records: submitted against due");
    expect(html).toContain("Forms and orders");
    expect(html).toContain("Features used least");
    expect(html).toContain("Showing 1–3 of 3 clubs");
    expect(html).toContain("Dec 10, 2026");
    expect(html).toContain("No activity in the last 12 months");
  });

  it("sorts the club table from its headers and pages it", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u2", globalRole: null } });
    mocks.hasClubsAdministration.mockResolvedValue(true);
    const html = await render({ clubsSort: "c0", clubsDir: "desc" });
    expect(html.indexOf("Synthetic Hawks")).toBeLessThan(html.indexOf("Synthetic Eagles"));
    expect(html).toContain("clubsSort=c1");
  });
});

describe("the active tile and the club table agree", () => {
  it("counts a club active in the last 90 days by the same rule as its row", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    const exactlyNinetyDaysAgo = new Date(NOW.getTime() - 90 * 24 * 60 * 60 * 1000);
    mocks.loadClubUsage.mockResolvedValue({
      clubs,
      signals: [
        { clubId: "a", module: "roster", at: at("2026-12-10T15:00:00Z") },
        { clubId: "b", module: "orders", at: exactlyNinetyDaysAgo },
      ] as ClubSignal[],
      items: [] as ClubItem[],
      records: [] as RecordFact[],
    });
    const result = await buildClubAnalytics(NOW, "2026-27");
    expect(result.totals.activeLast90).toBe(result.clubs.filter((club) => club.modulesLast90.length > 0).length);
    expect(result.totals.activeLast90).toBe(1);
    expect(result.totals.inactive12).toBe(1);
  });
});

describe("where the page sits in the staff menus", () => {
  it("lights the Monthly records tab and its Club portal usage view", () => {
    expect(staffPlaceFor("/admin/analytics/clubs")).toMatchObject({ area: "clubs", tab: "monthly-records", view: "/admin/analytics/clubs" });
  });
});
