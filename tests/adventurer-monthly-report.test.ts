import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  setting: null as { enabled: boolean; startMonth: string | null; dueDay: number | null; areaReview: boolean } | null,
  clubKind: "ADVENTURER",
  pathfinder: null as { id: string } | null,
  adventurer: null as null | { id: string; status: string; firstSubmittedAt: Date | null; submittedAt: Date | null; updatedAt: Date },
  earliest: null as { reportMonth: string } | null,
  create: vi.fn(),
  updateMany: vi.fn(),
  upsert: vi.fn(),
  settingRead: vi.fn(),
  pathfinderCreate: vi.fn(),
  audit: vi.fn(),
  access: vi.fn(),
}));

const client = {
  organization: { findUnique: async () => ({ type: "CLUB", name: "Sample Adventurers", clubKind: db.clubKind }) },
  adventurerMonthlyReportSetting: { findUnique: async () => { db.settingRead(); return db.setting; }, upsert: db.upsert },
  adventurerMonthlyReport: {
    findUnique: async () => db.adventurer,
    findFirst: async () => db.earliest,
    create: db.create,
    updateMany: db.updateMany,
  },
  clubMonthlyReport: { findUnique: async () => db.pathfinder, create: db.pathfinderCreate },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: db.audit }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/club-rosters/access", async () => {
  class RosterAccessError extends Error {
    constructor(public code: string, public status: number, message: string) { super(message); }
  }
  return { RosterAccessError, requireClubCapability: db.access, actorAttribution: () => ({ accountId: "account-1" }) };
});

import { PUT } from "@/app/api/attendee/clubs/[organizationId]/adventurer-reports/[month]/route";
import { loadReplacedFrom } from "@/modules/adventurer-reports/coverage";
import { adventurerReportDefinition } from "@/modules/adventurer-reports/definition";
import { adventurerStatusText, reportKindFor } from "@/modules/adventurer-reports/domain";
import { monthlyReportKindFor, saveAdventurerReportSetting } from "@/modules/adventurer-reports/repository";
import { monthCell, monthlyStatusTotals, summarizeClub } from "@/modules/club-reports/area-summary-domain";
import { clubRecordsCounts, recordsStatus } from "@/modules/club-reports/club-card-status-domain";
import { buildCoordinatorOverview } from "@/modules/club-reports/coordinator-overview-domain";
import { monthlyRecordSteps } from "@/modules/club-rosters/home-view";
import { monthsNotSubmitted } from "@/modules/setup-help/club-checklist";
import { clubYearReportCsv } from "@/modules/club-reports/csv";
import { monthlyReportProgress, monthNotDueForClub, reportableMonths } from "@/modules/club-reports/domain";
import { saveClubReport } from "@/modules/club-reports/repository";
import { RosterAccessError } from "@/modules/club-rosters/access";

const now = new Date("2026-12-23T18:00:00Z");
const on = { enabled: true, startMonth: "2026-11", dueDay: null, areaReview: false };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  vi.clearAllMocks();
  Object.assign(db, { setting: on, clubKind: "ADVENTURER", pathfinder: null, adventurer: null, earliest: null });
  db.access.mockResolvedValue({ actor: {} });
  db.create.mockImplementation(async ({ data }) => ({ id: "report-1", ...data, updatedAt: now }));
});

const answers = { director_first_name: "Sam", director_last_name: "Sample", director_email: "director@example.test", total_points: "42", stray: "x" };
const put = (body: unknown, month = "2026-11") => PUT(
  new Request("https://events.example.test/api", { method: "PUT", body: JSON.stringify(body) }),
  { params: Promise.resolve({ organizationId: "club-1", month }) },
);

describe("which report a month uses", () => {
  const base = { setting: on, clubKind: "ADVENTURER", reportMonth: "2026-11", hasPathfinderRecord: false, hasAdventurerReport: false };

  it("is the Adventurer report from the first month, only while on", () => {
    expect(reportKindFor(base)).toBe("ADVENTURER");
    expect(reportKindFor({ ...base, reportMonth: "2026-10" })).toBe("PATHFINDER");
    expect(reportKindFor({ ...base, setting: { ...on, enabled: false } })).toBe("PATHFINDER");
  });

  it("keeps an existing Monthly Record and never touches Pathfinder clubs", () => {
    expect(reportKindFor({ ...base, hasPathfinderRecord: true })).toBe("PATHFINDER");
    expect(reportKindFor({ ...base, clubKind: "PATHFINDER" })).toBe("PATHFINDER");
  });

  it("reads nothing for a Pathfinder club", async () => {
    expect(await monthlyReportKindFor("club-1", "PATHFINDER", "2026-11")).toBe("PATHFINDER");
    expect(await loadReplacedFrom([{ id: "club-1", clubKind: "PATHFINDER" }])).toEqual(new Map());
    expect(db.settingRead).not.toHaveBeenCalled();
  });

  it("is never late with no due day, and only labels late with one", () => {
    expect(adventurerStatusText("2026-09", null, null, now)).toBe("Not submitted");
    expect(adventurerStatusText("2026-09", { status: "SUBMITTED", firstSubmittedAt: now }, null, now)).toBe("Submitted");
    expect(adventurerStatusText("2026-11", null, 10, now)).toBe("Late · was due December 10");
  });

  it("drops the club and month questions", () => {
    const keys = adventurerReportDefinition().sections.flatMap((section) => section.fields.map((field) => field.key));
    expect(keys).toContain("total_points");
    expect(keys).not.toContain("club_and_church_name");
    expect(keys).not.toContain("reporting_month");
  });
});

describe("saving an Adventurer report", () => {
  it("submits, keeping only known answers and the typed total, and audits ids only", async () => {
    const response = await put({ status: "SUBMITTED", answers, updatedAt: null });
    expect(response.status).toBe(200);
    const data = db.create.mock.calls[0]![0].data;
    expect(data.totalPoints).toBe(42);
    expect(data.answers).not.toHaveProperty("stray");
    expect(JSON.stringify(db.audit.mock.calls)).not.toContain("director@example.test");
  });

  it("lets a draft be incomplete but not a submission", async () => {
    expect((await put({ status: "DRAFT", answers: {}, updatedAt: null })).status).toBe(200);
    expect((await put({ status: "SUBMITTED", answers: {}, updatedAt: null })).status).toBe(400);
  });

  it("refuses a role without submitReports", async () => {
    db.access.mockRejectedValue(new (RosterAccessError as unknown as new (...args: unknown[]) => Error)("ROLE_NOT_ALLOWED", 403, "No."));
    expect((await put({ status: "DRAFT", answers: {}, updatedAt: null })).status).toBe(403);
    expect(db.create).not.toHaveBeenCalled();
  });

  it.each([
    ["the switch is off", () => { db.setting = null; }, "2026-11"],
    ["the club is Pathfinder", () => { db.clubKind = "PATHFINDER"; }, "2026-11"],
    ["the month is before the first month", () => {}, "2026-10"],
    ["a Monthly Record exists", () => { db.pathfinder = { id: "record-1" }; }, "2026-11"],
  ])("refuses when %s", async (_name, arrange, month) => {
    arrange();
    expect((await put({ status: "DRAFT", answers: {}, updatedAt: null }, month)).status).toBe(404);
    expect(db.create).not.toHaveBeenCalled();
  });

  it("refuses a future month and a stale page", async () => {
    expect((await put({ status: "DRAFT", answers: {}, updatedAt: null }, "2027-01")).status).toBe(400);
    db.adventurer = { id: "report-1", status: "DRAFT", firstSubmittedAt: null, submittedAt: null, updatedAt: now };
    expect((await put({ status: "DRAFT", answers: {}, updatedAt: "2026-12-01T00:00:00.000Z" })).status).toBe(409);
    expect(db.updateMany).not.toHaveBeenCalled();
  });

  it("leaves Monthly Records as before while the switch is off", async () => {
    db.setting = { ...on, enabled: false };
    db.adventurer = { id: "report-1", status: "SUBMITTED", firstSubmittedAt: now, submittedAt: now, updatedAt: now };
    const input = { status: "DRAFT", points: {}, honors: [], classLevels: [] } as unknown as Parameters<typeof saveClubReport>[2];
    // The store mock is partial, so only that the new record is written matters here.
    await saveClubReport("club-1", "2026-11", input, { accountId: "account-1" }).catch(() => {});
    expect(db.pathfinderCreate).toHaveBeenCalled();
  });

  it("refuses a new Pathfinder record for a covered month", async () => {
    const input = { status: "DRAFT", points: {}, honors: [], classLevels: [] } as unknown as Parameters<typeof saveClubReport>[2];
    await expect(saveClubReport("club-1", "2026-11", input, { accountId: "account-1" })).rejects.toMatchObject({ code: "CLUB_REPORT_REPLACED" });
    expect(db.pathfinderCreate).not.toHaveBeenCalled();
  });
});

describe("conference settings", () => {
  it("needs a first month to turn on, and refuses a past one", async () => {
    db.setting = null;
    await expect(saveAdventurerReportSetting({ enabled: true, startMonth: null, dueDay: null, areaReview: false }, "user-1")).rejects.toThrow("first month");
    await expect(saveAdventurerReportSetting({ enabled: true, startMonth: "2026-11", dueDay: null, areaReview: false }, "user-1")).rejects.toThrow("this month or later");
    expect(db.upsert).not.toHaveBeenCalled();
  });

  it("won't clear the first month once a report exists", async () => {
    db.earliest = { reportMonth: "2026-11" };
    await expect(saveAdventurerReportSetting({ enabled: false, startMonth: null, dueDay: null, areaReview: false }, "user-1")).rejects.toThrow("can't be cleared");
    db.earliest = null;
    await saveAdventurerReportSetting({ enabled: false, startMonth: null, dueDay: null, areaReview: false }, "user-1");
    expect(db.upsert).toHaveBeenCalledTimes(1);
  });

  it("keeps an unchanged past first month, and won't move it past a filed report", async () => {
    await saveAdventurerReportSetting({ enabled: false, startMonth: "2026-11", dueDay: 10, areaReview: false }, "user-1");
    expect(db.upsert).toHaveBeenCalledTimes(1);
    db.earliest = { reportMonth: "2026-11" };
    await expect(saveAdventurerReportSetting({ enabled: true, startMonth: "2027-01", dueDay: null, areaReview: false }, "user-1")).rejects.toThrow("already exists");
  });
});

describe("Monthly Record counts", () => {
  it("do not count covered months as missing, and are unchanged with the switch off", () => {
    expect(reportableMonths("2026-27", now, { replacedFrom: "2026-11" })).toEqual(["2026-09", "2026-10"]);
    expect(reportableMonths("2026-27", now, { replacedFrom: null })).toEqual(reportableMonths("2026-27", now));
    expect(monthNotDueForClub("2026-11", null, true, "2026-11")).toBe(false);
    expect(monthlyReportProgress("2026-27", now, new Set(), null, new Set(), "2026-11").missing).toBe(2);
    expect(monthlyReportProgress("2026-27", now, new Set(), null, new Set(), null)).toEqual(monthlyReportProgress("2026-27", now, new Set()));
    expect(monthCell("2026-11", undefined, now, null, "2026-11").status).toBe("ADVENTURER");
    expect(monthCell("2026-11", undefined, now).status).toBe("MISSING");
    // A month before the club joined owes nothing, on either report.
    expect(monthCell("2026-09", undefined, now, "2026-11-03", "2026-09").status).toBe("FUTURE");
    const club = { name: "Sample", church: "", registrationOnTime: false, reports: {} };
    const missingColumn = (row: typeof club & { replacedFrom?: string; draftMonths?: string[] }) => clubYearReportCsv("2026-27", [row], now).split("\n")[1]!.split(",").at(-2);
    expect(missingColumn(club)).toBe('"3"');
    expect(missingColumn({ ...club, replacedFrom: "2026-09", draftMonths: ["2026-10"] })).toBe('"1"');
  });

  const summary = (replacedFrom: string | null) => summarizeClub({ id: "club-1", name: "Sample", church: "", directors: [], rosterSize: 1, registrationOnTime: false, backgroundChecks: { missing: 0, notInCompliance: 0, expiringSoon: 0 }, replacedFrom, reports: [] }, "2026-27", now);

  it("show covered months as the Adventurer report and leave a covered club out of the denominators", () => {
    const covered = summary("2026-09");
    expect(covered.months.every((cell) => cell.status === "ADVENTURER")).toBe(true);
    expect(monthlyStatusTotals([covered], "2026-27").every((total) => total.clubs === 0)).toBe(true);
    const overview = buildCoordinatorOverview([covered], "2026-27", now);
    expect(overview).toMatchObject({ recordDenominator: 0, recordsText: "Adventurer report", followUp: [] });
    expect(buildCoordinatorOverview([covered, summary(null)], "2026-27", now).recordsText).toBe("0 of 1 November records");
    expect(recordsStatus(clubRecordsCounts({ clubYear: "2026-27", reports: [], joinedOn: null, replacedFrom: "2026-09", now })).text).toBe("Adventurer report");
  });

  it("make the checklist and home use the Adventurer report's own status", () => {
    const coverage = { dueDay: 28, reports: [] };
    expect(monthsNotSubmitted([], "2026-27", now, null, "2026-09", coverage)).toBe(3);
    expect(monthsNotSubmitted([], "2026-27", now, null, "2026-12", { dueDay: null, reports: [] })).toBe(3);
    const sent = { dueDay: null, reports: ["2026-09", "2026-10", "2026-11"].map((reportMonth) => ({ reportMonth, status: "SUBMITTED" as const, firstSubmittedAt: now })) };
    expect(monthsNotSubmitted([], "2026-27", now, null, "2026-09", sent)).toBe(0);
    expect(monthsNotSubmitted([], "2026-27", new Date("2026-09-15T18:00:00Z"), null, "2026-09", coverage)).toBeNull();
    expect(monthlyRecordSteps([], "2026-27", "/c", now, null, "2026-09", coverage).steps.map((step) => step.key)).toEqual(["adventurer-report-2026-11"]);
    expect(monthlyRecordSteps([], "2026-27", "/c", now, null, "2026-09", sent).steps).toEqual([]);
  });
});
