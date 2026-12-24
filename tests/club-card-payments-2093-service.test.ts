import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 1 (#2093): the connection record and its steps (connect, approve, pause, resume, disconnect,
 * renewal), who may do each, and that no token ever leaves the sealed columns. The database is a small in-memory fake,
 * the payment provider is a stub and no HTTP happens. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const CLUB_A = "club-a";
const CLUB_B = "club-b";

const db = vi.hoisted(() => ({
  connections: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  states: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  failCreate: false,
  sealOk: true,
  features: [] as { organizationId: string; featureKey: string }[],
  audit: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  orgs: {
    "club-a": { id: "club-a", name: "Test Club A", type: "CLUB", isActive: true, clubKind: "PATHFINDER", parentOrganization: { name: "Test Church" } },
    "club-b": { id: "club-b", name: "Test Club B", type: "CLUB", isActive: true, clubKind: "PATHFINDER", parentOrganization: null },
  } as Record<string, Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
}));

function ops(value: unknown, cond: unknown): boolean {
  if (cond && typeof cond === "object" && !(cond instanceof Date)) {
    return Object.entries(cond as Record<string, unknown>).every(([op, arg]) => {
      if (op === "not") return arg === null ? value !== null && value !== undefined : value !== arg;
      if (op === "gt") return value instanceof Date && value > (arg as Date);
      if (op === "lt") return value instanceof Date && value < (arg as Date);
      if (op === "in") return (arg as unknown[]).includes(value);
      return true;
    });
  }
  return (value ?? null) === (cond ?? null);
}

function orgMatches(organizationId: string, cond: Record<string, any>): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  const org = db.orgs[organizationId];
  if (!org) return false;
  if (cond.type !== undefined && org.type !== cond.type) return false;
  if (cond.guestEventId === null && org.guestEventId) return false;
  if (cond.isActive !== undefined && org.isActive !== cond.isActive) return false;
  const some = cond.clubOptionalFeatures?.some;
  if (some && !db.features.some((f) => f.organizationId === organizationId && f.featureKey === some.featureKey)) return false;
  return true;
}

function matches(row: Row, where: Record<string, unknown> = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === "NOT") return !matches(row, cond as Record<string, unknown>);
    return key === "organization" ? orgMatches(row.organizationId, cond as Record<string, any>) : ops(row[key], cond); // eslint-disable-line @typescript-eslint/no-explicit-any
  });
}

function pick(row: Row, select?: Record<string, unknown>): Row {
  if (!select) return { ...row };
  const out: Row = {};
  for (const [key, on] of Object.entries(select)) {
    if (key === "organization") {
      const org = db.orgs[row.organizationId]!;
      out.organization = { name: org.name, parentOrganization: org.parentOrganization };
    } else if (on) out[key] = row[key];
  }
  return out;
}

function table(rows: Row[], uniqueLive = false) {
  return {
    findFirst: async ({ where, select }: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const row = rows.find((r) => matches(r, where));
      return row ? pick(row, select) : null;
    },
    findUnique: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const row = rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
      return row ? pick(row, select) : null;
    },
    findMany: async ({ where, select, take }: { where?: Record<string, unknown>; select?: Record<string, unknown>; take?: number }) =>
      rows.filter((r) => matches(r, where)).slice(0, take ?? 1000).map((r) => pick(r, select)),
    create: async ({ data }: { data: Row }) => {
      if (uniqueLive && db.failCreate) throw new Error("synthetic database failure");
      if (uniqueLive && data.status !== "DISCONNECTED" && rows.some((r) => r.organizationId === data.organizationId && r.status !== "DISCONNECTED")) {
        throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
      }
      const row = { createdAt: new Date(), revokeOutcome: null, approvedAt: null, pausedAt: null, disconnectedAt: null, ...data };
      rows.push(row);
      return { ...row };
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
      const hits = rows.filter((r) => matches(r, where));
      for (const r of hits) Object.assign(r, data);
      return { count: hits.length };
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
      const row = rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v))!;
      Object.assign(row, data);
      return { ...row };
    },
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const keep = rows.filter((r) => !matches(r, where));
      const count = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { count };
    },
  };
}

const client = {
  clubPaymentConnection: table(db.connections, true),
  clubPaymentOAuthState: table(db.states),
  clubAutopay: { findMany: async () => [] }, // #2366: disconnecting also stops automatic charges; none here.
  organization: { findUnique: async ({ where, select }: { where: { id: string }; select?: Record<string, unknown> }) => (db.orgs[where.id] ? pick(db.orgs[where.id]!, select) : null) },
  clubOptionalFeature: {
    findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string; featureKey: string } } }) =>
      db.features.find((f) => f.organizationId === where.organizationId_featureKey.organizationId && f.featureKey === where.organizationId_featureKey.featureKey) ? { id: "f" } : null,
  },
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(client),
};

const stub = vi.hoisted(() => ({
  configured: true,
  completeConnection: vi.fn(),
  renew: vi.fn(),
  revoke: vi.fn(),
}));
const adapter = {
  provider: "SQUARE" as const,
  isConfigured: () => stub.configured,
  authorizeUrl: (state: string) => `https://square.test/oauth2/authorize?state=${state}`,
  completeConnection: stub.completeConnection,
  renew: stub.renew,
  revoke: stub.revoke,
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-card-payment-tests" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { db.audit.push(entry); return entry; } }));
vi.mock("@/modules/club-payments/token-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/club-payments/token-store")>()),
  sealingAvailable: () => db.sealOk,
}));
vi.mock("@/modules/club-payments/adapters", () => ({ getClubPaymentAdapter: (provider: string) => (provider === "SQUARE" ? adapter : null) }));

import { listConnectionsForStaff, canClubTakeCardPayments, changeClubPaymentConnection, ClubPaymentError, completeClubPaymentConnection, getLiveConnection, renewDueClubPaymentTokens, startClubPaymentConnection } from "@/modules/club-payments/repository";
import { openAccessToken, openRefreshToken } from "@/modules/club-payments/token-store";
import { loadClubCardPaymentsPage } from "@/modules/club-payments/page-data";
import { ClubPaymentProviderError } from "@/modules/club-payments/provider";

const NOW = new Date("2026-12-03T15:00:00Z");
const director = { accountId: "acct-director" };
const deputy = { accountId: "acct-deputy" };
const staff = { userId: "user-staff" };
const SECRETS = ["access-token-synthetic-1", "refresh-token-synthetic-1", "access-token-synthetic-2", "refresh-token-synthetic-2", "one-time-code-synthetic"];

const details = {
  accessToken: "access-token-synthetic-1",
  refreshToken: "refresh-token-synthetic-1",
  expiresAt: new Date("2027-01-02T00:00:00Z"),
  accountId: "MERCHANT-SYNTHETIC",
  locationId: "LOCATION-SYNTHETIC",
  businessName: "Test Church",
};

function stateFrom(url: string) {
  return new URL(url).searchParams.get("state")!;
}

async function connect(actor = director, club = CLUB_A) {
  const { redirectUrl } = await startClubPaymentConnection(club, "SQUARE", actor, { now: NOW });
  return completeClubPaymentConnection({ state: stateFrom(redirectUrl), code: "one-time-code-synthetic", actor, organizationId: club }, { now: NOW });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db.connections.length = 0;
  db.states.length = 0;
  db.audit.length = 0;
  db.failCreate = false;
  db.sealOk = true;
  db.features.length = 0;
  db.features.push({ organizationId: CLUB_A, featureKey: "card-payments" });
  stub.configured = true;
  stub.completeConnection.mockResolvedValue({ ...details });
  stub.revoke.mockResolvedValue("REVOKED");
});

function noSecretsIn(value: unknown) {
  const text = JSON.stringify(value);
  for (const secret of SECRETS) expect(text, `found ${secret}`).not.toContain(secret);
}

describe("starting a connection", () => {
  it("stores only a hash of the state, bound to the club, person and provider, good for ten minutes", async () => {
    const { redirectUrl } = await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW });
    const state = stateFrom(redirectUrl);
    expect(state.length).toBeGreaterThan(30);
    expect(JSON.stringify(db.states)).not.toContain(state);
    expect(db.states[0]).toMatchObject({ organizationId: CLUB_A, provider: "SQUARE", accountId: "acct-director", userId: null });
    expect(db.states[0]!.stateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(db.states[0]!.expiresAt).toEqual(new Date(NOW.getTime() + 10 * 60_000));
  });

  it("says plainly when the site has no Square app settings, and when the club already has a connection", async () => {
    stub.configured = false;
    await expect(startClubPaymentConnection(CLUB_A, "SQUARE", director)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    stub.configured = true;
    await expect(startClubPaymentConnection(CLUB_A, "STRIPE", director)).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
    await connect();
    await expect(startClubPaymentConnection(CLUB_A, "SQUARE", director)).rejects.toMatchObject({ code: "ALREADY_CONNECTED" });
  });
});

describe("finishing a connection", () => {
  it("creates a pending connection with sealed tokens and an audit entry that holds no secret", async () => {
    await expect(connect()).resolves.toEqual({ outcome: "connected", organizationId: CLUB_A });
    expect(db.connections).toHaveLength(1);
    const row = db.connections[0]!;
    expect(row).toMatchObject({ organizationId: CLUB_A, provider: "SQUARE", status: "PENDING_APPROVAL", providerAccountId: "MERCHANT-SYNTHETIC", providerLocationId: "LOCATION-SYNTHETIC", businessName: "Test Church", connectedByAccountId: "acct-director" });
    expect(row.sealedAccessToken).not.toContain("access-token-synthetic-1");
    expect(row.sealedRefreshToken).not.toContain("refresh-token-synthetic-1");
    // Each token is sealed for its own row: they open only with that row's id.
    expect(openAccessToken(row.id, row.sealedAccessToken)).toBe("access-token-synthetic-1");
    expect(openRefreshToken(row.id, row.sealedRefreshToken)).toBe("refresh-token-synthetic-1");
    expect(() => openAccessToken("another-row", row.sealedAccessToken)).toThrow();
    expect(db.audit).toHaveLength(1);
    expect(db.audit[0]).toMatchObject({ action: "CLUB_PAYMENT_CONNECTED", entityType: "ClubPaymentConnection", entityId: row.id });
    noSecretsIn(db.audit);
    // Pending cannot take payments.
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(false);
  });

  it("rejects a replayed state, and spends it on first use", async () => {
    const { redirectUrl } = await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW });
    const state = stateFrom(redirectUrl);
    const input = { state, code: "one-time-code-synthetic", actor: director, organizationId: CLUB_A };
    await expect(completeClubPaymentConnection(input, { now: NOW })).resolves.toMatchObject({ outcome: "connected" });
    await expect(completeClubPaymentConnection(input, { now: NOW })).resolves.toMatchObject({ outcome: "expired" });
    expect(stub.completeConnection).toHaveBeenCalledTimes(1);
    expect(db.connections).toHaveLength(1);
  });

  it("gives a missing PayPal permission its own result, apart from a cancelled sign-in", async () => {
    const { redirectUrl } = await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW });
    const refusing = { ...adapter, completeConnection: vi.fn().mockRejectedValue(new ClubPaymentProviderError("REJECTED", "synthetic", "PERMISSION_MISSING")) };
    await expect(completeClubPaymentConnection({ state: stateFrom(redirectUrl), code: "c", actor: director, organizationId: CLUB_A }, { now: NOW, adapter: refusing })).resolves.toMatchObject({ outcome: "permission-missing" });
  });

  it("rejects an expired state, an unknown state, a wrong club and a wrong person without connecting anything", async () => {
    const start = async () => stateFrom((await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW })).redirectUrl);
    const later = new Date(NOW.getTime() + 11 * 60_000);
    const expired = await start();
    await expect(completeClubPaymentConnection({ state: expired, code: "c", actor: director, organizationId: CLUB_A }, { now: later })).resolves.toMatchObject({ outcome: "expired" });
    await expect(completeClubPaymentConnection({ state: "not-a-state", code: "c", actor: director, organizationId: CLUB_A }, { now: NOW })).resolves.toMatchObject({ outcome: "expired" });
    const forWrongClub = await start();
    await expect(completeClubPaymentConnection({ state: forWrongClub, code: "c", actor: director, organizationId: CLUB_B }, { now: NOW })).resolves.toMatchObject({ outcome: "expired" });
    // The wrong attempt spent it: the right person at the right club cannot reuse it either.
    await expect(completeClubPaymentConnection({ state: forWrongClub, code: "c", actor: director, organizationId: CLUB_A }, { now: NOW })).resolves.toMatchObject({ outcome: "expired" });
    const forDirector = await start();
    await expect(completeClubPaymentConnection({ state: forDirector, code: "c", actor: deputy, organizationId: CLUB_A }, { now: NOW })).resolves.toMatchObject({ outcome: "expired" });
    await expect(completeClubPaymentConnection({ state: forDirector, code: "c", actor: staff, organizationId: CLUB_A }, { now: NOW })).resolves.toMatchObject({ outcome: "expired" });
    expect(stub.completeConnection).not.toHaveBeenCalled();
    expect(db.connections).toHaveLength(0);
  });

  it("ends in a plain failure, with nothing stored, when the provider refuses the code", async () => {
    stub.completeConnection.mockRejectedValue(new ClubPaymentProviderError("REJECTED", "Square did not accept the request."));
    await expect(connect()).resolves.toMatchObject({ outcome: "failed" });
    expect(db.connections).toHaveLength(0);
  });

  it("hands the new access back when two connections finish at once, keeping the first", async () => {
    const { redirectUrl } = await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW });
    db.connections.push({ id: "existing", organizationId: CLUB_A, status: "APPROVED", provider: "SQUARE", createdAt: NOW });
    const result = await completeClubPaymentConnection({ state: stateFrom(redirectUrl), code: "c", actor: director, organizationId: CLUB_A }, { now: NOW });
    expect(result.outcome).toBe("failed");
    expect(stub.revoke).toHaveBeenCalledWith("access-token-synthetic-1", { onlyThisToken: true });
    expect(db.connections).toHaveLength(1);
  });

  it("gives the new access back, and rethrows, when saving fails for any other reason", async () => {
    const { redirectUrl } = await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW });
    db.failCreate = true;
    await expect(completeClubPaymentConnection({ state: stateFrom(redirectUrl), code: "c", actor: director, organizationId: CLUB_A }, { now: NOW })).rejects.toThrow("synthetic database failure");
    // The token was never stored, so only it is revoked, without a lookup that could fail too.
    expect(stub.revoke).toHaveBeenCalledWith("access-token-synthetic-1", { onlyThisToken: true });
    expect(db.connections).toHaveLength(0);
    // With another club on the same account, still only this token is revoked.
    db.failCreate = false;
    await connect(director, CLUB_B);
    stub.revoke.mockClear();
    const second = await startClubPaymentConnection(CLUB_A, "SQUARE", director, { now: NOW });
    db.failCreate = true;
    await expect(completeClubPaymentConnection({ state: stateFrom(second.redirectUrl), code: "c", actor: director, organizationId: CLUB_A }, { now: NOW })).rejects.toThrow();
    expect(stub.revoke).toHaveBeenCalledWith("access-token-synthetic-1", { onlyThisToken: true });
  });

  it("Stripe: ends the account's link when saving fails, unless another club uses the account", async () => {
    const stripeAdapter = { ...adapter, provider: "STRIPE" as const };
    const stripeDetails = { ...details, accountId: "acct_synthStripe", locationId: "acct_synthStripe" };
    const attempt = async (club: string) => {
      const { redirectUrl } = await startClubPaymentConnection(club, "STRIPE", director, { adapter: stripeAdapter, now: NOW });
      stub.completeConnection.mockResolvedValue({ ...stripeDetails });
      db.failCreate = true;
      await expect(completeClubPaymentConnection({ state: stateFrom(redirectUrl), code: "c", actor: director, organizationId: club, provider: "STRIPE" }, { adapter: stripeAdapter, now: NOW })).rejects.toThrow("synthetic database failure");
      db.failCreate = false;
    };
    await attempt(CLUB_A);
    expect(stub.revoke).toHaveBeenLastCalledWith("access-token-synthetic-1", { onlyThisToken: false, accountId: "acct_synthStripe" });
    // Another club already uses the same account: only this club's stored token is dropped, the link stays.
    db.connections.push({ id: "other", organizationId: CLUB_B, provider: "STRIPE", status: "APPROVED", providerAccountId: "acct_synthStripe", createdAt: new Date() });
    stub.revoke.mockClear();
    await attempt(CLUB_A);
    expect(stub.revoke).toHaveBeenLastCalledWith("access-token-synthetic-1", { onlyThisToken: true, accountId: "acct_synthStripe" });
  });

  it("does not start a connection while stored values are locked", async () => {
    db.sealOk = false;
    await expect(startClubPaymentConnection(CLUB_A, "SQUARE", director)).rejects.toMatchObject({ code: "DATA_KEY_UNAVAILABLE" });
    expect(db.states).toHaveLength(0);
  });
});

describe("the approval gate", () => {
  it("takes payments only once approved, and pause, resume and disconnect take effect on the very next check", async () => {
    await connect();
    const id = db.connections[0]!.id;
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(false);
    await changeClubPaymentConnection(id, "approve", staff, { now: NOW });
    expect(db.connections[0]).toMatchObject({ status: "APPROVED", approvedByUserId: "user-staff" });
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(true);
    await changeClubPaymentConnection(id, "pause", staff, { now: NOW });
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(false);
    await changeClubPaymentConnection(id, "resume", staff, { now: NOW });
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(true);
    await changeClubPaymentConnection(id, "disconnect", staff, { now: NOW, adapter });
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(false);
    expect(db.audit.map((entry) => entry.action)).toEqual([
      "CLUB_PAYMENT_CONNECTED", "CLUB_PAYMENT_APPROVE", "CLUB_PAYMENT_PAUSE", "CLUB_PAYMENT_RESUME", "CLUB_PAYMENT_DISCONNECT", "CLUB_PAYMENT_ACCESS_REVOKED",
    ]);
    noSecretsIn(db.audit);
  });

  it("stops at once when the club switches the feature off, and for a club with no connection", async () => {
    await connect();
    await changeClubPaymentConnection(db.connections[0]!.id, "approve", staff, { now: NOW });
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(true);
    db.features.length = 0;
    expect(await canClubTakeCardPayments(CLUB_A)).toBe(false);
    expect(await canClubTakeCardPayments(CLUB_B)).toBe(false);
  });

  it("refuses an action from the wrong status", async () => {
    await connect();
    const id = db.connections[0]!.id;
    await expect(changeClubPaymentConnection(id, "pause", staff)).rejects.toMatchObject({ code: "WRONG_STATE" });
    await expect(changeClubPaymentConnection(id, "resume", staff)).rejects.toMatchObject({ code: "WRONG_STATE" });
    await changeClubPaymentConnection(id, "approve", staff, { now: NOW });
    await expect(changeClubPaymentConnection(id, "approve", staff)).rejects.toMatchObject({ code: "WRONG_STATE" });
    await expect(changeClubPaymentConnection("missing", "approve", staff)).rejects.toBeInstanceOf(ClubPaymentError);
  });

  it("keeps a club's own disconnect to that club's own connection", async () => {
    await connect();
    await expect(changeClubPaymentConnection(db.connections[0]!.id, "disconnect", director, { organizationId: CLUB_B, adapter })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.connections[0]!.status).toBe("PENDING_APPROVAL");
  });
});

describe("disconnecting", () => {
  it("wipes the stored tokens, revokes with the provider and records it", async () => {
    await connect();
    const id = db.connections[0]!.id;
    const view = await changeClubPaymentConnection(id, "disconnect", director, { now: NOW, organizationId: CLUB_A, adapter });
    expect(stub.revoke).toHaveBeenCalledWith("access-token-synthetic-1", { onlyThisToken: false });
    expect(db.connections[0]).toMatchObject({ status: "DISCONNECTED", sealedAccessToken: null, sealedRefreshToken: null, tokenExpiresAt: null, revokeOutcome: "REVOKED", disconnectedByAccountId: "acct-director" });
    expect(view.status).toBe("DISCONNECTED");
    noSecretsIn(view);
    // The club can connect again once disconnected.
    await expect(connect()).resolves.toMatchObject({ outcome: "connected" });
    expect(db.connections.filter((row) => row.status !== "DISCONNECTED")).toHaveLength(1);
  });

  it("revokes only this club's token when another club shares the same account", async () => {
    await connect(director, CLUB_B);
    await connect(director, CLUB_A);
    const mine = db.connections.find((row) => row.organizationId === CLUB_A)!;
    await changeClubPaymentConnection(mine.id, "disconnect", director, { now: NOW, organizationId: CLUB_A, adapter });
    expect(stub.revoke).toHaveBeenCalledWith("access-token-synthetic-1", { onlyThisToken: true });
    // The other club is now alone on the account: its disconnect revokes the whole authorization.
    stub.revoke.mockClear();
    const other = db.connections.find((row) => row.organizationId === CLUB_B)!;
    await changeClubPaymentConnection(other.id, "disconnect", director, { now: NOW, adapter });
    expect(stub.revoke).toHaveBeenCalledWith("access-token-synthetic-1", { onlyThisToken: false });
  });

  it("still disconnects, and says so in the audit trail, when the provider cannot be reached", async () => {
    await connect();
    stub.revoke.mockResolvedValue("FAILED");
    await changeClubPaymentConnection(db.connections[0]!.id, "disconnect", staff, { now: NOW, adapter });
    expect(db.connections[0]).toMatchObject({ status: "DISCONNECTED", sealedAccessToken: null, revokeOutcome: "FAILED" });
    expect(db.audit.at(-1)).toMatchObject({ action: "CLUB_PAYMENT_ACCESS_REVOKE_NOT_CONFIRMED" });
    noSecretsIn(db.audit);
  });

  it("survives the provider throwing", async () => {
    await connect();
    stub.revoke.mockRejectedValue(new Error("access-token-synthetic-1 leaked in a message"));
    await changeClubPaymentConnection(db.connections[0]!.id, "disconnect", staff, { now: NOW, adapter });
    expect(db.connections[0]).toMatchObject({ status: "DISCONNECTED", revokeOutcome: "FAILED" });
    noSecretsIn(db.audit);
  });
});

describe("what leaves the repository", () => {
  it("never carries a token, for the club view or the conference list", async () => {
    await connect();
    const live = await getLiveConnection(CLUB_A);
    expect(live).toMatchObject({ provider: "SQUARE", status: "PENDING_APPROVAL", businessName: "Test Church" });
    const list = await listConnectionsForStaff();
    expect(list.active[0]).toMatchObject({ clubName: "Test Club A", sponsoringChurch: "Test Church", status: "PENDING_APPROVAL" });
    for (const value of [live, list]) {
      noSecretsIn(value);
      expect(JSON.stringify(value)).not.toMatch(/sealed|MERCHANT-SYNTHETIC|LOCATION-SYNTHETIC/);
    }
  });

  it("loads the club page only for a leader of a club that turned the feature on", async () => {
    const leader = { editProfile: true };
    await expect(loadClubCardPaymentsPage(CLUB_A, { editProfile: false })).resolves.toBeNull();
    await expect(loadClubCardPaymentsPage(CLUB_B, leader)).resolves.toBeNull();
    const page = await loadClubCardPaymentsPage(CLUB_A, leader);
    expect(page).toMatchObject({ state: "NOT_CONNECTED", businessName: null });
    await connect();
    const connected = await loadClubCardPaymentsPage(CLUB_A, leader);
    expect(connected).toMatchObject({ state: "WAITING", businessName: "Test Church" });
    noSecretsIn(connected);
    // Feature off with a live connection: the page stays, for status and Disconnect only.
    db.features.length = 0;
    await expect(loadClubCardPaymentsPage(CLUB_A, leader)).resolves.toMatchObject({ featureOn: false, state: "WAITING" });
    await changeClubPaymentConnection(db.connections[0]!.id, "disconnect", director, { now: NOW, adapter });
    await expect(loadClubCardPaymentsPage(CLUB_A, leader)).resolves.toBeNull();
  });
});

describe("renewing tokens", () => {
  async function seed(expiresAt: Date, status: "APPROVED" | "DISCONNECTED" = "APPROVED") {
    await connect();
    const row = db.connections[0]!;
    row.status = status;
    row.tokenExpiresAt = expiresAt;
    return row;
  }

  it("renews a token with under seven days left, sealing the new tokens, and leaves a fresh one alone", async () => {
    stub.renew.mockResolvedValue({ accessToken: "access-token-synthetic-2", refreshToken: "refresh-token-synthetic-2", expiresAt: new Date("2027-02-01T00:00:00Z") });
    const row = await seed(new Date("2026-12-05T00:00:00Z"));
    await expect(renewDueClubPaymentTokens({ now: NOW, adapterFor: () => adapter })).resolves.toEqual({ checked: 1, renewed: 1, failed: 0 });
    expect(stub.renew).toHaveBeenCalledWith("refresh-token-synthetic-1");
    expect(openAccessToken(row.id, row.sealedAccessToken)).toBe("access-token-synthetic-2");
    expect(openRefreshToken(row.id, row.sealedRefreshToken)).toBe("refresh-token-synthetic-2");
    expect(row.tokenExpiresAt).toEqual(new Date("2027-02-01T00:00:00Z"));
    // Now well in the future: the next sweep does nothing.
    await expect(renewDueClubPaymentTokens({ now: NOW, adapterFor: () => adapter })).resolves.toEqual({ checked: 0, renewed: 0, failed: 0 });
  });

  it("counts a refused renewal and leaves the connection as it was", async () => {
    stub.renew.mockRejectedValue(new ClubPaymentProviderError("REJECTED", "Square did not accept the request."));
    const row = await seed(new Date("2026-12-05T00:00:00Z"));
    const before = row.sealedAccessToken;
    await expect(renewDueClubPaymentTokens({ now: NOW, adapterFor: () => adapter })).resolves.toEqual({ checked: 1, renewed: 0, failed: 1 });
    expect(row.sealedAccessToken).toBe(before);
    expect(row.status).toBe("APPROVED");
  });

  it("stops starting renewals once its time budget is used", async () => {
    stub.renew.mockResolvedValue({ accessToken: "access-token-synthetic-2", refreshToken: "refresh-token-synthetic-2", expiresAt: new Date("2027-02-01T00:00:00Z") });
    await seed(new Date("2026-12-05T00:00:00Z"));
    let t = 0;
    const clock = () => { t += 40_000; return t; };
    await expect(renewDueClubPaymentTokens({ now: NOW, adapterFor: () => adapter, budgetMs: 30_000, clock })).resolves.toEqual({ checked: 0, renewed: 0, failed: 0 });
    expect(stub.renew).not.toHaveBeenCalled();
  });

  it("never touches a disconnected connection", async () => {
    await seed(new Date("2026-12-05T00:00:00Z"), "DISCONNECTED");
    await expect(renewDueClubPaymentTokens({ now: NOW, adapterFor: () => adapter })).resolves.toEqual({ checked: 0, renewed: 0, failed: 0 });
    expect(stub.renew).not.toHaveBeenCalled();
  });

  it("does not overwrite a connection that was disconnected while the renewal was in flight", async () => {
    const row = await seed(new Date("2026-12-05T00:00:00Z"));
    stub.renew.mockImplementation(async () => {
      Object.assign(row, { status: "DISCONNECTED", sealedAccessToken: null, sealedRefreshToken: null });
      return { accessToken: "access-token-synthetic-2", refreshToken: "refresh-token-synthetic-2", expiresAt: new Date("2027-02-01T00:00:00Z") };
    });
    await expect(renewDueClubPaymentTokens({ now: NOW, adapterFor: () => adapter })).resolves.toEqual({ checked: 1, renewed: 0, failed: 0 });
    expect(row.sealedAccessToken).toBeNull();
  });
});
