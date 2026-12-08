import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class MockServiceError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  class MockStationError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  class MockPassError extends Error {}
  class MockScopedError extends Error {
    constructor(public readonly code: string, message: string) {
      super(message);
    }
  }
  return {
    MockServiceError,
    MockStationError,
    MockPassError,
    MockScopedError,
    getPrisma: vi.fn(),
    writeAuditLog: vi.fn(),
    gateSterlingStatusForAttendees: vi.fn(),
    resolvePassLookupForEvent: vi.fn(),
    isAreaCoordinator: vi.fn(),
    loadScopedToolEvent: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/background-checks/repository", () => ({ gateSterlingStatusForAttendees: mocks.gateSterlingStatusForAttendees }));
vi.mock("@/modules/checkin/attendee-pass-repository", () => ({ AttendeePassResolutionError: mocks.MockPassError }));
vi.mock("@/modules/checkin/club-pass-token", () => ({ clubPassTokenPrefix: "imsda-club-pass.v1" }));
vi.mock("@/modules/checkin/pass-lookup", () => ({ resolvePassLookupForEvent: mocks.resolvePassLookupForEvent }));
vi.mock("@/modules/checkin-stations/service", () => ({ StationServiceError: mocks.MockServiceError }));
vi.mock("@/modules/checkin-stations/repository", () => ({ CheckInStationError: mocks.MockStationError }));
vi.mock("@/modules/checkin-stations/http", () => ({ stationApiError: vi.fn(), stationJson: vi.fn() }));
vi.mock("@/modules/access/authorization", () => ({ AccessDeniedError: class extends Error {} }));
vi.mock("@/modules/event-modules/scoped-toggle", () => ({
  ScopedToggleError: mocks.MockScopedError,
  loadScopedToolEvent: mocks.loadScopedToolEvent,
}));
vi.mock("@/modules/organizations/area-coordinators", () => ({ isAreaCoordinator: mocks.isAreaCoordinator }));

import { gateEventForCoordinator } from "@/modules/checkin-stations/gate-coordinator";
import { gateArrivalsCsv, gateLookup, listGateArrivals, recordGateArrival, setGateMode } from "@/modules/checkin-stations/gate-service";

const key = "d67776d0-f79d-4e8f-bec2-ee61abb7337c";
const account = { accountId: "acct_ac" };

type Db = {
  event: { findUnique: ReturnType<typeof vi.fn>; updateMany: ReturnType<typeof vi.fn> };
  $queryRaw: ReturnType<typeof vi.fn>;
  registrationAttendee: { findMany: ReturnType<typeof vi.fn>; findFirst: ReturnType<typeof vi.fn> };
  checkInGateArrival: { findUnique: ReturnType<typeof vi.fn>; create: ReturnType<typeof vi.fn>; findMany: ReturnType<typeof vi.fn>; count: ReturnType<typeof vi.fn> };
};
let db: Db;

function attendeeRow(id: string, first: string, last: string, club: string | null) {
  return {
    id,
    profileSnapshot: {},
    person: { firstName: first, lastName: last },
    registration: { clubRegistration: club ? { teamName: null, organization: { name: club } } : null },
    gateArrivals: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-02T21:00:00.000Z"));
  db = {
    event: {
      findUnique: vi.fn().mockResolvedValue({ id: "event_1", checkInGateModeEnabled: true, timezone: "America/Chicago" }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: vi.fn().mockResolvedValue([]),
    registrationAttendee: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
    checkInGateArrival: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn(), findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
  };
  mocks.getPrisma.mockReturnValue(db);
  mocks.gateSterlingStatusForAttendees.mockResolvedValue(new Map());
  mocks.isAreaCoordinator.mockResolvedValue(true);
  mocks.loadScopedToolEvent.mockResolvedValue({ id: "event_1", name: "Synthetic Pathfinder Camporee" });
});

describe("who may use gate mode as a coordinator (#1684)", () => {
  it("lets an active Area Coordinator use a published club event, and the actor carries no staff user or station", async () => {
    const { gate, eventName } = await gateEventForCoordinator(account, "event_1");
    expect(mocks.loadScopedToolEvent).toHaveBeenCalledWith("event_1", "area-coordinator", expect.any(String));
    expect(eventName).toBe("Synthetic Pathfinder Camporee");
    expect(gate).toMatchObject({ eventId: "event_1", stationId: null, recordedByUserId: null });
    expect(gate.actorUserId).toBeUndefined();
  });

  it("refuses an account whose grant is gone, with the plain not-found answer", async () => {
    mocks.isAreaCoordinator.mockResolvedValue(false);
    await expect(gateEventForCoordinator(account, "event_1")).rejects.toMatchObject({ code: "NOT_AVAILABLE" });
    expect(mocks.loadScopedToolEvent).not.toHaveBeenCalled();
  });

  it("refuses an event a coordinator cannot see (unpublished, archived, not a club event)", async () => {
    mocks.loadScopedToolEvent.mockRejectedValue(new mocks.MockScopedError("EVENT_NOT_FOUND", "That could not be found."));
    await expect(gateEventForCoordinator(account, "event_other")).rejects.toMatchObject({ code: "EVENT_NOT_FOUND" });
  });
});

describe("the switch, used by a coordinator (#1684)", () => {
  it("audits the account that switched it on, with no staff user", async () => {
    await expect(setGateMode("event_1", { attendeeAccountId: "acct_ac" }, true)).resolves.toEqual({ enabled: true, changed: true });
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry).toMatchObject({ eventId: "event_1", action: "CHECK_IN_GATE_MODE_ENABLED", metadata: { enabled: true, actorAttendeeAccountId: "acct_ac", viaAreaCoordinator: true } });
    expect("actorUserId" in entry).toBe(false);
  });

  it("switching it off changes only the flag: logged arrivals are kept and still listed", async () => {
    await setGateMode("event_1", { attendeeAccountId: "acct_ac" }, false);
    expect(db.event.updateMany).toHaveBeenCalledWith({ where: { id: "event_1", checkInGateModeEnabled: true }, data: { checkInGateModeEnabled: false } });
    // The arrival table is never written or deleted by the switch (these doubles have no delete method).
    expect(Object.keys(db.checkInGateArrival)).not.toContain("deleteMany");
    db.event.findUnique.mockResolvedValue({ id: "event_1", checkInGateModeEnabled: false, timezone: "America/Chicago" });
    db.checkInGateArrival.count.mockResolvedValue(1);
    db.checkInGateArrival.findMany.mockResolvedValue([{ id: "arr_1", arrivedAt: new Date("2026-10-02T20:30:00.000Z"), attendee: { profileSnapshot: {}, person: { firstName: "Avery", lastName: "Synthetic" }, registration: { clubRegistration: null } } }]);
    const { arrivals, total } = await listGateArrivals("event_1");
    expect(total).toBe(1);
    expect(arrivals[0]).toMatchObject({ displayName: "Avery Synthetic", clubName: null });
  });
});

describe("lookup and arrival, used by a coordinator (#1684)", () => {
  it("shows an adult with Sterling not current, a youth, and nothing else about them; audits under the account", async () => {
    const { gate } = await gateEventForCoordinator(account, "event_1");
    db.$queryRaw.mockResolvedValue([{ id: "a_adult" }, { id: "a_youth" }]);
    db.registrationAttendee.findMany.mockResolvedValue([attendeeRow("a_adult", "Casey", "Adultson", "Synthetic Pathfinders"), attendeeRow("a_youth", "Casey", "Youthson", null)]);
    mocks.gateSterlingStatusForAttendees.mockResolvedValue(new Map([["a_adult", false]]));
    const response = await gateLookup(gate, { kind: "name", value: "casey" });
    expect(response.outcome).toBe("MATCHES");
    expect(response.results.map((row) => ({ name: row.displayName, state: row.state, sterling: row.sterlingCurrent }))).toEqual([
      { name: "Casey Adultson", state: "STERLING_NOT_CURRENT", sterling: false },
      { name: "Casey Youthson", state: "REGISTERED", sterling: null },
    ]);
    for (const row of response.results) {
      expect(Object.keys(row).sort()).toEqual(["arrivedAtLabel", "attendeeId", "clubName", "displayName", "state", "sterlingCurrent"]);
    }
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry).toMatchObject({ action: "CHECK_IN_GATE_LOOKUP", metadata: { channel: "AREA_COORDINATOR", actorAttendeeAccountId: "acct_ac", method: "NAME", attendeeIds: ["a_adult", "a_youth"] } });
    expect("actorUserId" in entry).toBe(false);
    // Never the typed text and never a name in the audit entry.
    expect(JSON.stringify(entry)).not.toMatch(/casey|Adultson|Youthson/i);
  });

  it("says Not registered when no one matches, and is refused while gate mode is off", async () => {
    const { gate } = await gateEventForCoordinator(account, "event_1");
    await expect(gateLookup(gate, { kind: "name", value: "nobody" })).resolves.toMatchObject({ outcome: "NOT_REGISTERED", results: [] });
    db.event.findUnique.mockResolvedValue({ id: "event_1", checkInGateModeEnabled: false, timezone: "America/Chicago" });
    await expect(gateLookup(gate, { kind: "name", value: "nobody" })).rejects.toMatchObject({ code: "GATE_MODE_OFF" });
  });

  it("logs an arrival with no station and no staff user, audited under the account", async () => {
    const { gate } = await gateEventForCoordinator(account, "event_1");
    db.registrationAttendee.findFirst.mockResolvedValue({ id: "a_youth" });
    db.checkInGateArrival.create.mockResolvedValue({ id: "arr_1", arrivedAt: new Date("2026-10-02T20:42:00.000Z") });
    await expect(recordGateArrival(gate, { attendeeId: "a_youth", idempotencyKey: key })).resolves.toEqual({ attendeeId: "a_youth", arrivedAtLabel: "3:42 PM CDT" });
    expect(db.checkInGateArrival.create.mock.calls[0][0].data).toMatchObject({ eventId: "event_1", attendeeId: "a_youth", stationId: null, recordedByUserId: null });
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry).toMatchObject({ action: "CHECK_IN_GATE_ARRIVAL_RECORDED", metadata: { channel: "AREA_COORDINATOR", actorAttendeeAccountId: "acct_ac", arrivalId: "arr_1" } });
    expect("actorUserId" in entry).toBe(false);
  });

  it("will not log someone who is not on this event's active registrations", async () => {
    const { gate } = await gateEventForCoordinator(account, "event_1");
    await expect(recordGateArrival(gate, { attendeeId: "a_other_event", idempotencyKey: key })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.checkInGateArrival.create).not.toHaveBeenCalled();
  });
});

describe("the arrival list and its CSV (#1684)", () => {
  const rows = [
    { id: "arr_2", arrivedAt: new Date("2026-10-02T20:42:00.000Z"), attendee: { profileSnapshot: {}, person: { firstName: "=Avery", lastName: "Synthetic" }, registration: { clubRegistration: { teamName: null, organization: { name: "Synthetic Pathfinders" } } } } },
    { id: "arr_1", arrivedAt: new Date("2026-10-01T15:05:00.000Z"), attendee: { profileSnapshot: {}, person: { firstName: "Casey", lastName: "Synthetic" }, registration: { clubRegistration: null } } },
  ];

  it("lists name, club and time in the event's zone, newest first, and nothing else", async () => {
    db.checkInGateArrival.findMany.mockResolvedValue(rows);
    db.checkInGateArrival.count.mockResolvedValue(2);
    const { arrivals, total } = await listGateArrivals("event_1");
    expect(db.checkInGateArrival.findMany.mock.calls[0][0]).toMatchObject({ where: { eventId: "event_1" }, orderBy: [{ arrivedAt: "desc" }, { id: "desc" }] });
    expect(total).toBe(2);
    expect(arrivals.map((row) => Object.keys(row).sort())).toEqual([["arrivedAt", "arrivedAtLabel", "clubName", "displayName", "id"], ["arrivedAt", "arrivedAtLabel", "clubName", "displayName", "id"]]);
    expect(arrivals[0]).toMatchObject({ clubName: "Synthetic Pathfinders", arrivedAtLabel: "Oct 2, 2026, 3:42 PM CDT" });
  });

  it("writes a CSV with three columns, defuses a formula, and audits the download with a count and no names", async () => {
    db.checkInGateArrival.findMany.mockResolvedValue(rows);
    db.checkInGateArrival.count.mockResolvedValue(2);
    const csv = await gateArrivalsCsv({ eventId: "event_1", actorUserId: "user_1" });
    const lines = csv.trim().split("\r\n");
    expect(lines[0]).toBe('"Name","Club","Arrived at gate"');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe(`"'=Avery Synthetic","Synthetic Pathfinders","Oct 2, 2026, 3:42 PM CDT"`);
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry).toMatchObject({ action: "CHECK_IN_GATE_ARRIVALS_EXPORTED", actorUserId: "user_1", metadata: { rowCount: 2, total: 2 } });
    expect(JSON.stringify(entry)).not.toMatch(/Avery|Casey/);
  });

  it("audits a coordinator's download under the account, with no staff user", async () => {
    const { gate } = await gateEventForCoordinator(account, "event_1");
    await gateArrivalsCsv(gate);
    const entry = mocks.writeAuditLog.mock.calls[0][0];
    expect(entry.metadata).toMatchObject({ channel: "AREA_COORDINATOR", actorAttendeeAccountId: "acct_ac", rowCount: 0 });
    expect("actorUserId" in entry).toBe(false);
  });
});
