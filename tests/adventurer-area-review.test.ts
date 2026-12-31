import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  setting: { enabled: true, startMonth: "2026-11", dueDay: null as number | null, areaReview: true },
  ministries: ["ADVENTURER"],
  report: null as null | { id: string; status: string; updatedAt: Date; reviewOutcome: string | null; reviewNote: string | null; reviewedAt: Date | null },
  update: vi.fn(),
  updateMany: vi.fn(),
  audit: vi.fn(),
  queued: vi.fn(),
}));

const client = {
  areaCoordinatorGrant: { findUnique: async () => ({ revokedAt: null, expiresAt: null, ministries: db.ministries }) },
  organization: { findUnique: async () => ({ type: "CLUB", clubKind: "ADVENTURER" }) },
  adventurerMonthlyReportSetting: { findUnique: async () => db.setting },
  adventurerMonthlyReport: {
    findFirst: async () => (db.report ? { id: db.report.id, organizationId: "club-1", reportMonth: "2026-11" } : null),
    findUnique: async () => db.report && { ...db.report, firstSubmittedAt: db.report.updatedAt, submittedAt: db.report.updatedAt },
    findUniqueOrThrow: async () => ({ ...db.report, answers: {}, definition: {}, firstSubmittedAt: db.report!.updatedAt, submittedAt: db.report!.updatedAt }),
    update: db.update,
    updateMany: db.updateMany,
  },
  clubMonthlyReport: { findUnique: async () => null },
  clubDirectorGrant: { findMany: async () => [{ role: "DIRECTOR", effectiveFrom: new Date("2026-01-01T00:00:00Z"), effectiveTo: null, revokedAt: null, attendeeAccount: { displayName: "Sam Sample", email: "Director@example.test" } }] },
  platformSettings: { findUnique: async () => null },
  messageOutbox: { create: db.queued },
  $queryRaw: async () => [],
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: db.audit }));
vi.mock("@/modules/communications/account-email", () => ({ isAccountEmailConfigured: () => false, getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/master-guide/access", () => ({ requireAreaCoordinatorApprover: async () => ({ accountId: "account-ac" }) }));
vi.mock("@/modules/rate-limit/service", () => ({ checkMasterGuideWriteRateLimit: async () => ({ allowed: true }) }));

import { POST } from "@/app/api/attendee/area-clubs/adventurer-reports/review/route";
import { reviewAdventurerReport } from "@/modules/adventurer-reports/area-review";
import { monthCell } from "@/modules/club-reports/area-summary-domain";
import { saveAdventurerReport } from "@/modules/adventurer-reports/repository";

const version = new Date("2026-12-20T12:00:00Z");
const input = { organizationId: "club-1", month: "2026-11", version: version.toISOString(), outcome: "RETURNED", note: "Please add the total.", reviewedAt: null as string | null };
const review = (overrides: Partial<typeof input> = {}) => reviewAdventurerReport({ ...input, ...overrides }, { accountId: "account-ac" });

beforeEach(() => {
  vi.clearAllMocks();
  db.setting = { enabled: true, startMonth: "2026-11", dueDay: null, areaReview: true };
  db.ministries = ["ADVENTURER"];
  db.report = { id: "report-1", status: "SUBMITTED", updatedAt: version, reviewOutcome: null, reviewNote: null, reviewedAt: null };
  db.updateMany.mockResolvedValue({ count: 1 });
  db.queued.mockResolvedValue({ id: "message-1" });
});

describe("Area Coordinator review of an Adventurer report", () => {
  it("saves one decision, keeps the report version, and audits no note", async () => {
    await expect(review()).resolves.toMatchObject({ changed: true });
    expect(db.update.mock.calls[0]![0].data).toMatchObject({ reviewOutcome: "RETURNED", reviewNote: input.note, reviewedByAccountId: "account-ac", updatedAt: version });
    expect(JSON.stringify(db.audit.mock.calls)).not.toContain(input.note);
  });

  it("emails the director the note on a return, only when the page said it is emailed, and nothing on OK", async () => {
    await reviewAdventurerReport({ ...input, emailReason: true }, { accountId: "account-ac" });
    expect(db.queued.mock.calls[0]![0].data).toMatchObject({ templateKey: "ADVENTURER_REPORT_RETURNED", recipientEmail: "director@example.test" });
    expect(db.queued.mock.calls[0]![0].data.bodyTextSnapshot).toContain("Reason:\nPlease add the total.");

    db.queued.mockClear();
    db.report = { id: "report-1", status: "SUBMITTED", updatedAt: version, reviewOutcome: null, reviewNote: null, reviewedAt: null };
    await review();
    expect(db.queued.mock.calls[0]![0].data.bodyTextSnapshot).not.toContain("Please add the total.");

    db.queued.mockClear();
    db.report = { id: "report-1", status: "SUBMITTED", updatedAt: version, reviewOutcome: null, reviewNote: null, reviewedAt: null };
    await review({ outcome: "OK" });
    expect(db.queued).not.toHaveBeenCalled();
  });

  it.each([
    ["a Pathfinder-only coordinator", () => { db.ministries = ["PATHFINDER"]; }, "NOT_FOUND"],
    ["the review switch off", () => { db.setting.areaReview = false; }, "FEATURE_OFF"],
    ["the report switch off", () => { db.setting.enabled = false; }, "FEATURE_OFF"],
    ["a draft", () => { db.report!.status = "DRAFT"; }, "NOT_SUBMITTED"],
  ])("refuses %s", async (_name, arrange, code) => {
    arrange();
    await expect(review()).rejects.toMatchObject({ code });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("refuses a stale version and a return with no note", async () => {
    await expect(review({ version: "2026-12-01T00:00:00.000Z" })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(review({ note: " " })).rejects.toMatchObject({ code: "INVALID_DECISION" });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("writes nothing for an unchanged decision", async () => {
    db.report = { ...db.report!, reviewOutcome: "RETURNED", reviewNote: input.note };
    await expect(review()).resolves.toMatchObject({ changed: false });
    expect(db.audit).not.toHaveBeenCalled();
  });

  it("stores no note with OK, even if one is sent", async () => {
    await review({ outcome: "OK" });
    expect(db.update.mock.calls[0]![0].data).toMatchObject({ reviewOutcome: "OK", reviewNote: null });
  });

  it("refuses a decision made since the coordinator opened the page", async () => {
    db.report = { ...db.report!, reviewOutcome: "OK", reviewedAt: new Date("2026-12-21T12:00:00Z") };
    await expect(review()).rejects.toMatchObject({ code: "CONFLICT" });
    expect(db.update).not.toHaveBeenCalled();
  });

  it("refuses a director's submit from a page opened before the return", async () => {
    db.report = { ...db.report!, reviewOutcome: "RETURNED", reviewedAt: new Date("2026-12-21T12:00:00Z") };
    await expect(saveAdventurerReport("club-1", "2026-11", { status: "SUBMITTED", answers: {
      director_first_name: "Sam", director_last_name: "Sample", director_email: "director@example.test", total_points: "42",
    }, updatedAt: version.toISOString(), reviewedAt: null }, { accountId: "account-1" }, new Date("2026-12-23T18:00:00Z"))).rejects.toMatchObject({ code: "ADVENTURER_REPORT_CONFLICT" });
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it("answers the route with 200, 409 for a stale page and 400 for an unknown field", async () => {
    const post = (body: unknown) => POST(new Request("https://events.example.test/api", { method: "POST", body: JSON.stringify(body) }));
    expect((await post(input)).status).toBe(200);
    expect((await post({ ...input, reviewedAt: "2026-12-01T00:00:00.000Z" })).status).toBe(409);
    expect((await post({ ...input, reviewedByAccountId: "someone" })).status).toBe(400);
  });

  it("is cleared when the submitted report is changed", async () => {
    const answers = { director_first_name: "Sam", director_last_name: "Sample", director_email: "director@example.test", total_points: "42" };
    await saveAdventurerReport("club-1", "2026-11", { status: "SUBMITTED", answers, updatedAt: version.toISOString(), reviewedAt: null }, { accountId: "account-1" }, new Date("2026-12-23T18:00:00Z"));
    expect(db.updateMany.mock.calls[0]![0].data).toMatchObject({ reviewOutcome: null, reviewNote: null, reviewedAt: null, reviewedByAccountId: null });
  });
});

describe("links to submitted Adventurer reports", () => {
  it("marks only a submitted, covered month as openable", () => {
    const now = new Date("2026-12-23T18:00:00Z");
    expect(monthCell("2026-11", undefined, now, null, "2026-11", true)).toMatchObject({ status: "ADVENTURER", submitted: true });
    expect(monthCell("2026-11", undefined, now, null, "2026-11", false)).not.toHaveProperty("submitted");
    expect(monthCell("2026-10", undefined, now, null, "2026-11", true).status).toBe("MISSING");
  });
});
