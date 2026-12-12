import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Area Coordinator's "to review" list (#1701): only submitted records of the coordinator's own clubs, only while
 * the switch is on, only while an item still has no decision. Against an in-memory database; synthetic data only.
 */

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ settings: [] as Row[], reports: [] as Row[], reviews: [] as Row[], orgs: [] as Row[] }));
const mocks = vi.hoisted(() => ({ viewer: vi.fn(), kinds: vi.fn() }));

type OrgWhere = { type?: string; isActive?: boolean; guestEventId?: null; clubKind?: { in: string[] } };
const orgMatches = (org: Row, where: OrgWhere) => (
  (!where.type || org.type === where.type)
  && (where.isActive === undefined || org.isActive === where.isActive)
  && (where.guestEventId === undefined || (org.guestEventId ?? null) === null)
  && (!where.clubKind || where.clubKind.in.includes(org.clubKind as string))
);

const client = {
  monthlyRecordAreaReviewSetting: {
    findUnique: async ({ where }: { where: { clubYear: string } }) => db.settings.find((row) => row.clubYear === where.clubYear) ?? null,
    findFirst: async () => null,
  },
  clubMonthlyReport: {
    findMany: async ({ where }: { where: { clubYear: { in: string[] }; status: string; organization: OrgWhere } }) =>
      db.reports
        .filter((row) => where.clubYear.in.includes(row.clubYear as string) && row.status === where.status)
        .filter((row) => orgMatches(db.orgs.find((org) => org.id === row.organizationId)!, where.organization))
        .map((row) => {
          const org = db.orgs.find((candidate) => candidate.id === row.organizationId)!;
          return {
            reportMonth: row.reportMonth,
            organization: { id: org.id, name: org.name },
            itemReviews: db.reviews.filter((review) => review.reportId === row.id && review.supersededAt === null).map((review) => ({ itemKey: review.itemKey })),
          };
        }),
  },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("next/navigation", () => ({ notFound: () => { throw new Error("NOT_FOUND"); }, redirect: vi.fn() }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ currentAreaCoordinatorViewer: mocks.viewer, areaCoordinatorClubKinds: mocks.kinds }));

import { listRecordsToReview } from "@/modules/club-reports/area-review-queue";
import { itemsWaiting, reviewQueueCountText, sortReviewQueueRows } from "@/modules/club-reports/area-review-queue-domain";
import { pointItems } from "@/modules/club-reports/domain";
import AreaRecordsToReviewPage from "@/app/(public)/account/(portal)/area-clubs/reports/to-review/page";

const now = new Date("2026-11-12T15:00:00.000Z");
const report = (id: string, organizationId: string, reportMonth: string, status = "SUBMITTED", clubYear = "2026-27") => db.reports.push({ id, organizationId, clubYear, reportMonth, status });
const decide = (reportId: string, keys: readonly string[], supersededAt: Date | null = null) =>
  keys.forEach((itemKey) => db.reviews.push({ reportId, itemKey, outcome: "OK", supersededAt }));
const allKeys = pointItems.map((item) => item.key as string);

beforeEach(() => {
  Object.assign(db, { settings: [{ clubYear: "2026-27", enabled: true }], reports: [], reviews: [], orgs: [] });
  db.orgs.push(
    { id: "pf-1", type: "CLUB", name: "Aspen Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: null },
    { id: "pf-2", type: "CLUB", name: "Cedar Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: null },
    { id: "adv-1", type: "CLUB", name: "Birch Adventurers", clubKind: "ADVENTURER", isActive: true, guestEventId: null },
    { id: "visiting", type: "CLUB", name: "Visiting Pathfinders", clubKind: "PATHFINDER", isActive: true, guestEventId: "event-1" },
    { id: "closed", type: "CLUB", name: "Closed Pathfinders", clubKind: "PATHFINDER", isActive: false, guestEventId: null },
  );
  for (const id of ["pf-1", "pf-2", "adv-1", "visiting", "closed"]) report(`r-${id}`, id, "2026-10");
  mocks.viewer.mockResolvedValue({ kind: "ATTENDEE", accountId: "acct-1" });
  mocks.kinds.mockResolvedValue(["PATHFINDER"]);
});

describe("itemsWaiting", () => {
  it("counts the point items with no decision, and ignores unknown keys", () => {
    expect(itemsWaiting([])).toBe(pointItems.length);
    expect(itemsWaiting(["ratio", "ratio", "not-an-item"])).toBe(pointItems.length - 1);
    expect(itemsWaiting(allKeys)).toBe(0);
  });
  it("words the count for one and many", () => {
    expect(reviewQueueCountText(1)).toBe("1 record waiting for item review");
    expect(reviewQueueCountText(3)).toBe("3 records waiting for item review");
  });
});

describe("listRecordsToReview", () => {
  it("lists only the coordinator's own ministry clubs, without visiting or closed clubs", async () => {
    const result = await listRecordsToReview(["PATHFINDER"], now);
    expect(result.switchOn).toBe(true);
    expect(result.rows.map((row) => row.clubName).sort()).toEqual(["Aspen Pathfinders", "Cedar Pathfinders"]);
    expect((await listRecordsToReview(["ADVENTURER"], now)).rows.map((row) => row.clubName)).toEqual(["Birch Adventurers"]);
  });

  it("hides a record once every item is OK or Returned, and shows it while some wait", async () => {
    decide("r-pf-1", allKeys);
    decide("r-pf-2", allKeys.slice(0, 3));
    const { rows } = await listRecordsToReview(["PATHFINDER"], now);
    expect(rows).toEqual([{ organizationId: "pf-2", clubName: "Cedar Pathfinders", reportMonth: "2026-10", waiting: pointItems.length - 3, itemCount: pointItems.length }]);
  });

  it("counts a superseded decision as waiting again", async () => {
    decide("r-pf-1", allKeys, new Date("2026-11-10T00:00:00Z"));
    expect((await listRecordsToReview(["PATHFINDER"], now)).rows.map((row) => row.organizationId)).toContain("pf-1");
  });

  it("leaves out drafts", async () => {
    db.reports.find((row) => row.id === "r-pf-1")!.status = "DRAFT";
    expect((await listRecordsToReview(["PATHFINDER"], now)).rows.map((row) => row.organizationId)).toEqual(["pf-2"]);
  });

  it("lists nothing while the switch is off, and nothing without a ministry", async () => {
    db.settings[0]!.enabled = false;
    expect(await listRecordsToReview(["PATHFINDER"], now)).toMatchObject({ switchOn: false, rows: [] });
    db.settings[0]!.enabled = true;
    expect((await listRecordsToReview([], now)).rows).toEqual([]);
  });
});

describe("the previous club year", () => {
  const augustRecord = () => report("r-aug", "pf-1", "2026-08", "SUBMITTED", "2025-26");
  const laterNow = new Date("2026-09-03T15:00:00.000Z");

  it("shows an August record after September 1 while that year's switch is on", async () => {
    augustRecord();
    db.settings.push({ clubYear: "2025-26", enabled: true });
    const { rows } = await listRecordsToReview(["PATHFINDER"], laterNow);
    expect(rows.map((row) => `${row.organizationId}:${row.reportMonth}`)).toContain("pf-1:2026-08");
  });

  it("hides it when that year's switch is off, even though the current year's is on", async () => {
    augustRecord();
    db.settings.push({ clubYear: "2025-26", enabled: false }, { clubYear: "2026-27", enabled: true });
    const { rows } = await listRecordsToReview(["PATHFINDER"], laterNow);
    expect(rows.map((row) => row.reportMonth)).not.toContain("2026-08");
  });

  it("still lists the previous year's records when only that year's switch is on", async () => {
    augustRecord();
    db.settings.splice(0, db.settings.length, { clubYear: "2025-26", enabled: true }, { clubYear: "2026-27", enabled: false });
    const result = await listRecordsToReview(["PATHFINDER"], laterNow);
    expect(result.switchOn).toBe(true);
    expect(result.rows.map((row) => row.reportMonth)).toEqual(["2026-08"]);
  });
});

describe("sortReviewQueueRows", () => {
  const row = (organizationId: string, clubName: string, reportMonth: string, waiting: number) => ({ organizationId, clubName, reportMonth, waiting, itemCount: 10 });
  it("returns equal waiting counts in a fixed order whatever the input order", () => {
    const rows = [row("c", "Cedar", "2026-10", 4), row("a", "Aspen", "2026-10", 4), row("b", "Aspen", "2026-09", 4), row("d", "Birch", "2026-10", 2)];
    for (const input of [rows, [...rows].reverse(), [rows[2]!, rows[0]!, rows[3]!, rows[1]!]]) {
      const ids = sortReviewQueueRows(input, "waiting", "desc").map((r) => r.organizationId);
      expect(ids).toEqual(["b", "a", "c", "d"]);
    }
  });
});

describe("the to-review page", () => {
  it("answers not found to anyone who is not a coordinator", async () => {
    mocks.viewer.mockResolvedValue(null);
    await expect(AreaRecordsToReviewPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NOT_FOUND");
  });

  it("renders for a coordinator, read only, with one row per waiting record", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(await AreaRecordsToReviewPage({ searchParams: Promise.resolve({}) }));
    vi.useRealTimers();
    expect(html).toContain("2 records waiting for item review");
    expect(html).toContain("/account/area/pf-1/reports/2026-10");
    expect(html).not.toContain("Birch Adventurers");
    expect(html).not.toContain("<form");
  });

  it("words the page and links as read only for staff acting as a coordinator", async () => {
    mocks.viewer.mockResolvedValue({ kind: "ACTING", actAsId: "act-1" });
    mocks.kinds.mockResolvedValue(["PATHFINDER"]);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(await AreaRecordsToReviewPage({ searchParams: Promise.resolve({}) }));
    vi.useRealTimers();
    expect(html).toContain("Open a record to read its item decisions.");
    expect(html).toContain("View record");
    expect(html).not.toContain("Review record");
    expect(html).not.toContain("mark each item");
  });

  it("says why it is empty when the switch is off", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    db.settings[0]!.enabled = false;
    const { renderToStaticMarkup } = await import("react-dom/server");
    const html = renderToStaticMarkup(await AreaRecordsToReviewPage({ searchParams: Promise.resolve({}) }));
    vi.useRealTimers();
    expect(html).toContain("Item review is off");
  });
});
