import { beforeEach, describe, expect, it, vi } from "vitest";

// Per-person and per-event shares of the monthly AI header image allowance. Synthetic data only.
const mocks = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ auditLog: { findMany: mocks.findMany } }) }));
vi.mock("@/modules/audit/audit-service", () => ({
  writeAuditLog: (entry: Record<string, unknown>, client: { auditLog: { create: (args: unknown) => unknown } }) => client.auditLog.create({ data: entry }),
}));

import {
  checkScopeAllowance,
  DEFAULT_PER_EVENT_MONTHLY_IMAGES,
  DEFAULT_PER_USER_MONTHLY_IMAGES,
  evaluateScopeAllowance,
  getScopeLimits,
  reserveScopedImages,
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

describe("shared cap first", () => {
  it("names the shared allowance before a person or event share when the request exceeds what is left of it", () => {
    const result = evaluateScopeAllowance({ requested: 5, userUsed: 8, eventUsed: 12, cap: 20, sharedLeft: 3, limits });
    expect(result).toMatchObject({ ok: false, scope: "shared", left: 3 });
    if (!result.ok) expect(result.message).toMatch(/Only 3 generated images left this month/);
    expect(evaluateScopeAllowance({ requested: 5, userUsed: 8, eventUsed: 0, cap: 20, sharedLeft: 5, limits })).toMatchObject({ scope: "user" });
  });
});

describe("reserveScopedImages", () => {
  // A small in-memory stand-in for the audit table whose transactions run one after another, as the advisory lock does.
  function fakeDatabase() {
    const rows: Array<{ id: string; actorUserId: string; eventId: string; metadata: Record<string, unknown> }> = [];
    let queue: Promise<unknown> = Promise.resolve();
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      auditLog: {
        findMany: vi.fn(async ({ where }: { where: { actorUserId?: string; eventId?: string } }) =>
          rows.filter((row) => (where.actorUserId ? row.actorUserId === where.actorUserId : row.eventId === where.eventId)).map((row) => ({ metadata: row.metadata })),
        ),
        create: vi.fn(async ({ data }: { data: { actorUserId: string; eventId: string; metadata: Record<string, unknown> } }) => {
          const row = { id: `audit_${rows.length + 1}`, ...data };
          await new Promise((resolve) => setTimeout(resolve, 1));
          rows.push(row);
          return row;
        }),
      },
    };
    const client = {
      auditLog: { findMany: mocks.findMany },
      $transaction: (callback: (t: typeof tx) => Promise<unknown>) => {
        const run = queue.then(() => callback(tx));
        queue = run.catch(() => undefined);
        return run;
      },
    };
    return { client, rows };
  }

  it("lets at most the share through when requests arrive at the same moment", async () => {
    const { client, rows } = fakeDatabase();
    vi.resetModules();
    vi.doMock("@/lib/prisma", () => ({ getPrisma: () => client }));
    const fresh = await import("@/modules/image-generation/scope-limits");
    const input = { eventId: "event_1", actorUserId: "user_1", requested: 3, month: "2026-12", cap: 20, metadata: { description: "pine forest" } };
    const results = await Promise.all(Array.from({ length: 6 }, () => fresh.reserveScopedImages(input)));
    const allowed = results.filter((result) => result.ok);
    // The default share is 8 images per person, so two requests of 3 fit and the other four are refused.
    expect(allowed).toHaveLength(2);
    expect(results.filter((result) => !result.ok)).toHaveLength(4);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.metadata.pending === true && row.metadata.generated === 3)).toBe(true);
    vi.doUnmock("@/lib/prisma");
  });

  it("is exported", () => {
    expect(typeof reserveScopedImages).toBe("function");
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
