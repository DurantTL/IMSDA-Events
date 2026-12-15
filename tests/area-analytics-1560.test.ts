import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Area Coordinator numbers (#1560, ADR 0022): outstanding follow-ups and how quickly they are answered, only for the
 * coordinator's own ministries. Against an in-memory database; synthetic data only.
 */

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ settings: [] as Row[], reports: [] as Row[], reviews: [] as Row[], orgs: [] as Row[], candidates: [] as Row[], features: [] as Row[], calls: 0, fail: false }));
const mocks = vi.hoisted(() => ({ viewer: vi.fn(), kinds: vi.fn() }));

type OrgWhere = { type?: string; isActive?: boolean; guestEventId?: null; clubKind?: { in: string[] }; clubOptionalFeatures?: unknown };
const orgMatches = (org: Row | undefined, where: OrgWhere | undefined) => Boolean(org) && (
  !where || (
    (!where.type || org!.type === where.type)
    && (where.isActive === undefined || org!.isActive === where.isActive)
    && (where.guestEventId === undefined || (org!.guestEventId ?? null) === null)
    && (!where.clubKind || where.clubKind.in.includes(org!.clubKind as string))
    && (!where.clubOptionalFeatures || db.features.some((feature) => feature.organizationId === org!.id))
  )
);
const orgOf = (id: unknown) => db.orgs.find((org) => org.id === id);
const reviewsOf = (reportId: unknown) => db.reviews.filter((review) => review.reportId === reportId);

const client = {
  monthlyRecordAreaReviewSetting: {
    findUnique: async ({ where }: { where: { clubYear: string } }) => { db.calls += 1; return db.settings.find((row) => row.clubYear === where.clubYear) ?? null; },
    findFirst: async () => null,
  },
  organization: {
    findMany: async ({ where }: { where: OrgWhere }) => {
      db.calls += 1;
      if (db.fail) throw new Error("database is down");
      return db.orgs.filter((org) => orgMatches(org, where)).map((org) => ({ id: org.id, name: org.name, createdAt: new Date("2020-01-01T00:00:00Z"), newClubApplicationCreated: null }));
    },
  },
  masterGuideCandidate: {
    findMany: async ({ where }: { where: { status?: string; organization: OrgWhere; clubApprovedAt?: unknown; areaApprovedAt?: { gte: Date } } }) => {
      db.calls += 1;
      return db.candidates
        .filter((row) => orgMatches(orgOf(row.organizationId), where.organization))
        .filter((row) => !where.status || row.status === where.status)
        .filter((row) => !where.areaApprovedAt || (row.areaApprovedAt instanceof Date && row.areaApprovedAt >= where.areaApprovedAt.gte));
    },
  },
  clubMonthlyReport: {
    findMany: async ({ where }: { where: { clubYear?: string | { in: string[] }; status?: string; organizationId?: { in: string[] }; organization?: OrgWhere; itemReviews?: { some: { reviewedAt: { gte: Date } } } } }) => {
      db.calls += 1;
      return db.reports
        .filter((row) => !where.clubYear || (typeof where.clubYear === "string" ? row.clubYear === where.clubYear : where.clubYear.in.includes(row.clubYear as string)))
        .filter((row) => !where.status || row.status === where.status)
        .filter((row) => !where.organizationId || where.organizationId.in.includes(row.organizationId as string))
        .filter((row) => !where.organization || orgMatches(orgOf(row.organizationId), where.organization))
        .filter((row) => !where.itemReviews || reviewsOf(row.id).some((review) => (review.reviewedAt as Date) >= where.itemReviews!.some.reviewedAt.gte))
        .map((row) => ({
          ...row,
          organization: { id: orgOf(row.organizationId)!.id, name: orgOf(row.organizationId)!.name },
          // The to-review list reads current decisions only; the answer-time read needs every decision.
          itemReviews: where.status ? reviewsOf(row.id).filter((review) => review.supersededAt === null).map((review) => ({ itemKey: review.itemKey })) : reviewsOf(row.id).map((review) => ({ reviewedAt: review.reviewedAt })),
        }));
    },
  },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, redirect: vi.fn(), usePathname: () => "/account/area-clubs/analytics", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ currentAreaCoordinatorViewer: mocks.viewer, areaCoordinatorClubKinds: mocks.kinds }));

import AreaAnalyticsPage from "@/app/(public)/account/(portal)/area-clubs/analytics/page";
import {
  answerTimes,
  answerTimesByMonth,
  buildClubRows,
  conferenceMonth,
  daysBetween,
  daysText,
  followUpTotals,
  lastMonths,
  median,
  monthLabel,
} from "@/modules/area-analytics/domain";
import { getAreaAnalytics } from "@/modules/area-analytics/repository";
import { pointItems } from "@/modules/club-reports/domain";

const now = new Date("2026-11-12T15:00:00.000Z");
const allKeys = pointItems.map((item) => item.key as string);
const report = (id: string, organizationId: string, reportMonth: string, firstSubmittedAt: string, clubYear = "2026-27") =>
  db.reports.push({ id, organizationId, clubYear, reportMonth, status: "SUBMITTED", firstSubmittedAt: new Date(firstSubmittedAt), submittedAt: new Date(firstSubmittedAt) });
const decide = (reportId: string, keys: readonly string[], reviewedAt: string) =>
  keys.forEach((itemKey) => db.reviews.push({ reportId, itemKey, reviewedAt: new Date(reviewedAt), supersededAt: null }));

beforeEach(() => {
  Object.assign(db, { settings: [{ clubYear: "2026-27", enabled: true }], reports: [], reviews: [], orgs: [], candidates: [], features: [], calls: 0, fail: false });
  db.orgs.push(
    { id: "pf-1", type: "CLUB", name: "Aspen Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: null },
    { id: "pf-2", type: "CLUB", name: "Cedar Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: null },
    { id: "adv-1", type: "CLUB", name: "Birch Adventurers", clubKind: "ADVENTURER", isActive: true, guestEventId: null },
    { id: "visiting", type: "CLUB", name: "Visiting Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: "event-1" },
    { id: "closed", type: "CLUB", name: "Closed Pathfinders", clubKind: "PATHFINDER", isActive: false, guestEventId: null },
  );
  for (const id of ["pf-1", "adv-1"]) db.features.push({ organizationId: id });
  // pf-1: September answered in 10 days (October), October submitted and half reviewed (answered in 2 days, in November).
  report("r-pf1-sep", "pf-1", "2026-09", "2026-10-01T15:00:00Z");
  report("r-pf1-oct", "pf-1", "2026-10", "2026-11-02T12:00:00Z");
  decide("r-pf1-sep", allKeys, "2026-10-11T15:00:00Z");
  decide("r-pf1-oct", allKeys.slice(0, 2), "2026-11-04T12:00:00Z");
  // Another ministry's club with a slow answer, and a visiting and a closed club: none of them may appear for a Pathfinder coordinator.
  report("r-adv-sep", "adv-1", "2026-09", "2026-09-05T15:00:00Z");
  decide("r-adv-sep", allKeys, "2026-10-05T15:00:00Z");
  report("r-visiting-oct", "visiting", "2026-10", "2026-11-01T12:00:00Z");
  report("r-closed-oct", "closed", "2026-10", "2026-11-01T12:00:00Z");
  db.candidates.push(
    { id: "c1", organizationId: "pf-1", status: "CLUB_APPROVED", clubApprovedAt: new Date("2026-11-01T12:00:00Z"), areaApprovedAt: null },
    { id: "c2", organizationId: "pf-1", status: "AREA_APPROVED", clubApprovedAt: new Date("2026-10-20T12:00:00Z"), areaApprovedAt: new Date("2026-10-23T12:00:00Z") },
    { id: "c3", organizationId: "adv-1", status: "CLUB_APPROVED", clubApprovedAt: new Date("2026-11-01T12:00:00Z"), areaApprovedAt: null },
    { id: "c4", organizationId: "adv-1", status: "AREA_APPROVED", clubApprovedAt: new Date("2026-09-20T12:00:00Z"), areaApprovedAt: new Date("2026-10-25T12:00:00Z") },
  );
  mocks.viewer.mockResolvedValue({ kind: "ATTENDEE", accountId: "acct-1" });
  mocks.kinds.mockResolvedValue(["PATHFINDER"]);
});

describe("answer times", () => {
  it("works out days to a tenth, never below zero", () => {
    expect(daysBetween(new Date("2026-11-01T00:00:00Z"), new Date("2026-11-04T12:00:00Z"))).toBe(3.5);
    expect(daysBetween(new Date("2026-11-04T00:00:00Z"), new Date("2026-11-01T00:00:00Z"))).toBe(0);
  });
  it("takes the middle of an odd and an even list, and nothing from an empty one", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(2.5);
    expect(median([])).toBeNull();
    expect(answerTimes([])).toEqual({ count: 0, medianDays: null, slowestDays: null });
  });
  it("groups by the Central month it was answered in, with a row for every month asked for", () => {
    const rows = answerTimesByMonth([
      { startedAt: new Date("2026-10-30T12:00:00Z"), answeredAt: new Date("2026-11-01T04:00:00Z") }, // still October 31 in Central time
      { startedAt: new Date("2026-11-01T12:00:00Z"), answeredAt: new Date("2026-11-03T12:00:00Z") },
    ], ["2026-10", "2026-11", "2026-12"]);
    expect(rows.map((row) => [row.month, row.count])).toEqual([["2026-10", 1], ["2026-11", 1], ["2026-12", 0]]);
    expect(rows[1]).toMatchObject({ medianDays: 2, slowestDays: 2 });
    expect(rows[2]).toMatchObject({ medianDays: null, slowestDays: null });
    expect(conferenceMonth(new Date("2026-11-01T04:00:00Z"))).toBe("2026-10");
  });
  it("lists the last twelve months across a year end, and labels a month in words", () => {
    const months = lastMonths(new Date("2026-02-15T18:00:00Z"));
    expect(months[0]).toBe("2025-03");
    expect(months[11]).toBe("2026-02");
    expect(months).toHaveLength(12);
    expect(monthLabel("2026-11")).toBe("Nov 2026");
    expect(daysText(null)).toBe("No data");
    expect(daysText(1)).toBe("1 day");
    expect(daysText(3.5)).toBe("3.5 days");
  });
  it("keeps only clubs with something outstanding, by name order, and drops ids that are not in scope", () => {
    const rows = buildClubRows([{ id: "b", name: "Birch" }, { id: "a", name: "Aspen" }, { id: "c", name: "Cedar" }], {
      recordsToReview: new Map([["b", 2], ["z", 9]]),
      recordsOverdue: new Map([["a", 1]]),
    });
    expect(rows.map((row) => row.clubName)).toEqual(["Aspen", "Birch"]);
    expect(followUpTotals(rows)).toMatchObject({ recordsToReview: 2, recordsOverdue: 1, masterGuideWaiting: 0, all: 3, clubsWithAny: 2 });
  });
});

describe("getAreaAnalytics scopes everything to the coordinator's ministries", () => {
  it("counts only the Pathfinder clubs for a Pathfinder coordinator", async () => {
    const data = await getAreaAnalytics(["PATHFINDER"], now);
    expect(data.clubsInArea).toBe(2);
    expect(data.reviewSwitchOn).toBe(true);
    // Aspen: October record has 10 items waiting, one Master Guide approval waits. Cedar: September and October are overdue.
    expect(data.clubs.map((club) => ({ name: club.clubName, review: club.recordsToReview, guide: club.masterGuideWaiting, overdue: club.recordsOverdue }))).toEqual([
      { name: "Aspen Pathfinders", review: 1, guide: 1, overdue: 0 },
      { name: "Cedar Pathfinders", review: 0, guide: 0, overdue: 2 },
    ]);
    expect(data.totals).toMatchObject({ recordsToReview: 1, masterGuideWaiting: 1, recordsOverdue: 2, all: 4, clubsWithAny: 2 });
    const text = JSON.stringify(data);
    for (const hidden of ["Birch Adventurers", "Visiting Pathfinders", "Closed Pathfinders"]) expect(text).not.toContain(hidden);
  });

  it("takes the club year from the Central date, not the UTC date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      expect((await getAreaAnalytics(["PATHFINDER"], new Date("2026-09-01T03:00:00Z"))).clubYear).toBe("2025-26"); // still Aug 31 in Central
      expect((await getAreaAnalytics(["PATHFINDER"], new Date("2026-09-01T06:00:00Z"))).clubYear).toBe("2026-27");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never lets another ministry's answers into the times", async () => {
    const data = await getAreaAnalytics(["PATHFINDER"], now);
    // Aspen's two answers: 10 days (answered in October) and 2 days (answered in November). The Adventurer club's 30 days is absent.
    expect(data.recordReview.overall).toEqual({ count: 2, medianDays: 6, slowestDays: 10 });
    expect(data.recordReview.byMonth.find((row) => row.month === "2026-10")).toMatchObject({ count: 1, medianDays: 10 });
    expect(data.recordReview.byMonth.find((row) => row.month === "2026-11")).toMatchObject({ count: 1, medianDays: 2 });
    expect(data.masterGuide.overall).toEqual({ count: 1, medianDays: 3, slowestDays: 3 });
    expect(data.months).toHaveLength(12);
  });

  it("shows the Adventurer club only to an Adventurer coordinator", async () => {
    const data = await getAreaAnalytics(["ADVENTURER"], now);
    expect(data.clubs.map((club) => club.clubName)).toEqual(["Birch Adventurers"]);
    expect(data.masterGuide.overall).toMatchObject({ count: 1, medianDays: 35 });
    expect(data.recordReview.overall).toMatchObject({ count: 1, medianDays: 30 });
  });

  it("answers empty and reads nothing without a ministry", async () => {
    const data = await getAreaAnalytics([], now);
    expect(data).toMatchObject({ clubsInArea: 0, clubs: [], totals: { all: 0 }, reviewSwitchOn: false });
    expect(db.calls).toBe(0);
  });

  it("counts no record as waiting while item review is off", async () => {
    db.settings[0]!.enabled = false;
    const data = await getAreaAnalytics(["PATHFINDER"], now);
    expect(data.reviewSwitchOn).toBe(false);
    expect(data.totals.recordsToReview).toBe(0);
  });

  it("does not count a club's draft as submitted", async () => {
    db.reports.find((row) => row.id === "r-pf1-oct")!.status = "DRAFT";
    const data = await getAreaAnalytics(["PATHFINDER"], now);
    expect(data.clubs.find((club) => club.clubName === "Aspen Pathfinders")?.recordsOverdue).toBe(1);
  });
});

describe("the area numbers page", () => {
  const render = async (search: Record<string, string> = {}) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(await AreaAnalyticsPage({ searchParams: Promise.resolve(search) }));
    vi.useRealTimers();
    return html;
  };

  it("answers not found to anyone who is not a coordinator, and reads nothing", async () => {
    mocks.viewer.mockResolvedValue(null);
    await expect(AreaAnalyticsPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NOT_FOUND");
    expect(db.calls).toBe(0);
  });

  it("asks for the viewer's own ministries and shows only their clubs, as names and counts", async () => {
    const html = await render();
    expect(mocks.kinds).toHaveBeenCalledWith({ kind: "ATTENDEE", accountId: "acct-1" });
    expect(html).toContain("Area numbers");
    expect(html).toContain("Aspen Pathfinders");
    expect(html).toContain("Cedar Pathfinders");
    for (const hidden of ["Birch Adventurers", "Visiting Pathfinders", "Closed Pathfinders"]) expect(html).not.toContain(hidden);
    expect(html).toContain("Monthly Records to review");
    expect(html).toContain("Middle time (median)");
    expect(html).toContain("6 days");
  });

  it("sorts the club table from its headers and keeps the sort in the header links", async () => {
    const html = await render({ clubsSort: "c0", clubsDir: "desc" });
    expect(html.indexOf("Cedar Pathfinders")).toBeLessThan(html.indexOf("Aspen Pathfinders"));
    expect(html).toContain("Sorted by club, Z to A");
  });

  it("ignores a sort column that is not one of the table's own", async () => {
    const html = await render({ clubsSort: "organizationId", clubsDir: "desc" });
    expect(html.indexOf("Aspen Pathfinders")).toBeLessThan(html.indexOf("Cedar Pathfinders"));
  });

  it("says unavailable, never zero, when the read fails", async () => {
    db.fail = true;
    const html = await render();
    expect(html).toContain("Area numbers is unavailable");
    expect(html).not.toContain("Follow-ups outstanding");
  });
});
