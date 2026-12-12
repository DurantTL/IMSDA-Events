import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The check-in routes (#2047, slice 2): only a conference system administrator, only where the module is on, and every request
 * is checked again. Session, module state and the repository are stubbed. Synthetic names only.
 */
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  isModuleEnabled: vi.fn(),
  listSeats: vi.fn(),
  checkInDelegate: vi.fn(),
  undoCheckIn: vi.fn(),
  saveSessionSettings: vi.fn(),
  declareMeetingOpen: vi.fn(),
  resetCheckIns: vi.fn(),
  auditCheckedInExport: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: mocks.isModuleEnabled }));
vi.mock("@/modules/constituency-session/checkin-repository", () => ({
  listSeats: mocks.listSeats,
  checkInDelegate: mocks.checkInDelegate,
  undoCheckIn: mocks.undoCheckIn,
  saveSessionSettings: mocks.saveSessionSettings,
  declareMeetingOpen: mocks.declareMeetingOpen,
  resetCheckIns: mocks.resetCheckIns,
  auditCheckedInExport: mocks.auditCheckedInExport,
}));

import { POST as postCheckIn } from "@/app/api/events/[eventId]/constituency/check-in/route";
import { DELETE as deleteCheckIn } from "@/app/api/events/[eventId]/constituency/check-in/[delegateId]/route";
import { GET as getExport } from "@/app/api/events/[eventId]/constituency/check-in/export/route";
import { PATCH as patchSettings } from "@/app/api/events/[eventId]/constituency/settings/route";
import { POST as postOpen } from "@/app/api/events/[eventId]/constituency/open/route";
import { POST as postReset } from "@/app/api/events/[eventId]/constituency/reset/route";

const sysadmin = { id: "admin-1", email: "admin@example.test", displayName: "Admin", globalRole: "SYSTEM_ADMIN" };
const eventAdmin = { id: "staff-1", email: "staff@example.test", displayName: "Staff", globalRole: null };
const base = "https://events.imsda.test/api/events/event-1/constituency";
const context = { params: Promise.resolve({ eventId: "event-1" }) };
const rowContext = { params: Promise.resolve({ eventId: "event-1", delegateId: "d-1" }) };
const json = (payload: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });

const everyRoute = () => [
  () => postCheckIn(new Request(`${base}/check-in`, json({ delegateId: "d-1", mode: "IN_PERSON" })), context),
  () => deleteCheckIn(new Request(`${base}/check-in/d-1`, { method: "DELETE" }), rowContext),
  () => getExport(new Request(`${base}/check-in/export`), context),
  () => patchSettings(new Request(`${base}/settings`, json({ quorumPercent: 51, virtualAllowed: false }, "PATCH")), context),
  () => postOpen(new Request(`${base}/open`, json({})), context),
  () => postReset(new Request(`${base}/reset`, json({ confirmation: "RESET" })), context),
];
const repositoryCalls = () => Object.values(mocks).filter((mock) => mock !== mocks.getCurrentSession && mock !== mocks.isModuleEnabled);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: sysadmin });
  mocks.isModuleEnabled.mockResolvedValue(true);
  mocks.listSeats.mockResolvedValue([]);
  mocks.checkInDelegate.mockResolvedValue({ checkedIn: true, alreadyCheckedIn: false });
  mocks.undoCheckIn.mockResolvedValue({ undone: true, clearedSeat: false });
  mocks.saveSessionSettings.mockResolvedValue({ quorumPercent: 51, virtualAllowed: false });
  mocks.declareMeetingOpen.mockResolvedValue({ declared: true, openedAt: new Date("2027-09-29T15:00:00Z") });
  mocks.resetCheckIns.mockResolvedValue({ clearedCheckIns: 0, clearedMeetingOpen: false });
});

describe("who may check delegates in (#2047, slice 2)", () => {
  it("refuses everyone who is not a system administrator, on every route, and touches nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: eventAdmin });
    for (const call of everyRoute()) {
      const response = await call();
      expect(response.status).toBe(403);
      expect((await response.json()).error).toBe("PERMISSION_DENIED");
    }
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
    expect(mocks.isModuleEnabled).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    for (const call of everyRoute()) expect((await call()).status).toBe(401);
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
  });

  it("answers 404 and touches nothing while the module is off, even for a system administrator", async () => {
    mocks.isModuleEnabled.mockResolvedValue(false);
    for (const call of everyRoute()) {
      const response = await call();
      expect(response.status).toBe(404);
      expect((await response.json()).error).toBe("MODULE_DISABLED");
    }
    for (const call of repositoryCalls()) expect(call).not.toHaveBeenCalled();
  });

  it("lets a system administrator check in, undo, export, save settings, declare open and reset", async () => {
    expect((await postCheckIn(new Request(`${base}/check-in`, json({ delegateId: "d-1", mode: "IN_PERSON", clickerNumber: "4", standsInForId: null })), context)).status).toBe(200);
    expect(mocks.checkInDelegate).toHaveBeenCalledWith("event-1", "admin-1", "d-1", expect.objectContaining({ mode: "IN_PERSON", clickerNumber: "4" }));
    expect((await deleteCheckIn(new Request(`${base}/check-in/d-1`, { method: "DELETE" }), rowContext)).status).toBe(200);
    expect(mocks.undoCheckIn).toHaveBeenCalledWith("event-1", "admin-1", "d-1");
    expect((await patchSettings(new Request(`${base}/settings`, json({ quorumPercent: 60, virtualAllowed: true }, "PATCH")), context)).status).toBe(200);
    expect(mocks.saveSessionSettings).toHaveBeenCalledWith("event-1", "admin-1", { quorumPercent: 60, virtualAllowed: true });
    expect((await postOpen(new Request(`${base}/open`, json({})), context)).status).toBe(200);
    expect(mocks.declareMeetingOpen).toHaveBeenCalledWith("event-1", "admin-1");
    expect((await postReset(new Request(`${base}/reset`, json({ confirmation: "RESET" })), context)).status).toBe(200);
    expect(mocks.resetCheckIns).toHaveBeenCalledWith("event-1", "admin-1", "RESET");
  });
});

describe("the checked-in export", () => {
  it("is audited with a row count before the file is sent, and guards names against formulas", async () => {
    mocks.listSeats.mockResolvedValue([
      { id: "d-1", firstName: "=HYPERLINK", lastName: "Sample", churchName: "Maple Grove", area: "North", delegateType: "REGULAR", checkedInAt: new Date("2027-09-29T14:00:00Z"), attendanceMode: "IN_PERSON", clickerNumber: 12, standsInForId: null },
      { id: "d-2", firstName: "Pending", lastName: "Person", churchName: "Maple Grove", area: "North", delegateType: "REGULAR", checkedInAt: null, attendanceMode: null, clickerNumber: null, standsInForId: null },
    ]);
    const response = await getExport(new Request(`${base}/check-in/export`), context);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toMatch(/constituency-checked-in/);
    const text = await response.text();
    expect(text).toContain("\"'=HYPERLINK\"");
    expect(text).not.toContain("Pending");
    expect(mocks.auditCheckedInExport).toHaveBeenCalledWith("event-1", "admin-1", 1);
  });
});

describe("what the routes accept", () => {
  it("rejects a bad quorum percent and unknown fields with plain messages, saving nothing", async () => {
    const bad = await patchSettings(new Request(`${base}/settings`, json({ quorumPercent: 0, virtualAllowed: false }, "PATCH")), context);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "INVALID_REQUEST", field: "quorumPercent" });
    expect((await postCheckIn(new Request(`${base}/check-in`, json({ delegateId: "d-1", mode: "IN_PERSON", extra: 1 })), context)).status).toBe(400);
    expect(mocks.saveSessionSettings).not.toHaveBeenCalled();
    expect(mocks.checkInDelegate).not.toHaveBeenCalled();
  });

  it("accepts the leftover-members rule as 1 to 24 or blank, and rejects anything else", async () => {
    mocks.saveSessionSettings.mockResolvedValue({});
    for (const value of [1, 13, 24, null]) {
      expect((await patchSettings(new Request(`${base}/settings`, json({ quorumPercent: 51, virtualAllowed: false, majorFractionFrom: value }, "PATCH")), context)).status).toBe(200);
    }
    for (const value of [0, 25, 12.5, "13", -1]) {
      const bad = await patchSettings(new Request(`${base}/settings`, json({ quorumPercent: 51, virtualAllowed: false, majorFractionFrom: value }, "PATCH")), context);
      expect(bad.status).toBe(400);
      expect(await bad.json()).toMatchObject({ error: "INVALID_REQUEST", field: "majorFractionFrom" });
    }
  });

  it("passes a reset body to the repository, which is what insists on the typed word", async () => {
    mocks.resetCheckIns.mockImplementation(async () => {
      const { ConstituencyError } = await import("@/modules/constituency-session/access");
      throw new ConstituencyError("Type RESET to confirm. Nothing was cleared.", "RESET_NOT_CONFIRMED", 400);
    });
    const response = await postReset(new Request(`${base}/reset`, json({ confirmation: "no" })), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "RESET_NOT_CONFIRMED" });
    expect((await postReset(new Request(`${base}/reset`, json({})), context)).status).toBe(400);
  });

  it("answers a refused check-in with its plain message and never echoes the request", async () => {
    mocks.checkInDelegate.mockImplementation(async () => {
      const { ConstituencyError } = await import("@/modules/constituency-session/access");
      throw new ConstituencyError("Clicker 5 is already given to another delegate. Pick a different number.", "CLICKER_IN_USE", 409);
    });
    const response = await postCheckIn(new Request(`${base}/check-in`, json({ delegateId: "Distinctive-Synthetic-Id", mode: "IN_PERSON", clickerNumber: "5" })), context);
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.error).toBe("CLICKER_IN_USE");
    expect(JSON.stringify(body)).not.toContain("Distinctive-Synthetic-Id");
  });
});
