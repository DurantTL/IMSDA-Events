import { beforeEach, describe, expect, it, vi } from "vitest";

// Per-person and per-event shares of the monthly AI header image allowance. Synthetic data only.
const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ auditLog: { findMany: mocks.findMany } }) }));

import {
  checkScopeAllowance,
  DEFAULT_PER_EVENT_MONTHLY_IMAGES,
  DEFAULT_PER_USER_MONTHLY_IMAGES,
  evaluateScopeAllowance,
  getScopeLimits,
} from "@/modules/image-generation/scope-limits";

const limits = { perUser: 8, perEvent: 12 };

beforeEach(() => vi.clearAllMocks());

describe("getScopeLimits", () => {
  it("uses the defaults and accepts positive whole-number overrides", () => {
    expect(getScopeLimits({})).toEqual({ perUser: DEFAULT_PER_USER_MONTHLY_IMAGES, perEvent: DEFAULT_PER_EVENT_MONTHLY_IMAGES });
    expect(getScopeLimits({ AI_HEADER_PER_USER_MONTHLY_IMAGES: "3", AI_HEADER_PER_EVENT_MONTHLY_IMAGES: "5" })).toEqual({ perUser: 3, perEvent: 5 });
    expect(getScopeLimits({ AI_HEADER_PER_USER_MONTHLY_IMAGES: "0", AI_HEADER_PER_EVENT_MONTHLY_IMAGES: "abc" })).toEqual({
      perUser: DEFAULT_PER_USER_MONTHLY_IMAGES,
      perEvent: DEFAULT_PER_EVENT_MONTHLY_IMAGES,
    });
  });
});

describe("evaluateScopeAllowance", () => {
  it("allows a request inside both shares", () => {
    expect(evaluateScopeAllowance({ requested: 4, userUsed: 4, eventUsed: 8, cap: 20, limits })).toEqual({ ok: true });
  });

  it("stops one editor at their share with a plain message", () => {
    const result = evaluateScopeAllowance({ requested: 2, userUsed: 8, eventUsed: 8, cap: 20, limits });
    expect(result).toMatchObject({ ok: false, scope: "user", left: 0 });
    if (!result.ok) expect(result.message).toMatch(/your share of 8 generated images this month/);
  });

  it("says how many are left when fewer options would fit", () => {
    const result = evaluateScopeAllowance({ requested: 4, userUsed: 6, eventUsed: 0, cap: 20, limits });
    expect(result).toMatchObject({ ok: false, scope: "user", left: 2 });
    if (!result.ok) expect(result.message).toMatch(/2 generated images left/);
  });

  it("stops one event at its share even when the person has room", () => {
    const result = evaluateScopeAllowance({ requested: 2, userUsed: 0, eventUsed: 11, cap: 20, limits });
    expect(result).toMatchObject({ ok: false, scope: "event", left: 1 });
    if (!result.ok) expect(result.message).toMatch(/This event has 1 generated image left/);
  });

  it("never lets a share exceed the shared monthly cap", () => {
    expect(evaluateScopeAllowance({ requested: 3, userUsed: 0, eventUsed: 0, cap: 2, limits })).toMatchObject({ ok: false, scope: "user", limit: 2 });
  });
});

describe("checkScopeAllowance", () => {
  it("counts only this month's generated images for the person and the event", async () => {
    const now = new Date("2026-12-11T12:00:00Z");
    mocks.findMany
      .mockResolvedValueOnce([
        { metadata: { month: "2026-12", generated: 5 } },
        { metadata: { month: "2026-11", generated: 8 } },
        { metadata: null },
      ])
      .mockResolvedValueOnce([{ metadata: { month: "2026-12", generated: 3 } }]);
    const decision = await checkScopeAllowance({ eventId: "event_1", actorUserId: "user_1", requested: 4, month: "2026-12", cap: 20, now });
    expect(decision).toMatchObject({ ok: false, scope: "user", left: 3 });
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ action: "EVENT_HEADER_IMAGES_GENERATED", actorUserId: "user_1" });
    expect(mocks.findMany.mock.calls[1][0].where).toMatchObject({ action: "EVENT_HEADER_IMAGES_GENERATED", eventId: "event_1" });
  });
});
