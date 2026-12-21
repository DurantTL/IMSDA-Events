import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Area membership, honors and event numbers (#2268): scoped to the viewer's ministries, counts only, and a failed read
 * says unavailable instead of zero. Against an in-memory database; synthetic data only.
 */

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ orgs: [] as Row[], roster: [] as Row[], honors: [] as Row[], events: [] as Row[], failHonors: false, failOrgs: false, queriedOrgIds: [] as string[][] }));

type OrgWhere = { type?: string; isActive?: boolean; guestEventId?: null; clubKind?: { in: string[] } };
const orgMatches = (org: Row | undefined, where: OrgWhere) => Boolean(org)
  && (!where.type || org!.type === where.type)
  && (where.isActive === undefined || org!.isActive === where.isActive)
  && (where.guestEventId === undefined || (org!.guestEventId ?? null) === null)
  && (!where.clubKind || where.clubKind.in.includes(org!.clubKind as string));
const inIds = (where: { organizationId?: { in: string[] } }) => { if (where.organizationId) db.queriedOrgIds.push(where.organizationId.in); return (row: Row) => !where.organizationId || where.organizationId.in.includes(row.organizationId as string); };

const client = {
  organization: {
    findMany: async ({ where }: { where: OrgWhere }) => {
      if (db.failOrgs) throw new Error("database is down");
      return db.orgs.filter((org) => orgMatches(org, where)).map((org) => ({ id: org.id, name: org.name }));
    },
  },
  clubRosterMember: {
    findMany: async ({ where }: { where: { organizationId: { in: string[] }; clubYear: { in: string[] } } }) =>
      db.roster.filter(inIds(where)).filter((row) => where.clubYear.in.includes(row.clubYear as string)),
  },
  memberHonorEntry: {
    findMany: async ({ where }: { where: { organizationId?: { in: string[] }; personId?: { in: string[] }; completionDate?: { gte: string } } }) => {
      if (db.failHonors) throw new Error("database is down");
      return db.honors
        .filter(inIds(where))
        .filter((row) => !where.personId || where.personId.in.includes(row.personId as string))
        .filter((row) => !where.completionDate || (row.completionDate as string) >= where.completionDate.gte)
        .sort((a, b) => (b.seq as number) - (a.seq as number));
    },
  },
  clubEventRegistration: {
    findMany: async ({ where }: { where: { organizationId: { in: string[] } } }) => db.events.filter(inIds(where)).map((row) => ({ ...row, organizationId: row.organizationId })),
  },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({
  openBirthDateOrLocked: (sealed: string) => (sealed === "locked" ? { locked: true } : { locked: false, birthDate: sealed }),
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/account/area-clubs/analytics", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));

import { AreaMembershipBody } from "@/components/area-membership";
import { buildEventTotals, buildHonors, buildMembership, currentCompletedHonors, membershipClubYears } from "@/modules/area-membership/domain";
import { getAreaMembership } from "@/modules/area-membership/repository";

const render = (data: Awaited<ReturnType<typeof getAreaMembership>>, path: string) =>
  renderToStaticMarkup(createElement(AreaMembershipBody, { data, path, scope: "area", search: {} }));

const now = new Date("2026-11-12T15:00:00.000Z");
let rosterRow = 0;
const member = (organizationId: string, clubYear: string, sealedBirthDate: string | null, personId: string | null = `person-${rosterRow + 1}`) => db.roster.push({ id: `row-${++rosterRow}`, personId, organizationId, clubYear, sealedBirthDate });
const event = (organizationId: string, eventId: string, name: string, startsAt: string, checkedIn: number, registered: number, state: Row = {}) =>
  db.events.push({
    eventId, organizationId, event: { name, startsAt: new Date(startsAt), isPublished: true, archivedAt: null, lifecycleState: "PUBLISHED", ...state },
    registration: { attendees: Array.from({ length: registered }, (_, index) => ({ checkIns: index < checkedIn ? [{ id: `c${index}` }] : [] })) },
  });

beforeEach(() => {
  rosterRow = 0;
  Object.assign(db, { orgs: [], roster: [], honors: [], events: [], failHonors: false, failOrgs: false, queriedOrgIds: [] });
  db.orgs.push(
    { id: "pf-1", type: "CLUB", name: "Aspen Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: null },
    { id: "adv-1", type: "CLUB", name: "Birch Adventurers", clubKind: "ADVENTURER", isActive: true, guestEventId: null },
    { id: "visiting", type: "CLUB", name: "Visiting Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: "event-1" },
  );
  member("pf-1", "2026-27", "2014-03-01"); // 12 on Sept 1, 2026
  member("pf-1", "2026-27", "2008-05-01"); // 18
  member("pf-1", "2025-26", "2014-03-01");
  member("adv-1", "2026-27", "2020-01-01");
  member("visiting", "2026-27", "2012-01-01");
  db.honors.push(
    { seq: 1, personId: "p1", honorId: "h1", status: "COMPLETED", completionDate: "2026-10-05", organizationId: "pf-1" },
    { seq: 2, personId: "p2", honorId: "h1", status: "COMPLETED", completionDate: "2026-10-06", organizationId: "pf-1" },
    { seq: 3, personId: "p2", honorId: "h1", status: "IN_PROGRESS", completionDate: "", organizationId: "pf-1" }, // reopened
    { seq: 4, personId: "p3", honorId: "h2", status: "COMPLETED", completionDate: "2026-09-02", organizationId: "adv-1" },
  );
  event("pf-1", "e1", "Fall Camporee", "2026-10-10T15:00:00Z", 2, 3);
  event("adv-1", "e1", "Fall Camporee", "2026-10-10T15:00:00Z", 1, 4);
});

describe("scope", () => {
  it("reads only the clubs of the coordinator's ministries", async () => {
    const data = await getAreaMembership(["PATHFINDER"], now);
    expect(data.clubsInArea).toBe(1);
    expect(db.queriedOrgIds.every((ids) => ids.length === 1 && ids[0] === "pf-1")).toBe(true);
    const text = JSON.stringify(data);
    for (const hidden of ["Birch Adventurers", "Visiting Pathfinders"]) expect(text).not.toContain(hidden);
    if (data.membership.status !== "ready" || data.honors.status !== "ready" || data.events.status !== "ready") throw new Error("expected ready");
    expect(data.membership.data.years.find((year) => year.clubYear === "2026-27")?.total).toBe(2);
    expect(data.honors.data.total).toBe(1); // p2's honor was reopened; the other ministry's honor is not counted
    expect(data.events.data).toEqual([{ id: "e1", name: "Fall Camporee", startsOn: "2026-10-10", clubs: 1, registered: 3, checkedIn: 2 }]);
  });

  it("shows every active conference club to staff, and none of a visiting club", async () => {
    const data = await getAreaMembership(["PATHFINDER", "ADVENTURER"], now);
    expect(data.clubsInArea).toBe(2);
    if (data.events.status !== "ready" || data.honors.status !== "ready") throw new Error("expected ready");
    expect(data.events.data[0]).toMatchObject({ clubs: 2, registered: 7, checkedIn: 3 });
    expect(data.honors.data.total).toBe(2);
  });

  it("reads nothing at all for a grant with no ministries", async () => {
    const data = await getAreaMembership([], now);
    expect(data.clubsInArea).toBe(0);
    expect(db.queriedOrgIds).toEqual([]);
  });
});

describe("events", () => {
  it("does not count a test or draft event", async () => {
    event("pf-1", "e-test", "Test Camporee", "2026-10-11T15:00:00Z", 1, 5, { lifecycleState: "TEST", isPublished: false });
    event("pf-1", "e-draft", "Draft Camporee", "2026-10-12T15:00:00Z", 0, 2, { lifecycleState: "DRAFT", isPublished: false });
    const data = await getAreaMembership(["PATHFINDER"], now);
    if (data.events.status !== "ready") throw new Error("expected ready");
    expect(data.events.data.map((entry) => entry.name)).toEqual(["Fall Camporee"]);
  });

  it("asks only for published club events that are not billing containers", async () => {
    const seen: unknown[] = [];
    const original = client.clubEventRegistration.findMany;
    client.clubEventRegistration.findMany = async (args: { where: { organizationId: { in: string[] }; event?: unknown } }) => { seen.push(args.where.event); return original(args); };
    try { await getAreaMembership(["PATHFINDER"], now); } finally { client.clubEventRegistration.findMany = original; }
    expect(seen[0]).toMatchObject({ audience: "CLUB", isBillingContainer: false });
  });
});

describe("failed reads", () => {
  it("says unavailable for a section that fails and keeps the others", async () => {
    db.failHonors = true;
    const data = await getAreaMembership(["PATHFINDER"], now);
    expect(data.honors).toEqual({ status: "unavailable" });
    expect(data.membership.status).toBe("ready");
    const html = render(data, "/account/area-clubs/analytics");
    expect(html).toContain("Honors earned is unavailable");
    expect(html).toContain("Active members, by club year");
  });

  it("throws when the club list itself cannot be read, so the page can say unavailable", async () => {
    db.failOrgs = true;
    await expect(getAreaMembership(["PATHFINDER"], now)).rejects.toThrow();
  });

  it("hides age groups, not totals, while birth dates are locked", async () => {
    member("pf-1", "2026-27", "locked");
    const data = await getAreaMembership(["PATHFINDER"], now);
    if (data.membership.status !== "ready") throw new Error("expected ready");
    expect(data.membership.data.ageLocked).toBe(true);
    expect(data.membership.data.years[0]).toMatchObject({ total: 3, ageGroups: null });
    const html = render(data, "/x");
    expect(html).toContain("Age groups is unavailable");
  });
});

describe("the numbers", () => {
  it("counts a person on two clubs once in the totals and age groups, and once in each club row", async () => {
    member("pf-1", "2026-27", "2012-01-01", "shared-person");
    member("adv-1", "2026-27", "2012-01-01", "shared-person");
    const data = await getAreaMembership(["PATHFINDER", "ADVENTURER"], now);
    if (data.membership.status !== "ready") throw new Error("expected ready");
    const { years, clubs } = data.membership.data;
    expect(years[0]!.total).toBe(4); // pf-1 had two, adv-1 one, plus the shared person on both: 4 people
    expect(years[0]!.ageGroups!.reduce((sum, row) => sum + row.value, 0)).toBe(4);
    expect(clubs.map((club) => club.total)).toEqual([3, 2]); // Aspen (two own plus the shared person), then Birch (one plus the shared person)
  });

  it("places members in age groups on September 1 of each club year", () => {
    const membership = buildMembership([{ id: "a", name: "Aspen" }], [
      { clubId: "a", clubYear: "2026-27", birthDate: "2014-08-31", personKey: "p1" }, // 12
      { clubId: "a", clubYear: "2026-27", birthDate: "2014-09-02", personKey: "p2" }, // 11 on Sept 1
      { clubId: "a", clubYear: "2026-27", birthDate: null, personKey: "p3" },
      { clubId: "z", clubYear: "2026-27", birthDate: "2014-01-01", personKey: "p4" }, // not in scope
    ], ["2026-27", "2025-26"], false);
    expect(membership.years[0]!.total).toBe(3);
    expect(membership.clubs[0]!.ageGroups).toMatchObject({ "10_12": 2, NOT_SET: 1, UNDER_10: 0 });
    expect(membership.clubs[0]!.years).toEqual({ "2026-27": 3, "2025-26": 0 });
    expect(membershipClubYears("2026-27", 3)).toEqual(["2026-27", "2025-26", "2024-25"]);
  });

  it("counts an honor once per person while its latest entry is completed, for in-scope clubs", () => {
    const entries = [
      { personId: "p", honorId: "h", status: "IN_PROGRESS", completionDate: "", clubId: "a" },
      { personId: "p", honorId: "h", status: "COMPLETED", completionDate: "2026-10-01", clubId: "a" },
      { personId: "q", honorId: "h", status: "COMPLETED", completionDate: "2026-10-02", clubId: "a" },
      { personId: "q", honorId: "h", status: "COMPLETED", completionDate: "2026-09-02", clubId: "a" },
      { personId: "r", honorId: "h", status: "COMPLETED", completionDate: "2026-10-03", clubId: "other" },
    ];
    const completed = currentCompletedHonors(entries, new Set(["a"]));
    expect(completed).toEqual([{ clubId: "a", date: "2026-10-02" }]);
    const honors = buildHonors([{ id: "a", name: "Aspen" }], completed, { from: "2026-09-01", to: "2026-11-12" });
    expect(honors).toMatchObject({ total: 1, clubs: [{ id: "a", name: "Aspen", count: 1 }] });
  });

  it("totals an event once per club and lists the newest first", () => {
    const totals = buildEventTotals([
      { eventId: "e1", eventName: "Old", startsOn: "2026-01-01", clubId: "a", registered: 2, checkedIn: 1 },
      { eventId: "e2", eventName: "New", startsOn: "2026-05-01", clubId: "a", registered: 3, checkedIn: 3 },
      { eventId: "e2", eventName: "New", startsOn: "2026-05-01", clubId: "a", registered: 1, checkedIn: 0 }, // a second team
    ]);
    expect(totals.map((entry) => entry.id)).toEqual(["e2", "e1"]);
    expect(totals[0]).toMatchObject({ clubs: 1, registered: 4, checkedIn: 3 });
  });
});

describe("charts", () => {
  it("gives each chart a title, a text summary and a table alternative, with names and counts only", async () => {
    const data = await getAreaMembership(["PATHFINDER"], now);
    const html = render(data, "/account/area-clubs/analytics");
    for (const title of ["Active members, by club year", "Members by age group, 2026-27", "Honors earned, by month", "People registered, by event"]) expect(html).toContain(title);
    expect(html.match(/<figure/g)?.length).toBe(4);
    expect(html.match(/Show as a table/g)?.length).toBe(4);
    expect(html).toContain("Aspen Pathfinders");
    expect(html).not.toContain("Birch Adventurers");
    expect(html).not.toMatch(/2014-03-01|2008-05-01/);
  });
});
