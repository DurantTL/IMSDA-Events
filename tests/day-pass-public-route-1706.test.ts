import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  attempts: vi.fn(),
  reserve: vi.fn(),
  release: vi.fn(),
  exists: vi.fn(),
  create: vi.fn(),
  count: vi.fn(),
}));

vi.mock("@/modules/public-metrics/record", () => ({ countPublicMetric: mocks.count }));

vi.mock("@/modules/rate-limit/service", () => ({ checkDayPassAttemptRateLimit: mocks.attempts, reserveDayPassPlacedOrder: mocks.reserve }));
vi.mock("@/modules/security/turnstile", () => ({ requireTurnstile: vi.fn(async () => null), TURNSTILE_ACTIONS: { registration: "registration" } }));
vi.mock("@/modules/day-passes/repository", () => {
  class DayPassError extends Error {
    constructor(readonly code: string, message: string, readonly status: number) { super(message); }
  }
  return { DayPassError, createDayPassOrder: mocks.create, dayPassOrderExists: mocks.exists };
});
vi.mock("@/lib/logger", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/logger")>()), logError: vi.fn() }));

import { POST } from "@/app/api/public/events/[eventSlug]/day-passes/route";

const origin = "https://events.example.test";
const body = { clientRequestId: "6f1c8d52-3a47-4b7e-9d0a-5b1c2e3f4a5b", buyerName: "Sam Sample", buyerEmail: "sam@example.test", items: [{ typeId: "t1", quantity: 1 }], website: "" };
const decision = (allowed: boolean) => ({ policy: "p", allowed, limit: 4, remaining: 0, count: 5, windowSeconds: 900, resetAfterSeconds: 300 });
const call = () => POST(new Request(`${origin}/api/public/events/spring/day-passes`, { method: "POST", headers: { "content-type": "application/json", origin, host: "events.example.test" }, body: JSON.stringify(body) }), { params: Promise.resolve({ eventSlug: "spring" }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.attempts.mockResolvedValue({ allowed: true, decisions: [decision(true)] });
  mocks.exists.mockResolvedValue(false);
  mocks.release.mockResolvedValue(undefined);
  mocks.reserve.mockResolvedValue({ outcome: { allowed: true, decisions: [decision(true)] }, release: mocks.release });
  mocks.create.mockResolvedValue({ replayed: false, confirmationCode: "DP-ABC234" });
});

describe("public day pass order route limits (#1706)", () => {
  it("places an order after reserving a slot and keeps the slot", async () => {
    const response = await call();
    expect(response.status).toBe(201);
    expect(mocks.reserve).toHaveBeenCalledTimes(1);
    expect(mocks.release).not.toHaveBeenCalled();
  });

  it("refuses with a wait time when the slot is not granted, and places nothing", async () => {
    mocks.reserve.mockResolvedValue({ outcome: { allowed: false, decisions: [decision(false)] }, release: mocks.release });
    const response = await call();
    expect(response.status).toBe(429);
    expect((await response.json()).message).toContain("about 5 minutes");
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it("answers a retry of an order already placed even when the limit is used up, without reserving", async () => {
    mocks.exists.mockResolvedValue(true);
    mocks.reserve.mockResolvedValue({ outcome: { allowed: false, decisions: [decision(false)] }, release: mocks.release });
    mocks.create.mockResolvedValue({ replayed: true, confirmationCode: "DP-ABC234" });
    const response = await call();
    expect(response.status).toBe(200);
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it("gives the slot back when the order is a replay or fails", async () => {
    mocks.create.mockResolvedValue({ replayed: true, confirmationCode: "DP-ABC234" });
    await call();
    expect(mocks.release).toHaveBeenCalledTimes(1);
    mocks.release.mockClear();
    mocks.create.mockRejectedValue(new Error("boom"));
    expect((await call()).status).toBe(500);
    expect(mocks.release).toHaveBeenCalledTimes(1);
  });

  it("counts a new order once by event, and never a resent or failed one (#111)", async () => {
    await call();
    expect(mocks.count.mock.calls.map(([, metric, dimension]) => [metric, dimension])).toEqual([["REGISTRATION_COMPLETE", "spring"]]);
    mocks.count.mockClear();
    mocks.create.mockResolvedValue({ replayed: true, confirmationCode: "DP-ABC234" });
    await call();
    mocks.create.mockRejectedValue(new Error("boom"));
    await call();
    expect(mocks.count).not.toHaveBeenCalled();
  });

  it("still places the order when the limit store fails", async () => {
    mocks.reserve.mockRejectedValue(new Error("limit store down"));
    const response = await call();
    expect(response.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
});
