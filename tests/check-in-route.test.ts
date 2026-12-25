import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class MockAccessDeniedError extends Error {
    constructor(
      public readonly code: string,
      public readonly status: 401 | 403,
      message: string,
    ) {
      super(message);
    }
  }
  class MockCheckInOperationError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  }
  return {
    AccessDeniedError: MockAccessDeniedError,
    CheckInOperationError: MockCheckInOperationError,
    requirePermission: vi.fn(),
    getCurrentSession: vi.fn(),
    rejectCrossOriginRequest: vi.fn(),
    findActiveMembership: vi.fn(),
    checkInAttendee: vi.fn(),
    undoCheckIn: vi.fn(),
    sealHealthSnapshotAfterCheckIn: vi.fn(),
  };
});

vi.mock("@/modules/access/authorization", () => ({
  AccessDeniedError: mocks.AccessDeniedError,
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/modules/access/current-session", () => ({
  getCurrentSession: mocks.getCurrentSession,
}));
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: mocks.rejectCrossOriginRequest,
}));
vi.mock("@/modules/health-records/snapshot-hooks", () => ({ sealHealthSnapshotAfterCheckIn: mocks.sealHealthSnapshotAfterCheckIn }));
vi.mock("@/modules/events/repository", () => ({
  findActiveMembership: mocks.findActiveMembership,
}));
vi.mock("@/modules/checkin/repository", () => ({
  CheckInOperationError: mocks.CheckInOperationError,
  checkInAttendee: mocks.checkInAttendee,
  undoCheckIn: mocks.undoCheckIn,
}));

import {
  DELETE,
  POST,
} from "@/app/api/events/[eventId]/attendees/[attendeeId]/check-in/route";

const idempotencyKey = "d67776d0-f79d-4e8f-bec2-ee61abb7337c";
const context = {
  params: Promise.resolve({
    eventId: "event_123",
    attendeeId: "attendee_123",
  }),
};

function request(body: unknown) {
  return new Request(
    "https://events.imsda.test/api/events/event_123/attendees/attendee_123/check-in",
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://events.imsda.test",
      },
      body: JSON.stringify(body),
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "staff_1" } });
  mocks.requirePermission.mockResolvedValue({ user: { id: "staff_1" } });
  mocks.checkInAttendee.mockResolvedValue({
    checkedIn: true,
    disposition: "CREATED",
    checkIn: {
      id: "checkin_1",
      checkedInAt: new Date("2026-07-23T14:00:00.000Z"),
      undoneAt: null,
    },
  });
});

describe("check-in route", () => {
  it("requires an event-scoped permission and forwards the strict retry key", async () => {
    const response = await POST(request({ idempotencyKey }), context);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(
      { user: { id: "staff_1" } },
      "event_123",
      "MANAGE_CHECK_IN",
      mocks.findActiveMembership,
    );
    expect(mocks.checkInAttendee).toHaveBeenCalledWith(
      "event_123",
      "attendee_123",
      "staff_1",
      idempotencyKey,
      { sterlingOverrideReason: undefined },
    );
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toMatchObject({
      checkedIn: true,
      disposition: "CREATED",
    });
  });

  it("forwards a typed Sterling Volunteers override reason (#874), still behind the check-in permission", async () => {
    const response = await POST(request({ idempotencyKey, sterlingOverrideReason: "  verified current in Sterling portal " }), context);
    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "event_123", "MANAGE_CHECK_IN", mocks.findActiveMembership);
    expect(mocks.checkInAttendee).toHaveBeenCalledWith("event_123", "attendee_123", "staff_1", idempotencyKey, {
      sterlingOverrideReason: "verified current in Sterling portal",
    });
  });

  it("refuses an override from someone without check-in permission, and checks no one in (#874)", async () => {
    mocks.requirePermission.mockRejectedValue(new mocks.AccessDeniedError("FORBIDDEN", 403, "No access."));
    const response = await POST(request({ idempotencyKey, sterlingOverrideReason: "verified current in Sterling portal" }), context);
    expect(response.status).toBe(403);
    expect(mocks.checkInAttendee).not.toHaveBeenCalled();
  });

  it("answers a held adult with a 409 and the Sterling Volunteers message, and does not seal anything (#874)", async () => {
    mocks.checkInAttendee.mockRejectedValue(new mocks.CheckInOperationError("STERLING_CHECK_NEEDED", "Sterling Volunteers check needed before check-in."));
    const response = await POST(request({ idempotencyKey }), context);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "STERLING_CHECK_NEEDED", message: "Sterling Volunteers check needed before check-in." });
    expect(mocks.sealHealthSnapshotAfterCheckIn).not.toHaveBeenCalled();
  });

  it("accepts a 300-character multibyte override reason within the body limit (#874)", async () => {
    const response = await POST(request({ idempotencyKey, sterlingOverrideReason: "é".repeat(300) }), context);
    expect(response.status).toBe(200);
  });

  it("rejects a too-short override reason (#874)", async () => {
    const response = await POST(request({ idempotencyKey, sterlingOverrideReason: "ok" }), context);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "INVALID_OVERRIDE_REASON", message: "Enter a reason of 3 to 300 characters." });
    expect(mocks.checkInAttendee).not.toHaveBeenCalled();
  });

  it("seals the person's health copy for the event after a successful check-in (#924), and not when the check-in fails", async () => {
    await POST(request({ idempotencyKey }), context);
    expect(mocks.sealHealthSnapshotAfterCheckIn).toHaveBeenCalledWith("event_123", "attendee_123");

    mocks.sealHealthSnapshotAfterCheckIn.mockClear();
    mocks.checkInAttendee.mockRejectedValue(new mocks.CheckInOperationError("REGISTRATION_NOT_ELIGIBLE", "Review and retry."));
    await POST(request({ idempotencyKey }), context);
    expect(mocks.sealHealthSnapshotAfterCheckIn).not.toHaveBeenCalled();
  });

  it.each([
    [{ idempotencyKey: "not-a-uuid" }],
    [{ idempotencyKey, attendeeName: "Untrusted" }],
    [{}],
  ])("rejects malformed or expanded check-in bodies", async (body) => {
    const response = await POST(request(body), context);

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "INVALID_CHECK_IN_REQUEST",
    });
    expect(mocks.checkInAttendee).not.toHaveBeenCalled();
  });

  it.each([
    ["ATTENDEE_NOT_FOUND", 404],
    ["REGISTRATION_NOT_ELIGIBLE", 409],
    ["IDEMPOTENCY_KEY_REUSED", 409],
    ["CHECK_IN_OPERATION_CONFLICT", 409],
  ])("maps %s to a recoverable HTTP %i response", async (code, status) => {
    mocks.checkInAttendee.mockRejectedValue(
      new mocks.CheckInOperationError(code, "Review and retry."),
    );

    const response = await POST(request({ idempotencyKey }), context);

    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({
      error: code,
      message: "Review and retry.",
    });
  });

  it("rejects cross-origin mutations before authorization", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(
      Response.json({ error: "CROSS_ORIGIN_REQUEST_REJECTED" }, { status: 403 }),
    );

    const response = await POST(request({ idempotencyKey }), context);

    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.requirePermission).not.toHaveBeenCalled();
  });

  it("keeps undo explicit and separate from the offline POST queue", async () => {
    mocks.undoCheckIn.mockResolvedValue({
      id: "checkin_1",
      undoneAt: new Date("2026-07-23T14:10:00.000Z"),
    });
    const response = await DELETE(new Request(
      "https://events.imsda.test/api/events/event_123/attendees/attendee_123/check-in",
      {
        method: "DELETE",
        headers: { origin: "https://events.imsda.test" },
      },
    ), context);

    expect(response.status).toBe(200);
    expect(mocks.undoCheckIn).toHaveBeenCalledWith(
      "event_123",
      "attendee_123",
      "staff_1",
    );
  });
});


describe("the age of a saved check-in", () => {
  const now = new Date("2026-06-02T15:00:00.000Z");
  const year = 365 * 24 * 60 * 60 * 1_000;

  it.each([
    ["ten minutes", 600_000, new Date(now.getTime() - 600_000)],
    ["more than a year, counted as one year", year * 5, new Date(now.getTime() - year)],
  ])("turns %s into the time it was made", async (_label, savedAgoMs, madeAt) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    try {
      expect((await POST(request({ idempotencyKey, savedAgoMs }), context)).status).toBe(200);
      expect(mocks.checkInAttendee.mock.calls[0]![4]).toEqual({ sterlingOverrideReason: undefined, madeAt });
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes no time when none is sent", async () => {
    await POST(request({ idempotencyKey }), context);
    expect(mocks.checkInAttendee.mock.calls[0]![4]).not.toHaveProperty("madeAt");
  });
});
