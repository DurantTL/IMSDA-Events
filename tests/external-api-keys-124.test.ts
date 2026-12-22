/** #124: scoped outside-API keys. Synthetic data only. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  session: vi.fn(),
  logError: vi.fn(),
  logInfo: vi.fn(),
  buckets: new Map<string, number>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/lib/logger", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/logger")>()),
  logError: mocks.logError,
  logInfo: mocks.logInfo,
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/rate-limit/repository", () => ({
  enforceRateLimitRules: vi.fn(async (rules: Array<{ policy: string; subjectHash: string; limit: number }>) => {
    const decisions = rules.map((rule) => {
      const key = `${rule.policy}:${rule.subjectHash}`;
      const count = (mocks.buckets.get(key) ?? 0) + 1;
      mocks.buckets.set(key, count);
      return { ...rule, count, allowed: count <= rule.limit, remaining: 0, windowSeconds: 60, resetAfterSeconds: 30 };
    });
    return { allowed: decisions.every((entry) => entry.allowed), decisions };
  }),
}));

import { API_KEY_MAX_LIFETIME_DAYS } from "@/modules/external-api/capabilities";
import { apiAuthErrorResponse, authenticateApiRequest } from "@/modules/external-api/authenticate";
import { createApiKey, listApiKeys, revokeApiKey, rotateApiKey } from "@/modules/external-api/repository";
import { createApiKeySchema, rotateApiKeySchema } from "@/modules/external-api/schema";
import { apiKeyMatches, apiKeyPrefix, createApiKeySecret } from "@/modules/external-api/secret";
import { externalApiKeyBudget } from "@/modules/rate-limit/service";
import { GET as listRoute, POST as createRoute } from "@/app/api/admin/api-keys/route";
import { POST as rotateRoute } from "@/app/api/admin/api-keys/[keyId]/rotate/route";
import { POST as revokeRoute } from "@/app/api/admin/api-keys/[keyId]/revoke/route";

type KeyRow = {
  id: string; partnerName: string; prefix: string; secretHash: string; capabilities: string[];
  expiresAt: Date; lastUsedAt: Date | null; revokedAt: Date | null; replacesKeyId: string | null;
  createdAt: Date; eventIds: string[];
};

type KeyFilter = { id: string; revokedAt?: null; expiresAt?: { gt: Date }; OR?: [unknown, { lastUsedAt: { lt: Date } }] };

function fakeDatabase() {
  const keys: KeyRow[] = [];
  const audit: Array<Record<string, unknown>> = [];
  const shape = (row: KeyRow) => ({
    ...row,
    createdBy: { displayName: "Synthetic Admin" },
    replacedBy: keys.find((other) => other.replacesKeyId === row.id) ?? null,
    events: row.eventIds.map((eventId) => ({ eventId, event: { id: eventId, name: `Synthetic ${eventId}` } })),
  });
  // The stored hash is returned only when it is asked for, as Prisma's `select` would.
  const pick = (row: KeyRow, select?: Record<string, unknown>) => {
    const full = shape(row) as Record<string, unknown>;
    return select ? Object.fromEntries(Object.keys(select).map((name) => [name, full[name]])) : full;
  };
  const apiKey = {
    create: vi.fn(async ({ data, select }: { data: Omit<KeyRow, "id" | "eventIds" | "lastUsedAt" | "revokedAt" | "replacesKeyId"> & { replacesKeyId?: string } & { events: { create: Array<{ eventId: string }> } }; select?: Record<string, unknown> }) => {
      const row: KeyRow = {
        id: `key_${keys.length + 1}`,
        lastUsedAt: null,
        revokedAt: null,
        replacesKeyId: null,
        ...data,
        eventIds: data.events.create.map((entry) => entry.eventId),
      };
      keys.push(row);
      return pick(row, select);
    }),
    findUnique: vi.fn(async ({ where, select }: { where: { id?: string; prefix?: string }; select?: Record<string, unknown> }) => {
      const row = keys.find((entry) => (where.id ? entry.id === where.id : entry.prefix === where.prefix));
      return row ? pick(row, select) : null;
    }),
    findMany: vi.fn(async ({ select }: { select?: Record<string, unknown> }) => keys.map((row) => pick(row, select))),
    updateMany: vi.fn(async ({ where, data }: { where: KeyFilter; data: Partial<KeyRow> }) => {
      const matched = keys.filter((row) =>
        row.id === where.id
        && (where.revokedAt === undefined || row.revokedAt === null)
        && (!where.expiresAt || row.expiresAt > where.expiresAt.gt)
        && (!where.OR || row.lastUsedAt === null || row.lastUsedAt < where.OR[1].lastUsedAt.lt));
      matched.forEach((row) => Object.assign(row, data));
      return { count: matched.length };
    }),
  };
  const client = {
    apiKey,
    event: { count: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) => where.id.in.filter((id) => id.startsWith("evt_")).length) },
    auditLog: { create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { audit.push(data); }) },
    $transaction: vi.fn(async (work: (tx: unknown) => unknown) => work(client)),
  };
  return { client, keys, audit };
}

const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2027-03-01T12:00:00.000Z");
const later = (ms: number) => new Date(now.getTime() + ms);
const request = (key?: string) => new Request("https://events.imsda.test/api/v1/x", { headers: key ? { authorization: `Bearer ${key}` } : {} });
const read = { capability: "registrations:read" as const, eventId: "evt_1" };
const input = { partnerName: "Synthetic Partner", eventIds: ["evt_1"], capabilities: ["registrations:read" as const], lifetimeDays: 30 };

let db: ReturnType<typeof fakeDatabase>;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.buckets.clear();
  db = fakeDatabase();
  mocks.getPrisma.mockReturnValue(db.client);
  mocks.session.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
});

describe("key format and storage", () => {
  it("makes a long random key with a non-secret prefix and matches only the exact key", () => {
    const first = createApiKeySecret();
    const second = createApiKeySecret();
    expect(first.key).toMatch(/^evk_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    expect(first.key).not.toBe(second.key);
    expect(apiKeyPrefix(first.key)).toBe(first.prefix);
    expect(first.secretHash).toMatch(/^[0-9a-f]{64}$/);
    expect(apiKeyMatches(first.key, first.secretHash)).toBe(true);
    expect(apiKeyMatches(second.key, first.secretHash)).toBe(false);
    expect(apiKeyMatches(first.key, null)).toBe(false);
    expect(apiKeyPrefix("evk_nope")).toBeNull();
  });

  it("stores only the hash, and never puts the key in the list, the audit log or the logs", async () => {
    const { key } = await createApiKey(input, "admin-1", now);
    expect(JSON.stringify(db.keys)).not.toContain(key);
    const listed = JSON.stringify(await listApiKeys(now));
    expect(listed).not.toContain(key);
    expect(listed).not.toContain(db.keys[0]!.secretHash);
    await authenticateApiRequest(request(`${key.slice(0, -1)}${key.endsWith("A") ? "B" : "A"}`), read, now);
    await authenticateApiRequest(request(key), { ...read, eventId: "evt_2" }, now);
    const written = JSON.stringify([db.audit, mocks.logInfo.mock.calls, mocks.logError.mock.calls]);
    expect(written).not.toContain(key.slice(17));
  });
});

describe("authentication", () => {
  it("lets a key in for its event and capability, and records last use sparingly", async () => {
    const { key } = await createApiKey(input, "admin-1", now);
    const result = await authenticateApiRequest(request(key), read, now);
    expect(result).toMatchObject({ ok: true, credential: { eventId: "evt_1", capability: "registrations:read", partnerName: "Synthetic Partner" } });
    expect(db.keys[0]!.lastUsedAt).toEqual(now);
    await authenticateApiRequest(request(key), read, later(60_000));
    expect(db.keys[0]!.lastUsedAt).toEqual(now);
  });

  it("denies another event and a missing capability", async () => {
    const { key } = await createApiKey(input, "admin-1", now);
    await expect(authenticateApiRequest(request(key), { ...read, eventId: "evt_2" }, now)).resolves.toMatchObject({ ok: false, status: 403 });
    await expect(authenticateApiRequest(request(key), { ...read, eventId: "" }, now)).resolves.toMatchObject({ ok: false, status: 403 });
    await expect(authenticateApiRequest(request(key), { ...read, capability: "checkins:write" }, now)).resolves.toMatchObject({ ok: false, status: 403 });
  });

  it("answers the same way for a missing, unknown, expired or revoked key", async () => {
    const { key, apiKey } = await createApiKey(input, "admin-1", now);
    const denied = { ok: false, status: 401, code: "API_KEY_INVALID" };
    await expect(authenticateApiRequest(request(), read, now)).resolves.toEqual(denied);
    await expect(authenticateApiRequest(request(createApiKeySecret().key), read, now)).resolves.toEqual(denied);
    await expect(authenticateApiRequest(request(key), read, later(30 * DAY - 1))).resolves.toMatchObject({ ok: true });
    await expect(authenticateApiRequest(request(key), read, later(30 * DAY))).resolves.toEqual(denied);
    await revokeApiKey(apiKey.id, "admin-1", now);
    await expect(authenticateApiRequest(request(key), read, now)).resolves.toEqual(denied);
    await expect(revokeApiKey(apiKey.id, "admin-1", now)).rejects.toMatchObject({ status: 409 });
  });

  it("stops at the per-key rate limit, for that key only", async () => {
    const one = await createApiKey(input, "admin-1", now);
    const two = await createApiKey(input, "admin-1", now);
    for (let count = 0; count < externalApiKeyBudget.limit; count += 1) {
      expect((await authenticateApiRequest(request(one.key), read, now)).ok).toBe(true);
    }
    const refused = await authenticateApiRequest(request(one.key), read, now);
    expect(refused).toMatchObject({ ok: false, status: 429, retryAfterSeconds: 30 });
    if (refused.ok) throw new Error("expected a refusal");
    expect(apiAuthErrorResponse(refused).headers.get("Retry-After")).toBe("30");
    expect((await authenticateApiRequest(request(two.key), read, now)).ok).toBe(true);
  });

  it("records only a few refusals in a window however many arrive", async () => {
    for (let count = 0; count < 20; count += 1) await authenticateApiRequest(request(createApiKeySecret().key), read, now);
    expect(db.audit).toHaveLength(3);
    expect(db.audit[0]).toMatchObject({ action: "API_AUTH_FAILED", entityType: "ApiKey" });
  });

  it("refuses when the database cannot be read", async () => {
    const { key } = await createApiKey(input, "admin-1", now);
    db.client.apiKey.findUnique.mockRejectedValueOnce(new Error("down"));
    await expect(authenticateApiRequest(request(key), read, now)).resolves.toMatchObject({ ok: false, status: 503 });
  });
});

describe("lifecycle", () => {
  it("requires events, capabilities and an expiry of at most a year", () => {
    expect(createApiKeySchema.safeParse(input).success).toBe(true);
    expect(createApiKeySchema.safeParse({ ...input, lifetimeDays: API_KEY_MAX_LIFETIME_DAYS }).success).toBe(true);
    for (const bad of [
      { ...input, lifetimeDays: undefined },
      { ...input, lifetimeDays: API_KEY_MAX_LIFETIME_DAYS + 1 },
      { ...input, lifetimeDays: 0 },
      { ...input, eventIds: [] },
      { ...input, capabilities: [] },
      { ...input, capabilities: ["health:read"] },
      { ...input, allEvents: true },
    ]) expect(createApiKeySchema.safeParse(bad).success).toBe(false);
    expect(rotateApiKeySchema.safeParse({ lifetimeDays: 30, overlapHours: 169 }).success).toBe(false);
  });

  it("refuses an event that does not exist", async () => {
    await expect(createApiKey({ ...input, eventIds: ["evt_1", "gone"] }, "admin-1", now)).rejects.toMatchObject({ status: 400 });
    expect(db.keys).toHaveLength(0);
  });

  it("rotates into a new key with the same scope, keeping the old one only for the overlap", async () => {
    const first = await createApiKey(input, "admin-1", now);
    const second = await rotateApiKey(first.apiKey.id, { lifetimeDays: 30, overlapHours: 2 }, "admin-1", now);
    expect(second.apiKey.id).not.toBe(first.apiKey.id);
    expect(second.key).not.toBe(first.key);
    expect(second.apiKey.capabilities).toEqual(first.apiKey.capabilities);
    expect((await authenticateApiRequest(request(first.key), read, later(60 * 60 * 1000))).ok).toBe(true);
    expect((await authenticateApiRequest(request(second.key), read, later(60 * 60 * 1000))).ok).toBe(true);
    expect((await authenticateApiRequest(request(first.key), read, later(2 * 60 * 60 * 1000))).ok).toBe(false);
    await expect(rotateApiKey(first.apiKey.id, { lifetimeDays: 30, overlapHours: 2 }, "admin-1", now)).rejects.toMatchObject({ status: 409 });
  });

  it("never lengthens the old key and will not rotate a dead one", async () => {
    const first = await createApiKey({ ...input, lifetimeDays: 1 }, "admin-1", now);
    await rotateApiKey(first.apiKey.id, { lifetimeDays: 30, overlapHours: 168 }, "admin-1", now);
    expect(db.keys[0]!.expiresAt).toEqual(later(DAY));
    const other = await createApiKey(input, "admin-1", now);
    await revokeApiKey(other.apiKey.id, "admin-1", now);
    await expect(rotateApiKey(other.apiKey.id, { lifetimeDays: 30, overlapHours: 1 }, "admin-1", now)).rejects.toMatchObject({ status: 409 });
  });

  it("audits create, rotate and revoke with who did it", async () => {
    const first = await createApiKey(input, "admin-1", now);
    const second = await rotateApiKey(first.apiKey.id, { lifetimeDays: 30, overlapHours: 0 }, "admin-2", now);
    await revokeApiKey(second.apiKey.id, "admin-3", now);
    expect(db.audit.map((entry) => [entry.action, entry.actorUserId])).toEqual([
      ["API_KEY_CREATED", "admin-1"],
      ["API_KEY_ROTATED", "admin-2"],
      ["API_KEY_REVOKED", "admin-3"],
    ]);
  });
});

describe("admin routes", () => {
  const origin = "http://localhost:3000";
  const post = (path: string, body: unknown, from = origin) =>
    new Request(`${origin}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: from }, body: JSON.stringify(body) });
  const context = { params: Promise.resolve({ keyId: "key_1" }) };

  it.each([
    ["signed out", null],
    ["not a system administrator", { id: "u", globalRole: null }],
  ])("refuses a visitor who is %s, without touching the database", async (_label, user) => {
    mocks.session.mockResolvedValue({ user });
    for (const response of [
      await listRoute(new Request(`${origin}/api/admin/api-keys`)),
      await createRoute(post("/api/admin/api-keys", input)),
      await rotateRoute(post("/api/admin/api-keys/key_1/rotate", { lifetimeDays: 1, overlapHours: 0 }), context),
      await revokeRoute(post("/api/admin/api-keys/key_1/revoke", {}), context),
    ]) expect(response.status).toBe(403);
    expect(mocks.getPrisma).not.toHaveBeenCalled();
  });

  it("refuses another site, and shows the key only in the create answer", async () => {
    expect((await createRoute(post("/api/admin/api-keys", input, "https://evil.test"))).status).toBe(403);
    const created = await createRoute(post("/api/admin/api-keys", input));
    expect(created.status).toBe(201);
    expect(created.headers.get("Cache-Control")).toBe("no-store");
    const { key } = await created.json();
    expect(apiKeyPrefix(key)).not.toBeNull();
    const listed = await listRoute(new Request(`${origin}/api/admin/api-keys`));
    expect(await listed.text()).not.toContain(key);
  });
});
