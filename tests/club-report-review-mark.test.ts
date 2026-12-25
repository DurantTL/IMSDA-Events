import { beforeEach, describe, expect, it, vi } from "vitest";

/** Marking a Monthly Record reviewed, with synthetic data. */
const mocks = vi.hoisted(() => ({ findUnique: vi.fn(), update: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/prisma", () => {
  const client = {
    clubMonthlyReport: { findUnique: mocks.findUnique, update: mocks.update },
    $transaction: async (work: (tx: unknown) => unknown): Promise<unknown> => work(client),
  };
  return { getPrisma: () => client };
});

import { setClubReportReviewed } from "@/modules/club-reports/review";

const updatedAt = new Date("2026-11-05T15:00:00Z");
const report = (reviewedAt: Date | null) => ({ id: "report-1", status: "SUBMITTED", reviewedAt, updatedAt, organization: { type: "CLUB", name: "Test Pathfinders" } });

beforeEach(() => vi.clearAllMocks());

describe("the reviewed mark", () => {
  it.each([[null, true], [new Date("2026-11-06T15:00:00Z"), false]])("leaves the record's version as it was (marked before: %s)", async (before, reviewed) => {
    mocks.findUnique.mockResolvedValue(report(before));
    await setClubReportReviewed("club-1", "2026-10", reviewed, "staff-1");
    expect(mocks.update.mock.calls[0]![0]).toMatchObject({ where: { id: "report-1", updatedAt }, data: { updatedAt } });
  });

  it("asks for a reload when the record was saved while it was being marked", async () => {
    mocks.findUnique.mockResolvedValue(report(null));
    mocks.update.mockRejectedValue(Object.assign(new Error("No record"), { code: "P2025" }));
    await expect(setClubReportReviewed("club-1", "2026-10", true, "staff-1")).rejects.toMatchObject({ code: "CLUB_REPORT_CONFLICT" });
  });

  it("marks the record when it is still the one the page loaded", async () => {
    mocks.findUnique.mockResolvedValue(report(null));
    mocks.update.mockResolvedValue({});
    await expect(setClubReportReviewed("club-1", "2026-10", true, "staff-1", new Date(), updatedAt.toISOString())).resolves.toMatchObject({ changed: true });
  });

  it("asks for a reload when the record was saved after the page loaded", async () => {
    mocks.findUnique.mockResolvedValue(report(null));
    await expect(setClubReportReviewed("club-1", "2026-10", true, "staff-1", new Date(), "2026-11-04T15:00:00.000Z"))
      .rejects.toMatchObject({ code: "CLUB_REPORT_CONFLICT", message: "This record changed. Reload to see the latest." });
    expect(mocks.update).not.toHaveBeenCalled();
  });
});
