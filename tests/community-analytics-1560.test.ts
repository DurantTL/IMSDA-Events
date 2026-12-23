import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Community health (#1560, ADR 0022): club participation year over year, system administrators only. The rules (what is
 * registered, retention, rates, groups) and the reads, against an in-memory database. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- the fake database receives loosely typed Prisma arguments
const db = vi.hoisted(() => ({ orgs: [] as Record<string, any>[], roster: [] as Record<string, any>[], reports: [] as Record<string, any>[], events: [] as Record<string, any>[], regs: [] as Record<string, any>[], fail: false })); // eslint-disable-line @typescript-eslint/no-explicit-any
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }),
}));

const isConferenceClub = (org: Row | undefined, where?: Row) => Boolean(org) && org!.type === "CLUB" && (org!.guestEventId ?? null) === null && (!where || where.guestEventId === null);
const client = {
  adventurerMonthlyReportSetting: { findUnique: async () => null },
  clubRosterMember: {
    groupBy: async ({ where }: { where: Row }) => {
      if (db.fail) throw new Error("database is down");
      const counts = new Map<string, number>();
      for (const row of db.roster) {
        if (row.clubYear !== where.clubYear || row.status !== where.status) continue;
        if (!isConferenceClub(db.orgs.find((org) => org.id === row.organizationId), where.organization)) continue;
        const key = `${row.organizationId}|${row.attendeeType}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return [...counts].map(([key, count]) => { const [organizationId, attendeeType] = key.split("|"); return { organizationId, attendeeType, _count: { _all: count } }; });
    },
  },
  organization: {
    findMany: async ({ where }: { where: Row }) => db.orgs
      .filter((org) => where.id.in.includes(org.id) && isConferenceClub(org, where))
      .map((org) => ({ id: org.id, clubKind: org.clubKind, district: org.district ?? null, createdAt: new Date("2020-01-01T00:00:00Z"), newClubApplicationCreated: null })),
  },
  clubMonthlyReport: {
    findMany: async ({ where }: { where: Row }) => db.reports.filter((row) => row.clubYear === where.clubYear && where.organizationId.in.includes(row.organizationId)),
  },
  clubEventRegistration: {
    findMany: async ({ where }: { where: Row }) => db.regs
      .filter((reg) => where.organizationId.in.includes(reg.organizationId))
      .filter((reg) => {
        const event = db.events.find((candidate) => candidate.id === reg.eventId)!;
        const filter = where.event;
        return event.isPublished === filter.isPublished && event.audience === filter.audience && event.startsAt >= filter.startsAt.gte && event.startsAt < filter.startsAt.lt;
      })
      .filter((reg) => where.registration.status.in.includes(reg.status))
      .map((reg) => ({ organizationId: reg.organizationId })),
  },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logWarn: vi.fn(), logError: vi.fn(), logInfo: vi.fn() }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/login-redirect", () => ({ staffLoginRedirectPath: async () => "/login" }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => "/admin/analytics/community", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/components/admin-section-header", () => ({ AdminSectionHeaderFor: () => null }));

import CommunityHealthPage from "@/app/(workspace)/admin/analytics/community/page";
import {
  NO_DISTRICT,
  byDistrict,
  byMinistry,
  countChange,
  eventRegistrationsByKind,
  figuresFor,
  onTimeRate,
  parseCommunityYear,
  percentText,
  previousClubYear,
  rateChange,
  retentionOf,
  submissionRate,
  yearRows,
  type CommunityClub,
  type YearInput,
} from "@/modules/community-analytics/domain";
import { getCommunityData } from "@/modules/community-analytics/repository";

const now = new Date("2026-11-12T15:00:00.000Z");

const club = (id: string, kind: CommunityClub["kind"], district: string | null = null, joinedOn: string | null = null): CommunityClub => ({ id, kind, district, joinedOn });
const rosterOf = (organizationId: string, youth: number, adults: number, staff = 0) => [
  { organizationId, attendeeType: "YOUTH", count: youth },
  { organizationId, attendeeType: "ADULT", count: adults },
  ...(staff ? [{ organizationId, attendeeType: "STAFF", count: staff }] : []),
];
const filed = (organizationId: string, reportMonth: string, firstSubmittedAt: string, status = "SUBMITTED") => ({ organizationId, reportMonth, status, firstSubmittedAt: new Date(firstSubmittedAt) });

const current: YearInput = {
  clubYear: "2026-27",
  clubs: [club("a", "PATHFINDER", "North"), club("b", "PATHFINDER", "North"), club("c", "ADVENTURER", "South")],
  roster: [...rosterOf("a", 10, 3, 1), ...rosterOf("b", 6, 2), ...rosterOf("c", 8, 2)],
  reports: [
    filed("a", "2026-09", "2026-10-05T15:00:00Z"), filed("a", "2026-10", "2026-11-05T15:00:00Z"),
    filed("b", "2026-09", "2026-10-20T15:00:00Z"), filed("b", "2026-10", "2026-11-01T15:00:00Z", "DRAFT"),
  ],
  eventRegistrations: [{ organizationId: "a" }, { organizationId: "a" }, { organizationId: "c" }],
};
const previous: YearInput = {
  clubYear: "2025-26",
  clubs: [club("a", "PATHFINDER", "North"), club("b", "PATHFINDER", "North"), club("d", "PATHFINDER"), club("e", "PATHFINDER", "North")],
  roster: [...rosterOf("a", 9, 3), ...rosterOf("b", 5, 2), ...rosterOf("d", 4, 1), ...rosterOf("e", 3, 1)],
  reports: [],
  eventRegistrations: [{ organizationId: "a" }],
};

describe("figuresFor", () => {
  it("totals the roster without naming anyone, and splits youth from adults and staff", () => {
    expect(figuresFor(current, now)).toMatchObject({ clubs: 3, members: 32, youth: 24, adultsAndStaff: 8, eventRegistrations: 3, clubsRegisteringForEvents: 2 });
  });
  it("counts the Monthly Records of months already past their due date", () => {
    const figures = figuresFor(current, now);
    // September and October are past due for three clubs: 6 months; a, b (September) and a (October) are submitted; b's October is a draft.
    expect(figures).toMatchObject({ recordsDue: 6, recordsSubmitted: 3, recordsOnTime: 2 });
    expect(submissionRate(figures)).toBe(0.5);
    expect(onTimeRate(figures)).toBeCloseTo(1 / 3);
    expect(percentText(submissionRate(figures))).toBe("50%");
  });
  it("does not owe a new club the months before it joined, unless it filed one anyway", () => {
    const input: YearInput = { ...current, clubs: [club("n", "PATHFINDER", null, "2026-10-02")], roster: rosterOf("n", 4, 1), reports: [], eventRegistrations: [] };
    expect(figuresFor(input, now).recordsDue).toBe(1);
    expect(figuresFor({ ...input, reports: [filed("n", "2026-09", "2026-10-05T15:00:00Z")] }, now)).toMatchObject({ recordsDue: 2, recordsSubmitted: 1 });
  });
  it("gives no rate when no month is due yet", () => {
    const early = new Date("2026-09-05T15:00:00Z");
    expect(submissionRate(figuresFor({ ...current, clubYear: "2026-27" }, early))).toBeNull();
    expect(percentText(null)).toBe("No data");
  });
});

describe("retention and change", () => {
  it("compares the clubs registered in both years", () => {
    expect(retentionOf(previous, current)).toEqual({ previous: 4, returned: 2, notReturned: 2, newOrReturning: 1, rate: 0.5 });
    expect(retentionOf(previous, current, (item) => item.kind === "ADVENTURER")).toEqual({ previous: 0, returned: 0, notReturned: 0, newOrReturning: 1, rate: null });
    expect(retentionOf(null, current)).toBeNull();
  });
  it("words a change in counts and in percentage points, and says nothing without an earlier year", () => {
    expect(countChange(3, 4, "2025-26")).toEqual({ direction: "down", text: "Down 1 from 2025-26 (4 to 3)." });
    expect(countChange(4, 4, "2025-26")?.direction).toBe("same");
    expect(countChange(3, null, null)).toBeNull();
    expect(rateChange(0.5, 0.4, "2025-26")).toEqual({ direction: "up", text: "Up 10 percentage points from 2025-26." });
    expect(rateChange(0.5, 0.49, "2025-26")?.text).toBe("Up 1 percentage point from 2025-26.");
    expect(rateChange(null, 0.4, "2025-26")).toBeNull();
  });
});

describe("groups", () => {
  it("groups by ministry in a fixed order, with retention against the year before", () => {
    const rows = byMinistry(current, previous, now);
    expect(rows.map((row) => row.group)).toEqual(["Pathfinder club", "Adventurer club"]);
    expect(rows[0]).toMatchObject({ clubs: 2, previousClubs: 4, retained: 2, retentionRate: 0.5, members: 22 });
    expect(rows[1]).toMatchObject({ clubs: 1, previousClubs: 0, retained: 0, retentionRate: null, members: 10, eventRegistrations: 1 });
  });
  it("groups by district by name, with clubs that have none last, and keeps a district only the earlier year had", () => {
    const rows = byDistrict(current, previous, now);
    expect(rows.map((row) => row.group)).toEqual(["North", "South", NO_DISTRICT]);
    expect(rows.find((row) => row.group === NO_DISTRICT)).toMatchObject({ clubs: 0, previousClubs: 1, retained: 0, retentionRate: 0 });
    expect(rows[0]).toMatchObject({ clubs: 2, previousClubs: 3, retained: 2 });
    expect(rows[0]!.retentionRate).toBeCloseTo(2 / 3);
  });
  it("has no previous figures when no earlier year is read", () => {
    expect(byMinistry(current, null, now)[0]).toMatchObject({ previousClubs: null, retained: null, retentionRate: null });
  });
  it("counts event registrations for each club type", () => {
    expect(eventRegistrationsByKind(current).map((row) => [row.label, row.registrations, row.clubs, row.clubsRegistered])).toEqual([["Pathfinder club", 2, 1, 2], ["Adventurer club", 1, 1, 1]]);
  });
  it("lists years oldest first, each compared with the year before it in the list", () => {
    const rows = yearRows([previous, current], now);
    expect(rows.map((row) => row.clubYear)).toEqual(["2025-26", "2026-27"]);
    expect(rows[0]!.retention).toBeNull();
    expect(rows[1]!.retention?.rate).toBe(0.5);
    expect(rows[1]!.byKind).toEqual({ PATHFINDER: 2, ADVENTURER: 1 });
  });
});

describe("club years", () => {
  it("steps back a year and accepts only a real club year", () => {
    expect(previousClubYear("2026-27")).toBe("2025-26");
    expect(previousClubYear("2000-01", 1)).toBe("1999-00");
    expect(parseCommunityYear("2026-27")).toBe("2026-27");
    for (const bad of ["2026-28", "2026", "26-27", "2026-27; drop", undefined, ["2026-27"]]) expect(parseCommunityYear(bad as string)).toBeNull();
  });
});

describe("getCommunityData", () => {
  beforeEach(() => {
    Object.assign(db, { orgs: [], roster: [], reports: [], events: [], regs: [], fail: false });
    db.orgs.push(
      { id: "pf", type: "CLUB", clubKind: "PATHFINDER", district: "North", guestEventId: null },
      { id: "adv", type: "CLUB", clubKind: "ADVENTURER", district: null, guestEventId: null },
      { id: "visiting", type: "CLUB", clubKind: "PATHFINDER", district: "North", guestEventId: "event-1" },
      { id: "church", type: "CHURCH", clubKind: "PATHFINDER", district: "North", guestEventId: null },
    );
    const member = (organizationId: string, clubYear: string, attendeeType = "YOUTH", status = "ACTIVE") => db.roster.push({ organizationId, clubYear, attendeeType, status });
    for (const id of ["pf", "visiting", "church"]) { member(id, "2026-27"); member(id, "2026-27", "ADULT"); }
    member("pf", "2025-26"); member("adv", "2025-26");
    member("adv", "2026-27", "YOUTH", "REMOVED");
    db.events.push(
      { id: "e1", isPublished: true, audience: "CLUB", startsAt: new Date("2026-10-10T15:00:00Z") },
      { id: "e2", isPublished: false, audience: "CLUB", startsAt: new Date("2026-10-11T15:00:00Z") },
      { id: "e3", isPublished: true, audience: "CLUB", startsAt: new Date("2027-09-02T15:00:00Z") },
      { id: "e4", isPublished: true, audience: "CLUB", startsAt: new Date("2025-10-10T15:00:00Z") },
    );
    for (const [eventId, status] of [["e1", "SUBMITTED"], ["e1", "DRAFT"], ["e2", "SUBMITTED"], ["e3", "CONFIRMED"], ["e4", "CONFIRMED"]] as const) db.regs.push({ eventId, organizationId: "pf", status });
    db.reports.push({ organizationId: "pf", clubYear: "2026-27", reportMonth: "2026-09", status: "SUBMITTED", firstSubmittedAt: new Date("2026-10-05T15:00:00Z") });
  });

  it("reads four club years, oldest first, ending with the selected one", async () => {
    const data = await getCommunityData("2026-27");
    expect(data.years.map((year) => year.clubYear)).toEqual(["2023-24", "2024-25", "2025-26", "2026-27"]);
    expect(data.selected.clubYear).toBe("2026-27");
    expect(data.previous.clubYear).toBe("2025-26");
  });

  it("counts a club registered only for the years its roster has an active member, and leaves out visiting clubs and non-clubs", async () => {
    const { selected, previous: before } = await getCommunityData("2026-27");
    expect(selected.clubs.map((item) => item.id)).toEqual(["pf"]);
    expect(before.clubs.map((item) => item.id).sort()).toEqual(["adv", "pf"]);
    expect(selected.roster.reduce((sum, row) => sum + row.count, 0)).toBe(2);
    expect(JSON.stringify(selected)).not.toContain("visiting");
  });

  it("counts only submitted or confirmed registrations for published club events inside the club year", async () => {
    const { selected, previous: before } = await getCommunityData("2026-27");
    expect(selected.eventRegistrations).toEqual([{ organizationId: "pf" }]);
    expect(before.eventRegistrations).toEqual([{ organizationId: "pf" }]);
  });

  it("draws the club year from Central midnight on September 1, not UTC midnight", async () => {
    db.events.length = 0;
    db.regs.length = 0;
    db.events.push(
      { id: "late-aug", isPublished: true, audience: "CLUB", startsAt: new Date("2026-09-01T03:00:00Z") }, // Aug 31, 10 PM Central: still 2025-26
      { id: "early-sep", isPublished: true, audience: "CLUB", startsAt: new Date("2026-09-01T06:00:00Z") }, // Sept 1, 1 AM Central: 2026-27
      { id: "next-aug", isPublished: true, audience: "CLUB", startsAt: new Date("2027-09-01T04:00:00Z") }, // Aug 31, 11 PM Central: still 2026-27
    );
    for (const eventId of ["late-aug", "early-sep", "next-aug"]) db.regs.push({ eventId, organizationId: "pf", status: "CONFIRMED" });
    const { selected, previous: before } = await getCommunityData("2026-27");
    expect(selected.eventRegistrations).toHaveLength(2);
    expect(before.eventRegistrations).toHaveLength(1);
  });

  it("carries districts and kinds, and nothing about a person", async () => {
    const { selected } = await getCommunityData("2026-27");
    expect(selected.clubs[0]).toEqual({ id: "pf", kind: "PATHFINDER", district: "North", joinedOn: null });
    expect(Object.keys(selected.roster[0]!).sort()).toEqual(["attendeeType", "count", "organizationId"]);
  });
});

describe("the Community health page", () => {
  const render = async (search: Record<string, string> = {}) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const html = renderToStaticMarkup(createElement("div", null, await CommunityHealthPage({ searchParams: Promise.resolve(search) })));
    vi.useRealTimers();
    return html;
  };
  beforeEach(() => {
    Object.assign(db, { orgs: [], roster: [], reports: [], events: [], regs: [], fail: false });
    db.orgs.push({ id: "pf", type: "CLUB", clubKind: "PATHFINDER", district: "North", name: "Aspen Pathfinders", guestEventId: null });
    db.roster.push({ organizationId: "pf", clubYear: "2026-27", attendeeType: "YOUTH", status: "ACTIVE" }, { organizationId: "pf", clubYear: "2025-26", attendeeType: "YOUTH", status: "ACTIVE" });
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", globalRole: "SYSTEM_ADMIN" } });
  });

  it("sends a signed-out visitor to sign in and anyone but a system administrator to no access, reading nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    await expect(CommunityHealthPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/login");
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u2", globalRole: null } });
    await expect(CommunityHealthPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/no-access?from=system");
  });

  it("shows counts for a system administrator, with the definitions, and names no club", async () => {
    const html = await render();
    expect(html).toContain("Community health");
    expect(html).toContain("Clubs registered");
    expect(html).toContain("A club counts as registered for a club year when it has at least one active member");
    expect(html).toContain("Read Nov 12, 2026, 9:00 AM CST");
    expect(html).toContain("North");
    expect(html).not.toContain("Aspen Pathfinders");
    expect(html).toContain("Same as 2025-26 (1).");
    expect(html).toContain("2026–27");
  });

  it("shows the youth and adults-and-staff split of roster members", async () => {
    db.roster.push({ organizationId: "pf", clubYear: "2026-27", attendeeType: "ADULT", status: "ACTIVE" }, { organizationId: "pf", clubYear: "2026-27", attendeeType: "STAFF", status: "ACTIVE" });
    const html = await render();
    expect(html).toContain("Youth");
    expect(html).toContain("Adults and staff");
  });

  it("takes the current club year from the Central date, not the UTC date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-01T03:00:00Z")); // still Aug 31 in Central
    const html = renderToStaticMarkup(createElement("div", null, await CommunityHealthPage({ searchParams: Promise.resolve({}) })));
    vi.useRealTimers();
    expect(html).toContain("Club year 2025–26");
  });

  it("shows another club year when asked, and the current one for a value that is not a club year", async () => {
    expect(await render({ year: "2025-26" })).toContain("Club year 2025–26");
    expect(await render({ year: "nonsense" })).toContain("Club year 2026–27");
  });

  it("sorts a table from its headers", async () => {
    db.orgs.push({ id: "adv", type: "CLUB", clubKind: "ADVENTURER", district: "South", name: "Birch Adventurers", guestEventId: null });
    db.roster.push({ organizationId: "adv", clubYear: "2026-27", attendeeType: "YOUTH", status: "ACTIVE" });
    const html = await render({ districtSort: "c0", districtDir: "desc" });
    expect(html).toContain("Sorted by group, Z to A");
    expect(html.lastIndexOf("South")).toBeLessThan(html.lastIndexOf("North"));
  });

  it("says unavailable, never zero, when the read fails", async () => {
    db.fail = true;
    const html = await render();
    expect(html).toContain("Community health is unavailable");
    expect(html).not.toContain("At a glance");
  });
});
