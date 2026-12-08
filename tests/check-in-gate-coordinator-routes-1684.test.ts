import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class MockServiceError extends Error {
    constructor(public readonly code: string) {
      super(code === "GATE_MODE_OFF" ? "Gate mode is off for this event." : code);
    }
  }
  class MockStationError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  class MockScopedError extends Error {
    constructor(public readonly code: string, message: string) {
      super(message);
    }
  }
  class MockAccessDeniedError extends Error {
    constructor(public readonly code: string, public readonly status: 401 | 403, message: string) {
      super(message);
    }
  }
  return {
    MockServiceError,
    MockStationError,
    MockScopedError,
    MockAccessDeniedError,
    rejectCrossOriginRequest: vi.fn(),
    requireAreaCoordinatorToggleActor: vi.fn(),
    loadScopedToolEvent: vi.fn(),
    isAreaCoordinator: vi.fn(),
    gateLookup: vi.fn(),
    recordGateArrival: vi.fn(),
    setGateMode: vi.fn(),
    gateArrivalsCsv: vi.fn(),
    isGateModeEnabled: vi.fn(),
    checkLookupRateLimit: vi.fn(),
    resolveStation: vi.fn(),
    requirePermission: vi.fn(),
    getCurrentSession: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: vi.fn(), get: vi.fn() }) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/access/authorization", () => ({ AccessDeniedError: mocks.MockAccessDeniedError, requirePermission: mocks.requirePermission }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: vi.fn(), findEventSlug: vi.fn().mockResolvedValue("synthetic-camporee") }));
vi.mock("@/modules/payments/repository", () => ({ PaymentOperationError: class extends Error {} }));
vi.mock("@/modules/payments/square-match-repository", () => ({ SquareMatchOperationError: class extends Error {} }));
vi.mock("@/modules/checkin-stations/repository", () => ({ CheckInStationError: mocks.MockStationError, resolveStation: mocks.resolveStation }));
vi.mock("@/modules/checkin-stations/service", () => ({ StationServiceError: mocks.MockServiceError }));
vi.mock("@/modules/event-modules/scoped-toggle", () => ({
  ScopedToggleError: mocks.MockScopedError,
  requireAreaCoordinatorToggleActor: mocks.requireAreaCoordinatorToggleActor,
  loadScopedToolEvent: mocks.loadScopedToolEvent,
}));
vi.mock("@/modules/organizations/area-coordinators", () => ({ isAreaCoordinator: mocks.isAreaCoordinator }));
vi.mock("@/modules/checkin-stations/gate-service", () => ({
  areaCoordinatorGateActor: (eventId: string, accountId: string) => ({ eventId, stationId: null, who: { actorAttendeeAccountId: accountId } }),
  gateLookup: mocks.gateLookup,
  recordGateArrival: mocks.recordGateArrival,
  setGateMode: mocks.setGateMode,
  gateArrivalsCsv: mocks.gateArrivalsCsv,
  isGateModeEnabled: mocks.isGateModeEnabled,
}));
vi.mock("@/modules/rate-limit/service", () => ({ checkCheckInStationLookupRateLimit: mocks.checkLookupRateLimit }));

import { PUT as switchPut } from "@/app/api/attendee/area-clubs/events/[eventId]/gate/route";
import { POST as lookupPost } from "@/app/api/attendee/area-clubs/events/[eventId]/gate/lookup/route";
import { POST as arrivalPost } from "@/app/api/attendee/area-clubs/events/[eventId]/gate/arrival/route";
import { GET as coordinatorExport } from "@/app/api/attendee/area-clubs/events/[eventId]/gate/arrivals-export/route";
import { GET as staffExport } from "@/app/api/events/[eventId]/exports/gate-arrivals/route";
import { POST as gateStatusPost } from "@/app/api/check-in-station/gate-status/route";

const key = "d67776d0-f79d-4e8f-bec2-ee61abb7337c";
const context = { params: Promise.resolve({ eventId: "event_1" }) };
const station = { station: { id: "station_1", eventId: "event_1", label: "Front gate", expiresAt: new Date("2026-11-01T18:00:00.000Z") }, eventName: "Synthetic", starter: { id: "user_1", displayName: "Casey" }, permissions: ["MANAGE_CHECK_IN"], capabilities: { canCheckIn: true, canRecordPayments: false } };

function send(path: string, body: unknown, method = "POST") {
  return new Request(`https://events.imsda.test${path}`, {
    method,
    headers: { "content-type": "application/json", origin: "https://events.imsda.test" },
    body: JSON.stringify(body),
  });
}
const base = "/api/attendee/area-clubs/events/event_1/gate";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.requireAreaCoordinatorToggleActor.mockResolvedValue({ kind: "area-coordinator", accountId: "acct_ac" });
  mocks.isAreaCoordinator.mockResolvedValue(true);
  mocks.loadScopedToolEvent.mockResolvedValue({ id: "event_1", name: "Synthetic Pathfinder Camporee" });
  mocks.checkLookupRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.gateLookup.mockResolvedValue({ outcome: "NOT_REGISTERED", results: [], moreAvailable: false, message: null });
  mocks.recordGateArrival.mockResolvedValue({ attendeeId: "a1", arrivedAtLabel: "3:42 PM CDT" });
  mocks.setGateMode.mockResolvedValue({ enabled: true, changed: true });
  mocks.gateArrivalsCsv.mockResolvedValue('"Name","Club","Arrived at gate"\r\n');
  mocks.resolveStation.mockResolvedValue(station);
  mocks.isGateModeEnabled.mockResolvedValue(true);
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "user_1" } });
  mocks.requirePermission.mockResolvedValue({ user: { id: "user_1" } });
});

describe("coordinator gate routes (#1684)", () => {
  it("lets an active coordinator switch it on, audited under their account", async () => {
    const response = await switchPut(send(base, { enabled: true }, "PUT"), context);
    expect(response.status).toBe(200);
    expect(mocks.setGateMode).toHaveBeenCalledWith("event_1", { attendeeAccountId: "acct_ac" }, true);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
  });

  it("answers a plain 404 to anyone who is not an active coordinator (or is acting staff), on every route, and changes nothing", async () => {
    mocks.requireAreaCoordinatorToggleActor.mockRejectedValue(new mocks.MockScopedError("NOT_AVAILABLE", "That could not be found."));
    const answers = await Promise.all([
      switchPut(send(base, { enabled: true }, "PUT"), context),
      lookupPost(send(`${base}/lookup`, { kind: "name", value: "Avery" }), context),
      arrivalPost(send(`${base}/arrival`, { attendeeId: "a1", idempotencyKey: key }), context),
      coordinatorExport(new Request(`https://events.imsda.test${base}/arrivals-export`), context),
    ]);
    expect(answers.map((response) => response.status)).toEqual([404, 404, 404, 404]);
    expect(mocks.setGateMode).not.toHaveBeenCalled();
    expect(mocks.gateLookup).not.toHaveBeenCalled();
    expect(mocks.recordGateArrival).not.toHaveBeenCalled();
    expect(mocks.gateArrivalsCsv).not.toHaveBeenCalled();
  });

  it("answers 404 for a club event the coordinator cannot see, and never reaches the service", async () => {
    mocks.loadScopedToolEvent.mockRejectedValue(new mocks.MockScopedError("EVENT_NOT_FOUND", "That could not be found."));
    const response = await lookupPost(send(`${base}/lookup`, { kind: "name", value: "Avery" }), { params: Promise.resolve({ eventId: "event_other" }) });
    expect(response.status).toBe(404);
    expect(mocks.gateLookup).not.toHaveBeenCalled();
    expect(mocks.checkLookupRateLimit).not.toHaveBeenCalled();
  });

  it("rejects a cross-site request before anything is read", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "CROSS_ORIGIN" }, { status: 403 }));
    const response = await arrivalPost(send(`${base}/arrival`, { attendeeId: "a1", idempotencyKey: key }), context);
    expect(response.status).toBe(403);
    expect(mocks.requireAreaCoordinatorToggleActor).not.toHaveBeenCalled();
  });

  it("looks up with a coordinator actor, keeps the two-letter rule, and is rate limited per account", async () => {
    const ok = await lookupPost(send(`${base}/lookup`, { kind: "name", value: "Avery" }), context);
    expect(ok.status).toBe(200);
    expect(mocks.gateLookup).toHaveBeenCalledWith(expect.objectContaining({ eventId: "event_1", stationId: null }), { kind: "name", value: "Avery" });
    expect(mocks.checkLookupRateLimit.mock.calls[0][0]).toBe("area-coordinator:acct_ac");
    mocks.gateLookup.mockClear();
    expect((await lookupPost(send(`${base}/lookup`, { kind: "name", value: "A" }), context)).status).toBe(400);
    expect(mocks.gateLookup).not.toHaveBeenCalled();
    mocks.checkLookupRateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await lookupPost(send(`${base}/lookup`, { kind: "name", value: "Avery" }), context)).status).toBe(429);
  });

  it("refuses a lookup while gate mode is off", async () => {
    mocks.gateLookup.mockRejectedValue(new mocks.MockServiceError("GATE_MODE_OFF"));
    const response = await lookupPost(send(`${base}/lookup`, { kind: "name", value: "Avery" }), context);
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "GATE_MODE_OFF", message: "Gate mode is off. Switch it on above to use it." });
  });

  it("logs an arrival and downloads the list as a named CSV", async () => {
    const arrival = await arrivalPost(send(`${base}/arrival`, { attendeeId: "a1", idempotencyKey: key }), context);
    expect(await arrival.json()).toEqual({ attendeeId: "a1", arrivedAtLabel: "3:42 PM CDT" });
    const csv = await coordinatorExport(new Request(`https://events.imsda.test${base}/arrivals-export`), context);
    expect(csv.headers.get("Content-Type")).toContain("text/csv");
    expect(csv.headers.get("Content-Disposition")).toMatch(/filename="synthetic-camporee-gate-arrivals-\d{4}-\d{2}-\d{2}\.csv"/);
  });
});

describe("staff export and the station's gate status (#1684)", () => {
  it("needs check-in access for the staff CSV, and is audited as that user", async () => {
    const ok = await staffExport(new Request("https://events.imsda.test/x"), context);
    expect(ok.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "event_1", "MANAGE_CHECK_IN", expect.anything());
    expect(mocks.gateArrivalsCsv).toHaveBeenCalledWith({ eventId: "event_1", actorUserId: "user_1" });
    mocks.requirePermission.mockRejectedValue(new mocks.MockAccessDeniedError("PERMISSION_DENIED", 403, "No."));
    expect((await staffExport(new Request("https://events.imsda.test/x"), context)).status).toBe(403);
  });

  it("tells an open station whether gate mode is on now, for its own event only", async () => {
    const response = await gateStatusPost(send("/api/check-in-station/gate-status", {}));
    expect(await response.json()).toEqual({ enabled: true });
    expect(mocks.isGateModeEnabled).toHaveBeenCalledWith("event_1");
    // A background poll must not bump the station's last-seen time.
    expect(mocks.resolveStation).toHaveBeenCalledWith(expect.any(Date), { touch: false });
    mocks.resolveStation.mockResolvedValue(null);
    expect((await gateStatusPost(send("/api/check-in-station/gate-status", {}))).status).toBe(401);
  });
});
