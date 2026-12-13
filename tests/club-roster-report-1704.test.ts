import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The club roster report (#1704): the columns, formula neutralizing, and who may download it, through the real route and
 * repository. Only the club access check, the database and the audit writer are mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  requireRosterAccess: vi.fn(),
  isClubFeatureEnabled: vi.fn(),
  findMany: vi.fn(),
  writeAuditLog: vi.fn(),
  openBirthDateOrLocked: vi.fn((sealed: string) => ({ locked: false, birthDate: sealed.replace("sealed:", "") })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ clubRosterMember: { findMany: mocks.findMany } }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({
  openBirthDateOrLocked: mocks.openBirthDateOrLocked,
  BIRTH_DATE_LOCKED_ACTION_MESSAGE: "Birth dates are locked right now.",
}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T,>(handler: T) => handler }));
vi.mock("@/modules/club-rosters/access", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-rosters/access")>("@/modules/club-rosters/access").catch(() => null);
  class RosterAccessError extends Error {
    constructor(public readonly code: string, public readonly status: number, message: string) { super(message); }
  }
  return { ...(actual ?? {}), RosterAccessError, requireRosterAccess: mocks.requireRosterAccess, actorAttribution: (actor: { accountId?: string; userId?: string; actAsId?: string }) => (actor.accountId ? { accountId: actor.accountId } : { userId: actor.userId, actAsId: actor.actAsId }) };
});

import { POST } from "@/app/api/attendee/clubs/[organizationId]/charts/report/route";
import { RosterAccessError } from "@/modules/club-rosters/access";
import { buildRosterReportTable, canExportRosterReport, ROSTER_REPORT_COLUMN_KEYS, type RosterReportMember } from "@/modules/club-roster-charts/report-columns";

const context = { params: Promise.resolve({ organizationId: "club-1" }) };
const call = (columns: unknown) => POST(new Request("https://example.test/api/attendee/clubs/club-1/charts/report", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ columns }) }), context);

const director = { state: "OPEN", capabilities: { roster: true, seeBirthDates: true }, actor: { kind: "ATTENDEE", accountId: "account-1" } };
const registrar = { state: "OPEN", capabilities: { roster: true, seeBirthDates: false }, actor: { kind: "ATTENDEE", accountId: "account-2" } };

const rows = [
  { attendeeType: "YOUTH", classLevel: "FRIEND", schoolGrade: "GRADE_5", gender: "FEMALE", role: "Member", isTlt: false, baptized: null, sealedBirthDate: "sealed:2015-11-20", person: { firstName: "=Ann", lastName: "Example" } },
  { attendeeType: "STAFF", classLevel: null, schoolGrade: null, gender: null, role: "Counselor", isTlt: false, baptized: null, sealedBirthDate: "sealed:1985-03-02", person: { firstName: "@Cy", lastName: "Sample" } },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00.000Z"));
  mocks.requireRosterAccess.mockResolvedValue(director);
  mocks.isClubFeatureEnabled.mockResolvedValue(true);
  mocks.findMany.mockResolvedValue(rows);
});

describe("the report columns", () => {
  it("offers no health, contact, full birth date or exact age column", () => {
    expect(ROSTER_REPORT_COLUMN_KEYS.join(" ")).not.toMatch(/health|medical|insurance|email|phone|address|guardian|contact|^birthDate|\bage\b/i);
    expect(ROSTER_REPORT_COLUMN_KEYS).toContain("ageGroup");
  });

  it("writes a birthday as month and day and an age as a group, never a year", () => {
    const member: RosterReportMember = { firstName: "Ann", lastName: "Example", attendeeType: "YOUTH", classLevel: null, schoolGrade: null, gender: null, role: null, isTlt: false, baptized: null, birthDate: "2015-11-20" };
    const table = buildRosterReportTable([member], ["birthday", "ageGroup", "lastName"], "2026-11-12");
    expect(table.headers).toEqual(["Last name", "Age group", "Birthday (month and day)"]);
    expect(table.rows).toEqual([["Example", "10 to 12", "November 20"]]);
    expect(JSON.stringify(table)).not.toMatch(/2015|\b11\b/);
  });
});

describe("who may build it", () => {
  it("is for the director and deputy only", () => {
    expect(canExportRosterReport({ roster: true, seeBirthDates: true })).toBe(true);
    expect(canExportRosterReport({ roster: true, seeBirthDates: false })).toBe(false);
    expect(canExportRosterReport({ roster: false, seeBirthDates: false })).toBe(false);
  });

  it("downloads a CSV for a director or deputy (same capabilities), neutralizing formulas, and audits it", async () => {
    const response = await call(["lastName", "firstName", "classLevel", "birthday"]);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toMatch(/club-1-roster-report-.*\.csv/);
    const text = (await response.text()).replace(/^﻿/, "");
    expect(text).toContain('"First name","Last name","Class","Birthday (month and day)"');
    expect(text).toContain(`"'=Ann","Example","Friend","November 20"`);
    expect(text).toContain(`"'@Cy","Sample","","March 2"`);
    expect(text).not.toMatch(/2015|1985/);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({ action: "CLUB_ROSTER_REPORT_EXPORTED", entityId: "club-1", metadata: { columns: ["firstName", "lastName", "classLevel", "birthday"], rowCount: 2, birthDatesOpened: true, actorAttendeeAccountId: "account-1" } });
    expect(JSON.stringify(entry)).not.toMatch(/Ann|Cy|Example|Sample|\d{4}-\d{2}-\d{2}/);
  });

  it("downloads for a deputy through the route, audited by account id", async () => {
    mocks.requireRosterAccess.mockResolvedValue({ state: "OPEN", capabilities: { roster: true, seeBirthDates: true }, actor: { kind: "ATTENDEE", accountId: "account-deputy" } });
    const response = await call(["firstName", "lastName"]);
    expect(response.status).toBe(200);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_ROSTER_REPORT_EXPORTED", metadata: { actorAttendeeAccountId: "account-deputy" } });
  });

  it("downloads for staff acting as the director, recording the staff user and act-as", async () => {
    mocks.requireRosterAccess.mockResolvedValue({ state: "OPEN", capabilities: { roster: true, seeBirthDates: true }, actor: { kind: "STAFF", userId: "staff-1", actAsId: "act-1" } });
    const response = await call(["firstName", "birthday"]);
    expect(response.status).toBe(200);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1", rowCount: 2 } });
    expect(entry.metadata).not.toHaveProperty("viewedAsStaff");
    expect(entry.metadata).not.toHaveProperty("actorAttendeeAccountId");
  });

  it("does not open birth dates when no column needs one", async () => {
    await call(["firstName"]);
    expect(mocks.openBirthDateOrLocked).not.toHaveBeenCalled();
    expect(mocks.findMany.mock.calls[0]![0].select.sealedBirthDate).toBeUndefined();
    expect(mocks.writeAuditLog.mock.calls[0]![0].metadata.birthDatesOpened).toBe(false);
  });

  it("refuses a registrar, with no audit entry", async () => {
    mocks.requireRosterAccess.mockResolvedValue(registrar);
    expect((await call(["firstName"])).status).toBe(404);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a club that never switched the feature on", async () => {
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect((await call(["firstName"])).status).toBe(404);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it.each([
    ["another club's director, an Area Coordinator or staff not acting as this club", new RosterAccessError("NOT_FOUND", 404, "That club could not be found.")],
    ["a signed-out visitor", new RosterAccessError("SIGN_IN_REQUIRED", 401, "Sign in.")],
    ["a reporter", new RosterAccessError("ROLE_NOT_ALLOWED", 403, "No roster.")],
  ])("refuses %s", async (_who, error) => {
    mocks.requireRosterAccess.mockRejectedValue(error);
    const response = await call(["firstName"]);
    expect(response.status).toBe((error as RosterAccessError).status);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a column that does not exist (such as a full birth date) and an empty choice", async () => {
    expect((await call(["birthDate"])).status).toBe(400);
    expect((await call(["guardian1Phone"])).status).toBe(400);
    expect((await call([])).status).toBe(400);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses birth-date columns while birth dates are locked, rather than exporting blanks", async () => {
    mocks.openBirthDateOrLocked.mockReturnValueOnce({ locked: true } as never);
    expect((await call(["firstName", "birthday"])).status).toBe(503);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });
});
