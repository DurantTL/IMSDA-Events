import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 2 (#2094): the pay page's view, the pay route's rules and the signed webhook, with two connected
 * clubs so a payment for one can be tried against the other. The database is a small in-memory fake and the payment company
 * is a stub: no HTTP happens. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  orgs: {} as Record<string, Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  features: [] as { organizationId: string; featureKey: string }[],
  connections: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  charges: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  attempts: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  events: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  outbox: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  audit: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  seq: 0,
}));

const nextId = (prefix: string) => `${prefix}-${++db.seq}`;

function cond(value: unknown, test: unknown): boolean {
  if (test && typeof test === "object" && !(test instanceof Date)) {
    return Object.entries(test as Record<string, unknown>).every(([op, arg]) => {
      if (op === "not") return arg === null ? value !== null && value !== undefined : value !== arg;
      if (op === "lt") return value instanceof Date && arg instanceof Date && value.getTime() < arg.getTime();
      return true;
    });
  }
  return (value ?? null) === (test ?? null);
}
const matches = (row: Row, where: Record<string, unknown> = {}) => Object.entries(where).every(([key, test]) => key === "organization" || cond(row[key], test));

function pick(row: Row, select?: Record<string, any>): Row { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!select) return { ...row };
  const out: Row = {};
  for (const [key, on] of Object.entries(select)) {
    if (key === "organization") out.organization = pick(db.orgs[row.organizationId]!, on === true ? undefined : on.select);
    else if (key === "connection") out.connection = pick(db.connections.find((c) => c.id === row.connectionId)!, on.select);
    else if (key === "cardAttempts") {
      let list = db.attempts.filter((a) => a.chargeId === row.id && matches(a, on.where));
      if (on.orderBy) list = [...list].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
      out.cardAttempts = list.slice(0, on.take ?? 1000).map((a) => pick(a, on.select));
    } else if (on) out[key] = row[key];
  }
  return out;
}

function assign(row: Row, data: Row) {
  for (const [key, value] of Object.entries(data)) {
    row[key] = value && typeof value === "object" && "increment" in value ? (row[key] ?? 0) + (value as { increment: number }).increment : value;
  }
}

function table(rows: Row[], options: { unique?: string[]; defaults?: () => Row } = {}) {
  const find = (where: Record<string, unknown>) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
  return {
    findFirst: async ({ where, select }: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const row = rows.find((r) => matches(r, where));
      return row ? pick(row, select) : null;
    },
    findUnique: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const row = find(where);
      return row ? pick(row, select) : null;
    },
    create: async ({ data }: { data: Row }) => {
      for (const key of options.unique ?? []) {
        if (data[key] != null && rows.some((r) => r[key] === data[key])) throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
      }
      const row = { id: nextId("row"), createdAt: new Date(), ...options.defaults?.(), ...data };
      rows.push(row);
      return { ...row };
    },
    createMany: async ({ data }: { data: Row[] }) => {
      let count = 0;
      for (const item of data) {
        if (options.unique?.some((key) => rows.some((r) => r[key] === item[key]))) continue;
        rows.push({ id: nextId("row"), createdAt: new Date(), ...item });
        count += 1;
      }
      return { count };
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
      const row = find(where)!;
      assign(row, data);
      return { ...row };
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
      const hits = rows.filter((r) => matches(r, where));
      for (const r of hits) assign(r, data);
      return { count: hits.length };
    },
    findMany: async ({ where, select, take }: { where?: Record<string, unknown>; select?: Record<string, unknown>; take?: number }) =>
      rows.filter((r) => matches(r, where)).slice(0, take ?? 1000).map((r) => pick(r, select)),
    count: async ({ where }: { where?: Record<string, unknown> }) => rows.filter((r) => matches(r, where)).length,
  };
}

const client = {
  clubCharge: table(db.charges, { unique: ["payTokenHash"] }),
  clubCardPaymentAttempt: table(db.attempts, { unique: ["clientIdempotencyKey", "providerIdempotencyKey", "activeChargeKey", "providerPaymentId"], defaults: () => ({ status: "PROCESSING", providerPaymentId: null, activeChargeKey: null, surchargeCents: 0, currency: "USD", requestCount: 1 }) }),
  clubCardWebhookEvent: table(db.events, { unique: ["providerEventId"] }),
  clubPaymentConnection: table(db.connections),
  messageOutbox: table(db.outbox),
  organization: {
    count: async ({ where }: { where: { id: string } }) => (db.orgs[where.id]?.isActive ? 1 : 0),
    findUnique: async ({ where }: { where: { id: string } }) => db.orgs[where.id] ?? null,
  },
  clubOptionalFeature: {
    findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string; featureKey: string } } }) =>
      db.features.some((f) => f.organizationId === where.organizationId_featureKey.organizationId && f.featureKey === where.organizationId_featureKey.featureKey) ? { id: "f" } : null,
  },
  $queryRaw: async () => [],
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(client),
};

const config = vi.hoisted(() => ({ oauthConfigured: true, webhookConfigured: true }));
const processor = vi.hoisted(() => ({ createPayment: vi.fn(), getPayment: vi.fn() }));
const alerts = vi.hoisted(() => ({ review: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-card-payment-tests", APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { db.audit.push(entry); return entry; } }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Events", defaultSenderName: "Events" }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/club-payments/card-adapter", () => ({ getClubCardProcessor: () => processor }));
vi.mock("@/modules/club-payments/charge-alerts", () => ({ alertClubPaymentNeedsReview: alerts.review }));
vi.mock("@/modules/club-payments/square-oauth-config", () => ({
  getSquareOAuthConfiguration: () => ({ configured: config.oauthConfigured, environment: "sandbox", apiUrl: "https://connect.squareupsandbox.com", apiVersion: "2026-07-15", applicationId: "sandbox-sq0idb-synthetic", applicationSecret: "x", redirectUri: "x" }),
}));
vi.mock("@/modules/club-payments/square-club-webhook-config", () => ({
  getSquareClubWebhookConfiguration: () => ({ configured: config.webhookConfigured, signatureKey: "k", notificationUrl: "https://events.example.test/api/webhooks/square-club" }),
}));

import { hashOpaqueToken } from "@/modules/access/tokens";
import { loadPublicClubCharge, startClubCardPayment } from "@/modules/club-payments/charge-checkout";
import { parseClubWebhook } from "@/modules/club-payments/charge-domain";
import { ClubChargeError } from "@/modules/club-payments/charge-repository";
import { processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { sealAccessToken } from "@/modules/club-payments/token-store";
import { SquareAdapterError } from "@/modules/payments/square-http";

const NOW = new Date("2026-12-03T15:00:00Z");
const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);
const KEY_1 = "11111111-1111-4111-8111-111111111111";
const KEY_2 = "22222222-2222-4222-8222-222222222222";
const ACCESS = { A: "club-a-access-token-synthetic", B: "club-b-access-token-synthetic" } as const;

function seedClub(id: "A" | "B") {
  const orgId = `club-${id.toLowerCase()}`;
  db.orgs[orgId] = { id: orgId, name: `Test Club ${id}`, type: "CLUB", isActive: true };
  db.features.push({ organizationId: orgId, featureKey: "card-payments" });
  db.connections.push({
    id: `conn-${id}`,
    organizationId: orgId,
    provider: "SQUARE",
    status: "APPROVED",
    providerAccountId: `MERCHANT-${id}`,
    providerLocationId: `LOCATION-${id}`,
    sealedAccessToken: sealAccessToken(`conn-${id}`, ACCESS[id]),
  });
  db.charges.push({
    id: `charge-${id}`,
    organizationId: orgId,
    description: `Camporee fee ${id}`,
    amountCents: 2500,
    payerPaysCardFee: true,
    status: "OPEN",
    payTokenHash: hashOpaqueToken(id === "A" ? TOKEN_A : TOKEN_B),
    createdAt: NOW,
  });
}

const pay = (token: string, requestKey = KEY_1, extra: Record<string, unknown> = {}) =>
  startClubCardPayment(token, { sourceId: "cnon:synthetic-card-nonce", requestKey, payerEmail: "payer@example.test", ...extra } as never, { processor, now: NOW });

function squareResult(amountCents = 2606, status = "APPROVED", id = "pay-1") {
  return { id, status, amountCents, currency: "USD", locationId: "LOCATION-A", referenceId: db.attempts[0]?.id ?? null };
}

function webhook(input: { eventId?: string; merchant?: string; attemptId: string; status?: string; amountCents?: number; paymentId?: string; location?: string }) {
  return parseClubWebhook({
    event_id: input.eventId ?? "evt-1",
    type: "payment.updated",
    merchant_id: input.merchant ?? "MERCHANT-A",
    created_at: "2026-12-03T15:00:05Z",
    data: { object: { payment: { id: input.paymentId ?? "pay-1", status: input.status ?? "COMPLETED", amount_money: { amount: input.amountCents ?? 2606, currency: "USD" }, location_id: input.location ?? "LOCATION-A", reference_id: input.attemptId } } },
  });
}

const apply = (event: ReturnType<typeof webhook>) => processClubCardWebhook(event, "hash", NOW);
const attemptFor = (chargeId: string) => db.attempts.find((a) => a.chargeId === chargeId)!;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const list of [db.features, db.connections, db.charges, db.attempts, db.events, db.outbox, db.audit]) list.length = 0;
  for (const key of Object.keys(db.orgs)) delete db.orgs[key];
  db.seq = 0;
  config.oauthConfigured = true;
  config.webhookConfigured = true;
  seedClub("A");
  seedClub("B");
  processor.createPayment.mockImplementation(async () => squareResult());
});

describe("the pay page", () => {
  it("shows the club, what for and the server's amounts, with the club's own account and location", async () => {
    const view = await loadPublicClubCharge(TOKEN_A);
    expect(view).toMatchObject({ clubName: "Test Club A", description: "Camporee fee A", quote: { amountCents: 2500, surchargeCents: 106, totalCents: 2606 }, status: "OPEN" });
    expect(view!.state).toMatchObject({ available: true, square: { locationId: "LOCATION-A", environment: "sandbox" } });
    // The view never carries a token, an account id or another club's details.
    const text = JSON.stringify(view);
    expect(text).not.toContain("MERCHANT-A");
    expect(text).not.toContain(ACCESS.A);
    expect(text).not.toContain("Test Club B");
  });

  it("is not found for an unknown, malformed or replaced link", async () => {
    expect(await loadPublicClubCharge("C".repeat(43))).toBeNull();
    expect(await loadPublicClubCharge("short")).toBeNull();
    db.charges[0]!.payTokenHash = hashOpaqueToken("D".repeat(43));
    expect(await loadPublicClubCharge(TOKEN_A)).toBeNull();
  });

  it.each(["PAUSED", "DISCONNECTED", "PENDING_APPROVAL"])("has no card option when the club's connection is %s", async (status) => {
    db.connections[0]!.status = status;
    const view = await loadPublicClubCharge(TOKEN_A);
    expect(view!.state.available).toBe(false);
    // The other club is unaffected.
    expect((await loadPublicClubCharge(TOKEN_B))!.state.available).toBe(true);
  });

  it("has no card option when the club turned the feature off, or Square or its webhook is not set up", async () => {
    config.webhookConfigured = false;
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    config.webhookConfigured = true;
    db.features.splice(db.features.findIndex((f) => f.organizationId === "club-a"), 1);
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
  });

  it("says paid or cancelled, with no card option", async () => {
    db.charges[0]!.status = "PAID";
    expect(await loadPublicClubCharge(TOKEN_A)).toMatchObject({ status: "PAID", state: { available: false, reason: "CHARGE_PAID" } });
    db.charges[0]!.status = "CANCELLED";
    expect(await loadPublicClubCharge(TOKEN_A)).toMatchObject({ status: "CANCELLED", state: { available: false, reason: "CHARGE_CANCELLED" } });
  });
});

describe("the pay route", () => {
  it("writes a durable attempt before Square is contacted, and calls Square with the club's own token and location", async () => {
    let seenBeforeCall: Row | undefined;
    processor.createPayment.mockImplementation(async () => {
      seenBeforeCall = { ...db.attempts[0]! };
      return squareResult();
    });
    const result = await pay(TOKEN_A);
    expect(result.outcome).toBe("CONFIRMING");
    expect(seenBeforeCall).toMatchObject({ status: "PROCESSING", chargeId: "charge-A", activeChargeKey: "charge-A", providerAccountId: "MERCHANT-A", providerLocationId: "LOCATION-A", amountCents: 2606, surchargeCents: 106 });
    const call = processor.createPayment.mock.calls[0]![0];
    expect(call).toMatchObject({ accessToken: ACCESS.A, locationId: "LOCATION-A", amountCents: 2606, referenceId: db.attempts[0]!.id, idempotencyKey: db.attempts[0]!.providerIdempotencyKey });
    expect(JSON.stringify(call)).not.toContain(ACCESS.B);
  });

  it("does not mark anything paid from Square's answer: only the webhook does", async () => {
    processor.createPayment.mockResolvedValue(squareResult(2606, "COMPLETED"));
    await pay(TOKEN_A);
    expect(db.attempts[0]).toMatchObject({ status: "PROCESSING", providerPaymentId: "pay-1" });
    expect(db.charges[0]!.status).toBe("OPEN");
  });

  it("recomputes the amount on the server: nothing from the browser can change it", async () => {
    await pay(TOKEN_A, KEY_1, { amountCents: 1, totalCents: 1 });
    expect(processor.createPayment.mock.calls[0]![0].amountCents).toBe(2606);
    db.charges[1]!.payerPaysCardFee = false;
    await pay(TOKEN_B, KEY_2);
    expect(processor.createPayment.mock.calls[1]![0].amountCents).toBe(2500);
  });

  it("uses the club the link names: a link for A never pays through B's account", async () => {
    await pay(TOKEN_A, KEY_1);
    await pay(TOKEN_B, KEY_2);
    const [a, b] = processor.createPayment.mock.calls.map((call) => call[0]);
    expect(a).toMatchObject({ accessToken: ACCESS.A, locationId: "LOCATION-A" });
    expect(b).toMatchObject({ accessToken: ACCESS.B, locationId: "LOCATION-B" });
    // A request key used on one club's charge cannot be replayed against the other's.
    await expect(pay(TOKEN_B, KEY_1)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("answers a retried request with the same attempt and never a second one", async () => {
    await pay(TOKEN_A, KEY_1);
    const again = await pay(TOKEN_A, KEY_1);
    expect(again.outcome).toBe("CONFIRMING");
    expect(db.attempts).toHaveLength(1);
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
  });

  it("retries an uncertain request with the same Square idempotency key, and still has one attempt", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    await expect(pay(TOKEN_A, KEY_1)).rejects.toMatchObject({ code: "PAYMENT_UNCERTAIN" });
    expect(db.attempts[0]).toMatchObject({ status: "PROCESSING", providerPaymentId: null, activeChargeKey: "charge-A" });
    await pay(TOKEN_A, KEY_1);
    expect(db.attempts).toHaveLength(1);
    expect(db.attempts[0]!.requestCount).toBe(2);
    const keys = processor.createPayment.mock.calls.map((call) => call[0].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
  });

  it("treats a refusal on a repeated request as uncertain: the attempt stays active and nothing is marked failed", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    await expect(pay(TOKEN_A, KEY_1)).rejects.toMatchObject({ code: "PAYMENT_UNCERTAIN" });
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "x", false, "INVALID_CARD"));
    await expect(pay(TOKEN_A, KEY_1)).rejects.toMatchObject({ code: "PAYMENT_UNCERTAIN" });
    expect(db.attempts).toHaveLength(1);
    expect(db.attempts[0]).toMatchObject({ status: "PROCESSING", activeChargeKey: "charge-A" });
    // A refusal on the very first send is still a definite no.
    await expect(pay(TOKEN_A, KEY_2)).rejects.toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
  });

  it("allows one active attempt per charge", async () => {
    await pay(TOKEN_A, KEY_1);
    await expect(pay(TOKEN_A, KEY_2)).rejects.toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
    expect(db.attempts).toHaveLength(1);
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
  });

  it("closes a decline and frees the charge for a new try, with a plain message", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "x", false, "CARD_DECLINED"));
    await expect(pay(TOKEN_A, KEY_1)).rejects.toMatchObject({ code: "PAYMENT_FAILED", message: expect.stringContaining("not accepted") });
    expect(db.attempts[0]).toMatchObject({ status: "FAILED", activeChargeKey: null });
    await pay(TOKEN_A, KEY_2);
    expect(db.attempts).toHaveLength(2);
  });

  it.each(["PAUSED", "DISCONNECTED"])("refuses a new payment when the connection is %s, and creates no attempt", async (status) => {
    db.connections[0]!.status = status;
    await expect(pay(TOKEN_A)).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
    expect(db.attempts).toHaveLength(0);
    expect(processor.createPayment).not.toHaveBeenCalled();
  });

  it("handles a connection paused in flight cleanly: no new request goes to Square and the unsent attempt ends", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    await expect(pay(TOKEN_A, KEY_1)).rejects.toMatchObject({ code: "PAYMENT_UNCERTAIN" });
    db.connections[0]!.status = "PAUSED";
    await expect(pay(TOKEN_A, KEY_1)).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
    expect(db.attempts[0]).toMatchObject({ status: "FAILED", activeChargeKey: null, failureCode: "CONNECTION_UNAVAILABLE" });
  });

  it("lets a payment that Square already has be finished by the webhook even after the club is paused", async () => {
    await pay(TOKEN_A, KEY_1);
    db.connections[0]!.status = "PAUSED";
    const result = await apply(webhook({ attemptId: db.attempts[0]!.id }));
    expect(result.outcome).toBe("APPLIED");
    expect(db.charges[0]!.status).toBe("PAID");
  });

  it("refuses a paid or cancelled charge and a refused link", async () => {
    db.charges[0]!.status = "PAID";
    await expect(pay(TOKEN_A)).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
    await expect(pay("short")).rejects.toBeInstanceOf(ClubChargeError);
    expect(db.attempts).toHaveLength(0);
  });

  it("closes an old attempt that Square never answered, so the charge is not stuck", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    await expect(pay(TOKEN_A, KEY_1)).rejects.toBeInstanceOf(ClubChargeError);
    db.attempts[0]!.createdAt = new Date(NOW.getTime() - 2 * 60 * 60 * 1000);
    await pay(TOKEN_A, KEY_2);
    expect(db.attempts[0]).toMatchObject({ status: "FAILED", failureCode: "NO_RESPONSE" });
    expect(db.attempts).toHaveLength(2);
  });
});

describe("the signed webhook", () => {
  async function started() {
    await pay(TOKEN_A, KEY_1);
    await pay(TOKEN_B, KEY_2, {});
    processor.createPayment.mockClear();
  }

  it("marks the charge paid once, sends one receipt in the club's name, and writes one audit entry", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    const result = await apply(webhook({ attemptId: attempt.id }));
    expect(result).toMatchObject({ outcome: "APPLIED" });
    expect(result.receiptMessageId).toBeTruthy();
    expect(db.charges[0]).toMatchObject({ status: "PAID" });
    expect(db.attempts.find((a) => a.id === attempt.id)).toMatchObject({ status: "SUCCEEDED", activeChargeKey: null, providerPaymentId: "pay-1", payerEmail: null });
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]).toMatchObject({ templateKey: "CLUB_CHARGE_RECEIPT", recipientEmail: "payer@example.test", senderNameSnapshot: "Test Club A" });
    expect(db.outbox[0]!.bodyTextSnapshot).toContain("Total charged: $26.06");
    const audits = db.audit.filter((entry) => entry.action === "CLUB_CARD_PAYMENT_SUCCEEDED");
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toContain("payer@example.test");
    expect(JSON.stringify(audits[0])).not.toContain("Camporee");
    // The other club's charge is untouched.
    expect(db.charges[1]!.status).toBe("OPEN");
  });

  it("never lets a payment in club A's account mark club B's charge paid", async () => {
    await started();
    const attemptB = attemptFor("charge-B");
    // A real payment event from club A's account that names club B's attempt (or the reverse).
    const crossed = await apply(webhook({ eventId: "evt-cross-1", merchant: "MERCHANT-A", attemptId: attemptB.id, location: "LOCATION-B" }));
    expect(crossed.outcome).toBe("MERCHANT_MISMATCH");
    const reversed = await apply(webhook({ eventId: "evt-cross-2", merchant: "MERCHANT-B", attemptId: attemptFor("charge-A").id, paymentId: "pay-2" }));
    expect(reversed.outcome).toBe("MERCHANT_MISMATCH");
    expect(db.charges.map((c) => c.status)).toEqual(["OPEN", "OPEN"]);
    expect(db.attempts.every((a) => a.status === "PROCESSING")).toBe(true);
    expect(db.outbox).toHaveLength(0);
    // An account we know nothing about, and an event with no reference, mark nothing either.
    expect((await apply(webhook({ eventId: "evt-cross-3", merchant: "MERCHANT-STRANGER", attemptId: attemptB.id }))).outcome).toBe("MERCHANT_MISMATCH");
    expect((await apply(webhook({ eventId: "evt-cross-4", attemptId: "no-such-attempt" }))).outcome).toBe("UNMATCHED");
    expect(db.charges.map((c) => c.status)).toEqual(["OPEN", "OPEN"]);
  });

  it("refuses a payment whose amount, currency or location is not the one quoted", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    expect((await apply(webhook({ eventId: "evt-a", attemptId: attempt.id, amountCents: 100 }))).outcome).toBe("AMOUNT_MISMATCH");
    expect((await apply(webhook({ eventId: "evt-b", attemptId: attempt.id, location: "LOCATION-OTHER" }))).outcome).toBe("AMOUNT_MISMATCH");
    expect(db.charges[0]!.status).toBe("OPEN");
  });

  it("counts a duplicate delivery of the same event, and a second event for the same payment, once", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    expect((await apply(webhook({ attemptId: attempt.id }))).outcome).toBe("APPLIED");
    expect((await apply(webhook({ attemptId: attempt.id }))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(webhook({ eventId: "evt-2", attemptId: attempt.id }))).outcome).toBe("ALREADY_APPLIED");
    expect(db.outbox).toHaveLength(1);
    expect(db.audit.filter((entry) => entry.action === "CLUB_CARD_PAYMENT_SUCCEEDED")).toHaveLength(1);
    expect(db.events.map((e) => e.providerEventId)).toEqual(["evt-1", "evt-2"]);
  });

  it("does not undo a counted payment when an older update arrives late", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    await apply(webhook({ attemptId: attempt.id }));
    expect((await apply(webhook({ eventId: "evt-late", attemptId: attempt.id, status: "APPROVED" }))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(webhook({ eventId: "evt-late-2", attemptId: attempt.id, status: "FAILED" }))).outcome).toBe("ALREADY_APPLIED");
    expect(db.charges[0]!.status).toBe("PAID");
    expect(attemptFor("charge-A").status).toBe("SUCCEEDED");
  });

  it("keeps a second paid attempt for an already-paid charge as evidence for staff, and does not apply it", async () => {
    await started();
    const first = attemptFor("charge-A");
    await apply(webhook({ attemptId: first.id }));
    // A late success for another attempt on the same charge (a stale attempt that Square did complete).
    db.attempts.push({ id: "attempt-late", organizationId: "club-a", chargeId: "charge-A", connectionId: "conn-A", status: "PROCESSING", providerAccountId: "MERCHANT-A", providerLocationId: "LOCATION-A", amountCents: 2606, surchargeCents: 106, currency: "USD", payerEmail: "payer@example.test", providerPaymentId: null, activeChargeKey: null, createdAt: NOW });
    const result = await apply(webhook({ eventId: "evt-dup", attemptId: "attempt-late", paymentId: "pay-dup" }));
    expect(result).toMatchObject({ outcome: "DUPLICATE_PAYMENT", review: { attemptId: "attempt-late" } });
    expect(db.outbox).toHaveLength(1);
    expect(db.audit.filter((entry) => entry.action === "CLUB_CARD_PAYMENT_SUCCEEDED")).toHaveLength(1);
  });

  it("applies a success that arrives for an attempt closed as unsent, because the money was taken", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    Object.assign(attempt, { status: "FAILED", activeChargeKey: null, failureCode: "NO_RESPONSE" });
    expect((await apply(webhook({ attemptId: attempt.id }))).outcome).toBe("APPLIED");
    expect(db.charges[0]!.status).toBe("PAID");
  });

  it("frees the charge when the payment fails or is cancelled, and stays open", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    expect((await apply(webhook({ attemptId: attempt.id, status: "FAILED" }))).outcome).toBe("FAILED_PAYMENT");
    expect(attemptFor("charge-A")).toMatchObject({ status: "FAILED", activeChargeKey: null });
    expect(db.charges[0]!.status).toBe("OPEN");
  });

  it("clears the payer's address on a failed attempt as well as a paid one", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    expect(attempt.payerEmail).toBe("payer@example.test");
    await apply(webhook({ attemptId: attempt.id, status: "FAILED" }));
    expect(attemptFor("charge-A").payerEmail).toBeNull();
  });

  it("records progress without finishing", async () => {
    await started();
    const attempt = attemptFor("charge-A");
    expect((await apply(webhook({ attemptId: attempt.id, status: "APPROVED" }))).outcome).toBe("PROGRESS");
    expect(attemptFor("charge-A")).toMatchObject({ status: "PROCESSING", providerStatus: "APPROVED" });
    expect(db.charges[0]!.status).toBe("OPEN");
  });

  it("ignores events that are not payments", async () => {
    const event = parseClubWebhook({ event_id: "evt-x", type: "oauth.authorization.revoked", merchant_id: "MERCHANT-A", data: { object: {} } });
    expect((await apply(event)).outcome).toBe("IGNORED");
  });
});

describe("settling a payment whose confirmation never came", () => {
  const OLD = new Date(NOW.getTime() - 2 * 60 * 60 * 1000);

  async function stuck(createdAt = OLD) {
    await pay(TOKEN_A, KEY_1);
    Object.assign(attemptFor("charge-A"), { createdAt });
  }

  it("marks the charge paid when Square says the payment completed, once, through the webhook's own code", async () => {
    await stuck();
    processor.getPayment.mockResolvedValue(squareResult(2606, "COMPLETED"));
    await loadPublicClubCharge(TOKEN_A);
    expect(processor.getPayment).toHaveBeenCalledWith({ accessToken: ACCESS.A, paymentId: "pay-1" });
    expect(db.charges[0]!.status).toBe("PAID");
    expect(attemptFor("charge-A")).toMatchObject({ status: "SUCCEEDED", activeChargeKey: null, payerEmail: null });
    expect(db.audit.filter((entry) => entry.action === "CLUB_CARD_PAYMENT_SUCCEEDED")).toHaveLength(1);
    await loadPublicClubCharge(TOKEN_A);
    expect(db.audit.filter((entry) => entry.action === "CLUB_CARD_PAYMENT_SUCCEEDED")).toHaveLength(1);
  });

  it("frees the charge when Square says the payment failed or was cancelled", async () => {
    await stuck();
    processor.getPayment.mockResolvedValue(squareResult(2606, "CANCELED"));
    await loadPublicClubCharge(TOKEN_A);
    expect(attemptFor("charge-A")).toMatchObject({ status: "CANCELED", activeChargeKey: null });
    expect(db.charges[0]!.status).toBe("OPEN");
  });

  it("leaves the attempt alone when Square cannot be reached, or the answer is for another amount", async () => {
    await stuck();
    processor.getPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    await loadPublicClubCharge(TOKEN_A);
    expect(attemptFor("charge-A")).toMatchObject({ status: "PROCESSING", activeChargeKey: "charge-A" });
    processor.getPayment.mockResolvedValue(squareResult(1, "COMPLETED"));
    await loadPublicClubCharge(TOKEN_A);
    expect(db.charges[0]!.status).toBe("OPEN");
    expect(attemptFor("charge-A").status).toBe("PROCESSING");
  });

  it("does not ask Square about a recent attempt", async () => {
    await stuck(NOW);
    await loadPublicClubCharge(TOKEN_A);
    expect(processor.getPayment).not.toHaveBeenCalled();
  });
});
