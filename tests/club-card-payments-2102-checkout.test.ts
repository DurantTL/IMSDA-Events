import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 5 (#2102): paying a club charge through PayPal, the signed webhook, the server-side capture on the
 * payer's return, refunds and ledger lines, and settling by lookup, with two connected clubs so one club's event can be tried
 * against the other. The database is a small in-memory fake and PayPal is a stub: no HTTP happens. These are the same rules the
 * Square and Stripe paths are held to (`club-card-payments-2094-checkout`, `club-card-refunds-2095`,
 * `club-card-payments-2096-checkout`), run on PayPal's events. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  orgs: {} as Record<string, Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  features: [] as { organizationId: string; featureKey: string }[],
  connections: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  charges: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  attempts: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  events: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  refunds: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  ledger: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  outbox: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  audit: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  seq: 0,
}));

const nextId = (prefix: string) => `${prefix}-${++db.seq}`;

function cond(value: unknown, test: unknown): boolean {
  if (test && typeof test === "object" && !(test instanceof Date)) {
    return Object.entries(test as Record<string, unknown>).every(([op, arg]) => {
      if (op === "not") return arg === null ? value !== null && value !== undefined : value !== arg;
      if (op === "in") return (arg as unknown[]).includes(value);
      if (op === "startsWith") return typeof value === "string" && value.startsWith(arg as string);
      if (op === "lt") return value instanceof Date && arg instanceof Date && value.getTime() < arg.getTime();
      if (op === "gte") return value instanceof Date && arg instanceof Date ? value.getTime() >= arg.getTime() : typeof value === "number" && value >= (arg as number);
      if (op === "lte") return value instanceof Date && arg instanceof Date && value.getTime() <= arg.getTime();
      return true;
    });
  }
  return (value ?? null) === (test ?? null);
}
const matches = (row: Row, where: Record<string, unknown> = {}): boolean =>
  Object.entries(where).every(([key, test]) => {
    if (key === "organization") return true;
    // A relation filter on an attempt's connection.
    if (key === "connection") return matches(db.connections.find((c) => c.id === row.connectionId) ?? {}, test as Record<string, unknown>);
    return cond(row[key], test);
  });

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
  clubChargeRefund: table(db.refunds, { unique: ["providerRefundId"] }),
  clubLedgerEntry: table(db.ledger),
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
  // Like the real database, a transaction that throws leaves nothing behind.
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => {
    const lists = [db.connections, db.charges, db.attempts, db.events, db.refunds, db.ledger, db.outbox, db.audit];
    const snapshot = lists.map((list) => list.map((row) => ({ ...row })));
    try {
      return await fn(client);
    } catch (error) {
      lists.forEach((list, index) => list.splice(0, list.length, ...snapshot[index]!));
      throw error;
    }
  },
};

const processor = vi.hoisted(() => ({ createPayment: vi.fn(), getPayment: vi.fn(), capturePayment: vi.fn(), confirmCaptureOwner: vi.fn() }));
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
vi.mock("@/modules/club-payments/charge-alerts", () => ({ alertClubPaymentNeedsReview: alerts.review }));

import { hashOpaqueToken } from "@/modules/access/tokens";
import { getClubCardAvailability } from "@/modules/club-payments/availability";
import { loadPublicClubCharge, startClubCardPayment } from "@/modules/club-payments/charge-checkout";
import { reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { chargeRefundState } from "@/modules/club-payments/charge-domain";
import { ClubRefundAwaitingPaymentError, processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { capturePayPalOrder } from "@/modules/club-payments/paypal-capture";
import { closeOpenPayPalOrders } from "@/modules/club-payments/paypal-expire";
import { parsePayPalClubWebhook } from "@/modules/club-payments/paypal-club-webhook";
import { resolveMissingMerchant } from "@/modules/club-payments/paypal-merchant";
import { sealAccessToken } from "@/modules/club-payments/token-store";
import { SquareAdapterError } from "@/modules/payments/square-http";

const NOW = new Date("2026-12-10T15:00:00Z");
const PAID_CENTS = 2606;
const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);
const KEY_A = "11111111-1111-4111-8111-111111111111";
const KEY_B = "22222222-2222-4222-8222-222222222222";
const KEY_A2 = "33333333-3333-4333-8333-333333333333";
const MERCHANT = { A: "MERCHSYNTHA01", B: "MERCHSYNTHB02" } as const;
const PAYPAL_ENV = {
  PAYPAL_PARTNER_CLIENT_ID: "AYnSyntheticClientId123",
  PAYPAL_PARTNER_CLIENT_SECRET: "syntheticClientSecret123",
  PAYPAL_PARTNER_MERCHANT_ID: "PARTNERSYNTH1",
  PAYPAL_PARTNER_WEBHOOK_ID: "WEBHOOKSYNTH1",
  PAYPAL_PARTNER_ENVIRONMENT: "sandbox",
  APP_BASE_URL: "https://events.example.test",
};

function seedClub(id: "A" | "B", options: { account?: string; ledger?: boolean } = {}) {
  const orgId = `club-${id.toLowerCase()}`;
  const account = options.account ?? MERCHANT[id];
  db.orgs[orgId] = { id: orgId, name: `Test Club ${id}`, type: "CLUB", isActive: true };
  db.features.push({ organizationId: orgId, featureKey: "card-payments" });
  if (options.ledger !== false) db.features.push({ organizationId: orgId, featureKey: "club-ledger" });
  db.connections.push({
    id: `conn-${id}`,
    organizationId: orgId,
    provider: "PAYPAL",
    status: "APPROVED",
    providerAccountId: account,
    providerLocationId: account,
    sealedAccessToken: sealAccessToken(`conn-${id}`, `paypal-merchant:${account}`),
  });
  db.charges.push({
    id: `charge-${id}`,
    organizationId: orgId,
    description: `Camporee fee ${id}`,
    amountCents: 2500,
    payerPaysCardFee: true,
    status: "OPEN",
    paidCents: null,
    refundedCents: 0,
    lastRefundedAt: null,
    payTokenHash: hashOpaqueToken(id === "A" ? TOKEN_A : TOKEN_B),
    createdAt: NOW,
  });
}

const tokenOf = (id: "A" | "B") => (id === "A" ? TOKEN_A : TOKEN_B);
const pay = (id: "A" | "B", requestKey = id === "A" ? KEY_A : KEY_B) =>
  startClubCardPayment(tokenOf(id), { requestKey, payerEmail: "payer@example.test" } as never, { processor, now: NOW });
const attemptFor = (id: "A" | "B") => db.attempts.find((a) => a.chargeId === `charge-${id}`)!;
const chargeOf = (id: "A" | "B") => db.charges.find((c) => c.id === `charge-${id}`)!;
const balance = (orgId: string) => db.ledger.filter((l) => l.organizationId === orgId && !l.voidedAt).reduce((sum, l) => sum + (l.kind === "INCOME" ? l.amountCents : -l.amountCents), 0);
const orderIdOf = (id: "A" | "B") => `ORDER${id}SYNTH01`;
const captureIdOf = (id: "A" | "B") => `CAP${id}SYNTH0001`;

/** What PayPal says about an order the payer has not finished. */
function openOrder(id: "A" | "B", status = "OPEN", extra: Record<string, unknown> = {}) {
  return {
    id: orderIdOf(id),
    status,
    amountCents: PAID_CENTS,
    currency: "USD",
    locationId: MERCHANT[id],
    referenceId: attemptFor(id).id,
    paymentIntentId: null,
    checkoutUrl: status === "OPEN" ? `https://www.sandbox.paypal.com/checkoutnow?token=${orderIdOf(id)}` : null,
    ...extra,
  };
}

/** What PayPal says once the order is captured. */
const capturedOrder = (id: "A" | "B", extra: Record<string, unknown> = {}) => openOrder(id, "COMPLETED", { paymentIntentId: captureIdOf(id), ...extra });

/** A PayPal event for one club's capture, parsed the way the webhook route parses it. */
function captureEvent(id: "A" | "B", input: { eventId?: string; type?: string; merchant?: string | null; status?: string; value?: string; currency?: string; reference?: string; captureId?: string; orderId?: string } = {}) {
  return parsePayPalClubWebhook({
    id: input.eventId ?? `WH-pay-${id}`,
    event_type: input.type ?? "PAYMENT.CAPTURE.COMPLETED",
    create_time: NOW.toISOString(),
    resource: {
      id: input.captureId ?? captureIdOf(id),
      status: input.status ?? "COMPLETED",
      amount: { currency_code: input.currency ?? "USD", value: input.value ?? "26.06" },
      custom_id: input.reference ?? attemptFor(id).id,
      ...(input.merchant === null ? {} : { payee: { merchant_id: input.merchant ?? MERCHANT[id] } }),
      supplementary_data: { related_ids: { order_id: input.orderId ?? orderIdOf(id) } },
    },
  }).event;
}

function refundEvent(input: { eventId: string; refundId?: string; captureId?: string; merchant?: string; status?: string; value?: string; type?: string; currency?: string; created?: Date }) {
  return parsePayPalClubWebhook({
    id: input.eventId,
    event_type: input.type ?? "PAYMENT.CAPTURE.REFUNDED",
    create_time: (input.created ?? new Date(NOW.getTime() + 60 * 60 * 1000)).toISOString(),
    resource: {
      id: input.refundId ?? "REFUNDSYNTH01",
      status: input.status ?? "COMPLETED",
      amount: { currency_code: input.currency ?? "USD", value: input.value ?? "10.00" },
      payee: { merchant_id: input.merchant ?? MERCHANT.A },
      links: [{ rel: "self", href: "https://api.sandbox.paypal.com/v2/payments/refunds/REFUNDSYNTH01" }, { rel: "up", href: `https://api.sandbox.paypal.com/v2/payments/captures/${input.captureId ?? captureIdOf("A")}` }],
    },
  }).event;
}

const apply = (event: ReturnType<typeof captureEvent>) => processClubCardWebhook(event, "hash", NOW);
const early = (event: ReturnType<typeof refundEvent>, now = NOW) => processClubCardWebhook(event, "hash", now, { retryRefundBeforePayment: "PAYPAL" });

/** Starts an order for the club and has PayPal confirm the capture, so the charge is paid. */
async function payAndConfirm(id: "A" | "B") {
  await pay(id);
  return apply(captureEvent(id));
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(processor)) fn.mockReset();
  vi.unstubAllEnvs();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const [key, value] of Object.entries(PAYPAL_ENV)) vi.stubEnv(key, value);
  for (const list of [db.features, db.connections, db.charges, db.attempts, db.events, db.refunds, db.ledger, db.outbox, db.audit]) list.length = 0;
  for (const key of Object.keys(db.orgs)) delete db.orgs[key];
  db.seq = 0;
  seedClub("A");
  seedClub("B");
  // Each club's first order is named after the club, so events can name it.
  processor.createPayment.mockImplementation(async (request: { referenceId: string; accountId?: string; amountCents: number }) => {
    const id = request.accountId === MERCHANT.B ? "B" : "A";
    return { id: orderIdOf(id), status: "OPEN", amountCents: request.amountCents, currency: "USD", locationId: request.accountId ?? null, referenceId: request.referenceId, paymentIntentId: null, checkoutUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${orderIdOf(id)}` };
  });
});

describe("the pay page", () => {
  it("offers PayPal's hosted page for a PayPal club, and shows nothing about the account", async () => {
    const view = await loadPublicClubCharge(TOKEN_A);
    expect(view).toMatchObject({ clubName: "Test Club A", quote: { amountCents: 2500, surchargeCents: 106, totalCents: 2606 }, state: { available: true, provider: "PAYPAL", paypal: { mode: "sandbox" } }, paypalCheckoutOpen: false });
    const text = JSON.stringify(view);
    expect(text).not.toContain(MERCHANT.A);
    expect(text).not.toContain("paypal-merchant");
    expect(text).not.toContain("syntheticClientSecret");
    expect(text).not.toContain("Test Club B");
  });

  it.each(["PAUSED", "DISCONNECTED", "PENDING_APPROVAL"])("has no card option when the club's connection is %s", async (status) => {
    db.connections[0]!.status = status;
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    expect((await loadPublicClubCharge(TOKEN_B))!.state.available).toBe(true);
  });

  it("has no card option when PayPal's settings or its webhook id are not set, or the feature is off", async () => {
    vi.stubEnv("PAYPAL_PARTNER_WEBHOOK_ID", "");
    expect((await loadPublicClubCharge(TOKEN_A))!.state).toMatchObject({ available: false, reason: "NOT_CONFIGURED" });
    vi.stubEnv("PAYPAL_PARTNER_WEBHOOK_ID", PAYPAL_ENV.PAYPAL_PARTNER_WEBHOOK_ID);
    vi.stubEnv("PAYPAL_PARTNER_CLIENT_SECRET", "");
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    vi.stubEnv("PAYPAL_PARTNER_CLIENT_SECRET", PAYPAL_ENV.PAYPAL_PARTNER_CLIENT_SECRET);
    db.features.splice(db.features.findIndex((f) => f.organizationId === "club-a" && f.featureKey === "card-payments"), 1);
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
  });

  it("refuses the live environment unless production is switched on", async () => {
    vi.stubEnv("PAYPAL_PARTNER_ENVIRONMENT", "live");
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    vi.stubEnv("PAYPAL_PARTNER_ENABLE_PRODUCTION", "true");
    expect((await loadPublicClubCharge(TOKEN_A))!.state).toMatchObject({ available: true, provider: "PAYPAL", paypal: { mode: "live" } });
  });
});

describe("starting a PayPal payment", () => {
  it("makes an order on the club's own account, sends the payer to PayPal, and counts nothing as paid", async () => {
    const result = await pay("A");
    expect(result).toMatchObject({ outcome: "CONFIRMING", redirectUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${orderIdOf("A")}` });
    expect(chargeOf("A").status).toBe("OPEN");
    expect(db.ledger).toHaveLength(0);
    const request = processor.createPayment.mock.calls[0]![0];
    expect(request).toMatchObject({ accountId: MERCHANT.A, amountCents: PAID_CENTS, referenceId: attemptFor("A").id });
    expect(attemptFor("A")).toMatchObject({ provider: "PAYPAL", environment: "sandbox", providerPaymentId: orderIdOf("A"), providerStatus: "OPEN", status: "PROCESSING", providerAccountId: MERCHANT.A });
  });

  it("uses each club's own account: club B's order is made on B's, never A's", async () => {
    await pay("A");
    await pay("B");
    expect(processor.createPayment.mock.calls.map(([request]) => request.accountId)).toEqual([MERCHANT.A, MERCHANT.B]);
  });

  it("takes no card token for PayPal", async () => {
    await expect(pay("A")).resolves.toMatchObject({ outcome: "CONFIRMING" });
  });

  it("answers the same request key again from the stored order, without a second one", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(openOrder("A"));
    const again = await pay("A");
    expect(again).toMatchObject({ outcome: "CONFIRMING", redirectUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${orderIdOf("A")}` });
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
    expect(db.attempts).toHaveLength(1);
  });

  it("lets a payer who left PayPal's page pick the same order back up with a new request key, and says so on the page", async () => {
    await pay("A");
    expect(await loadPublicClubCharge(TOKEN_A)).toMatchObject({ paypalCheckoutOpen: true, confirming: true });
    processor.getPayment.mockResolvedValue(openOrder("A"));
    const again = await startClubCardPayment(TOKEN_A, { requestKey: KEY_A2, payerEmail: "second@example.test" } as never, { processor, now: NOW });
    expect(again).toMatchObject({ outcome: "CONFIRMING", redirectUrl: `https://www.sandbox.paypal.com/checkoutnow?token=${orderIdOf("A")}` });
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
    expect(db.attempts).toHaveLength(1);
    // The receipt goes to whoever is paying now, and is kept on our side only.
    expect(attemptFor("A").payerEmail).toBe("second@example.test");
  });

  it("takes an order the payer approved but never came back to, when the pay link is opened again", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(openOrder("A", "APPROVED"));
    processor.capturePayment.mockResolvedValue(capturedOrder("A"));
    const again = await startClubCardPayment(TOKEN_A, { requestKey: KEY_A2, payerEmail: "payer@example.test" } as never, { processor, now: NOW });
    expect(again).toMatchObject({ outcome: "PAID" });
    expect(chargeOf("A").status).toBe("PAID");
    expect(processor.capturePayment).toHaveBeenCalledTimes(1);
  });

  it("frees the charge when the order it finds is too old or closed, so the payer can start again", async () => {
    await pay("A");
    attemptFor("A").createdAt = new Date(NOW.getTime() - 3 * 3_600_000);
    processor.getPayment.mockResolvedValue(openOrder("A"));
    await expect(startClubCardPayment(TOKEN_A, { requestKey: KEY_A2, payerEmail: "payer@example.test" } as never, { processor, now: NOW })).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
    expect(attemptFor("A")).toMatchObject({ status: "CANCELED", activeChargeKey: null });
    processor.getPayment.mockReset();
    await expect(pay("A", "44444444-4444-4444-8444-444444444444")).resolves.toMatchObject({ outcome: "CONFIRMING" });
  });

  it("does not hand out the order once the club is paused", async () => {
    await pay("A");
    db.connections[0]!.status = "PAUSED";
    await expect(pay("A", KEY_A2)).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
    await expect(pay("A")).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
  });

  it("keeps the attempt when PayPal may or may not have the order; a definite no frees the charge", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "uncertain", true));
    await expect(pay("A")).rejects.toMatchObject({ code: "PAYMENT_UNCERTAIN" });
    expect(attemptFor("A")).toMatchObject({ status: "PROCESSING", providerPaymentId: null });
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "no", false, "INVALID_REQUEST"));
    await expect(pay("B")).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
    expect(attemptFor("B")).toMatchObject({ status: "FAILED", activeChargeKey: null });
  });
});

describe("the signed PayPal webhook", () => {
  it("counts a completed capture once: the charge is paid, a receipt is queued and the ledger has the payment", async () => {
    await pay("A");
    const result = await apply(captureEvent("A"));
    expect(result).toMatchObject({ outcome: "APPLIED", review: null });
    expect(chargeOf("A")).toMatchObject({ status: "PAID", paidCents: PAID_CENTS });
    expect(attemptFor("A")).toMatchObject({ status: "SUCCEEDED", providerPaymentId: captureIdOf("A"), payerEmail: null });
    expect(db.outbox).toHaveLength(1);
    expect(balance("club-a")).toBe(PAID_CENTS);
    expect(balance("club-b")).toBe(0);
    expect(chargeOf("B").status).toBe("OPEN");
  });

  it("does not count a repeat: the same event id, or the same capture seen in another event", async () => {
    await payAndConfirm("A");
    expect((await apply(captureEvent("A"))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(captureEvent("A", { eventId: "WH-other" }))).outcome).toBe("ALREADY_APPLIED");
    expect(balance("club-a")).toBe(PAID_CENTS);
    expect(db.outbox).toHaveLength(1);
  });

  it("never lets a late failure undo a payment that was counted", async () => {
    await payAndConfirm("A");
    await apply(captureEvent("A", { eventId: "WH-late", type: "PAYMENT.CAPTURE.DENIED", status: "DECLINED" }));
    expect(chargeOf("A").status).toBe("PAID");
    expect(attemptFor("A").status).toBe("SUCCEEDED");
  });

  it("ignores an event from the wrong merchant: club B's account cannot pay club A's charge", async () => {
    await pay("A");
    await pay("B");
    const result = await apply(captureEvent("A", { merchant: MERCHANT.B }));
    expect(result.outcome).toBe("MERCHANT_MISMATCH");
    expect(chargeOf("A").status).toBe("OPEN");
    expect(chargeOf("B").status).toBe("OPEN");
    expect(db.ledger).toHaveLength(0);
  });

  it("ignores an event that names no merchant, or an attempt that does not exist", async () => {
    await pay("A");
    expect((await apply(captureEvent("A", { merchant: null }))).outcome).toBe("UNMATCHED");
    expect((await apply(captureEvent("A", { eventId: "WH-ghost", reference: "no-such-attempt" }))).outcome).toBe("UNMATCHED");
    expect((await apply(captureEvent("A", { eventId: "WH-otherorder", orderId: "SOMEOTHERORDER" }))).outcome).toBe("UNMATCHED");
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("keeps a payment whose amount or currency differs out of the count and raises it to staff", async () => {
    await pay("A");
    const short = await apply(captureEvent("A", { value: "25.00" }));
    expect(short).toMatchObject({ outcome: "AMOUNT_MISMATCH", review: { attemptId: attemptFor("A").id, reason: "AMOUNT_MISMATCH" } });
    expect((await apply(captureEvent("A", { eventId: "WH-eur", currency: "EUR" }))).outcome).toBe("AMOUNT_MISMATCH");
    expect(chargeOf("A").status).toBe("OPEN");
    expect(db.ledger).toHaveLength(0);
  });

  it("waits on an order that is only approved or pending, then counts it when it is captured", async () => {
    await pay("A");
    const approved = parsePayPalClubWebhook({
      id: "WH-approved", event_type: "CHECKOUT.ORDER.APPROVED", create_time: NOW.toISOString(),
      resource: { id: orderIdOf("A"), status: "APPROVED", purchase_units: [{ custom_id: attemptFor("A").id, amount: { currency_code: "USD", value: "26.06" }, payee: { merchant_id: MERCHANT.A } }] },
    });
    expect(approved.approvedOrderId).toBe(orderIdOf("A"));
    expect((await apply(approved.event)).outcome).toBe("PROGRESS");
    expect(attemptFor("A")).toMatchObject({ status: "PROCESSING", providerStatus: "APPROVED" });
    expect((await apply(captureEvent("A", { eventId: "WH-pend", type: "PAYMENT.CAPTURE.PENDING", status: "PENDING" }))).outcome).toBe("PROGRESS");
    expect(chargeOf("A").status).toBe("OPEN");
    expect((await apply(captureEvent("A", { eventId: "WH-done" }))).outcome).toBe("APPLIED");
    expect(chargeOf("A").status).toBe("PAID");
  });

  it("frees the charge when the capture is denied", async () => {
    await pay("A");
    expect((await apply(captureEvent("A", { type: "PAYMENT.CAPTURE.DENIED", status: "DECLINED" }))).outcome).toBe("FAILED_PAYMENT");
    expect(attemptFor("A")).toMatchObject({ status: "FAILED", activeChargeKey: null });
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("tells two clubs on one PayPal account apart by the reference, not the account", async () => {
    db.connections.splice(0, db.connections.length);
    db.charges.splice(0, db.charges.length);
    db.features.splice(0, db.features.length);
    seedClub("A", { account: "SHAREDMERCH01" });
    seedClub("B", { account: "SHAREDMERCH01" });
    await pay("A");
    await pay("B");
    expect((await apply(captureEvent("A", { merchant: "SHAREDMERCH01" }))).outcome).toBe("APPLIED");
    expect(chargeOf("A").status).toBe("PAID");
    expect(chargeOf("B").status).toBe("OPEN");
    expect(balance("club-b")).toBe(0);
  });

  it("raises a payment for a charge that was cancelled meanwhile, and does not count it", async () => {
    await pay("A");
    chargeOf("A").status = "CANCELLED";
    const result = await apply(captureEvent("A"));
    expect(result).toMatchObject({ outcome: "CHARGE_CANCELLED", review: { reason: "CHARGE_CANCELLED" } });
    expect(chargeOf("A").status).toBe("CANCELLED");
    expect(db.ledger).toHaveLength(0);
  });

  it("answers an event type it does not use with nothing to do", async () => {
    const other = parsePayPalClubWebhook({ id: "WH-x", event_type: "BILLING.SUBSCRIPTION.CREATED", create_time: NOW.toISOString(), resource: { id: "SUB1" } });
    expect((await apply(other.event)).outcome).toBe("IGNORED");
  });
});

describe("capturing an approved order on the server", () => {
  const capture = (id: "A" | "B" = "A", orderId = orderIdOf(id)) => capturePayPalOrder({ attemptId: attemptFor(id).id, orderId }, { processor, now: NOW });

  it("takes the money once and counts it through the same rules; the webhook after it changes nothing", async () => {
    await pay("A");
    processor.capturePayment.mockResolvedValue(capturedOrder("A"));
    expect(await capture()).toBe("PAID");
    expect(processor.capturePayment).toHaveBeenCalledWith({ paymentId: orderIdOf("A"), accountId: MERCHANT.A, idempotencyKey: `${attemptFor("A").providerIdempotencyKey}:capture` });
    expect(chargeOf("A")).toMatchObject({ status: "PAID", paidCents: PAID_CENTS });
    expect(balance("club-a")).toBe(PAID_CENTS);
    expect((await apply(captureEvent("A"))).outcome).toBe("ALREADY_APPLIED");
    // A second return, or a second tab: the order is checked as this attempt's own, and nothing more is taken.
    processor.getPayment.mockResolvedValue(capturedOrder("A"));
    expect(await capture()).toBe("PAID");
    expect(processor.getPayment).toHaveBeenCalledWith({ accessToken: "", paymentId: orderIdOf("A"), accountId: MERCHANT.A });
    expect(processor.capturePayment).toHaveBeenCalledTimes(1);
    expect(balance("club-a")).toBe(PAID_CENTS);
  });

  it("counts the capture once when the webhook got there first", async () => {
    await payAndConfirm("A");
    processor.getPayment.mockResolvedValue(capturedOrder("A"));
    expect(await capture()).toBe("PAID");
    expect(processor.capturePayment).not.toHaveBeenCalled();
    expect(balance("club-a")).toBe(PAID_CENTS);
  });

  it("only captures the attempt's own order", async () => {
    await pay("A");
    await pay("B");
    processor.getPayment.mockResolvedValue(capturedOrder("B"));
    expect(await capture("A", orderIdOf("B"))).toBe("UNKNOWN");
    expect(await capturePayPalOrder({ attemptId: "no-such-attempt", orderId: orderIdOf("A") }, { processor, now: NOW })).toBe("UNKNOWN");
    expect(processor.capturePayment).not.toHaveBeenCalled();
  });

  it("gives no outcome, not even paid, for an order that is not the attempt's own", async () => {
    await payAndConfirm("A");
    await pay("B");
    // The order of another attempt, or one PayPal does not know for this merchant, answers nothing about this attempt.
    processor.getPayment.mockResolvedValue(capturedOrder("B"));
    expect(await capture("A", orderIdOf("B"))).toBe("UNKNOWN");
    processor.getPayment.mockRejectedValue(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "no", false, "RESOURCE_NOT_FOUND"));
    expect(await capture("A", "BOGUSORDER01")).toBe("UNKNOWN");
    // PayPal being unreachable is "confirming", never paid on the strength of an unchecked order.
    processor.getPayment.mockRejectedValue(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "down", true));
    expect(await capture("A", "BOGUSORDER01")).toBe("CONFIRMING");
  });

  it("after a pending capture, a return or a lookup reads the capture and completes the payment without capturing again", async () => {
    await pay("A");
    const attempt = db.attempts.find((a) => a.id === attemptFor("A").id)!;
    // The pending capture is what the attempt now stores.
    attempt.providerPaymentId = captureIdOf("A");
    processor.getPayment.mockImplementation(async ({ paymentId }: { paymentId: string }) => (paymentId === orderIdOf("A") ? openOrder("A") : capturedOrder("A")));
    expect(await capture()).toBe("PAID");
    expect(processor.capturePayment).not.toHaveBeenCalled();
    expect(chargeOf("A")).toMatchObject({ status: "PAID", paidCents: PAID_CENTS });
  });

  it("never captures with a stored capture id: a return carrying it reads the payment and leaves the attempt open", async () => {
    await pay("A");
    const attempt = db.attempts.find((a) => a.id === attemptFor("A").id)!;
    // A capture is pending: the attempt now stores the capture id and its status.
    attempt.providerPaymentId = captureIdOf("A");
    attempt.providerStatus = "PENDING";
    processor.getPayment.mockResolvedValue(capturedOrder("A", { id: captureIdOf("A"), status: "PENDING", paymentIntentId: captureIdOf("A") }));
    processor.capturePayment.mockRejectedValue(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "no", false, "RESOURCE_NOT_FOUND"));
    expect(await capture("A", captureIdOf("A"))).toBe("CONFIRMING");
    expect(processor.capturePayment).not.toHaveBeenCalled();
    expect(attemptFor("A")).toMatchObject({ status: "PROCESSING" });
    expect(attemptFor("A").failureCode ?? null).toBeNull();
    // PayPal not being able to answer is still not a reason to end it.
    processor.getPayment.mockRejectedValue(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "down", true));
    expect(await capture("A", captureIdOf("A"))).toBe("CONFIRMING");
    expect(attemptFor("A").status).toBe("PROCESSING");
  });

  it("leaves the attempt open when PayPal does not know the order at capture time", async () => {
    await pay("A");
    for (const code of ["RESOURCE_NOT_FOUND", "INVALID_RESOURCE_ID"]) {
      processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "no", false, code));
      expect(await capture()).toBe("CONFIRMING");
      expect(attemptFor("A")).toMatchObject({ status: "PROCESSING", activeChargeKey: expect.any(String) });
    }
  });

  it("leaves the attempt open when PayPal keeps refusing the platform's sign-in during a capture", async () => {
    await pay("A");
    // The client repeats a refused call once; if the sign-in is still refused it is thrown as uncertain (retryable).
    processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "PayPal did not confirm the capture. It is safe to retry.", true));
    expect(await capture()).toBe("CONFIRMING");
    expect(attemptFor("A").status).toBe("PROCESSING");
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("does not take money for a club that was paused or disconnected, and closes the attempt", async () => {
    await pay("A");
    db.connections[0]!.status = "PAUSED";
    expect(await capture()).toBe("UNAVAILABLE");
    expect(processor.capturePayment).not.toHaveBeenCalled();
    expect(attemptFor("A")).toMatchObject({ status: "FAILED", activeChargeKey: null, failureCode: "CONNECTION_UNAVAILABLE" });
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("does not count a capture whose amount, merchant or reference is not the attempt's", async () => {
    await pay("A");
    processor.capturePayment.mockResolvedValueOnce(capturedOrder("A", { amountCents: 100 }));
    expect(await capture()).toBe("CONFIRMING");
    expect(chargeOf("A").status).toBe("OPEN");
    processor.capturePayment.mockResolvedValueOnce(capturedOrder("A", { locationId: MERCHANT.B }));
    expect(await capture()).toBe("CONFIRMING");
    expect(chargeOf("A").status).toBe("OPEN");
    processor.capturePayment.mockResolvedValueOnce(capturedOrder("A", { referenceId: "some-other-attempt" }));
    expect(await capture()).toBe("CONFIRMING");
    expect(chargeOf("A").status).toBe("OPEN");
    expect(alerts.review).toHaveBeenCalled();
  });

  it("leaves the order open when the payer has not approved it, and when PayPal may or may not have taken it", async () => {
    await pay("A");
    processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "no", false, "ORDER_NOT_APPROVED"));
    expect(await capture()).toBe("NOT_APPROVED");
    expect(attemptFor("A").status).toBe("PROCESSING");
    processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "maybe", true));
    expect(await capture()).toBe("CONFIRMING");
    expect(attemptFor("A").status).toBe("PROCESSING");
  });

  it("frees the charge when PayPal refuses the capture, so the payer can try another way", async () => {
    await pay("A");
    processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "no", false, "INSTRUMENT_DECLINED"));
    expect(await capture()).toBe("FAILED");
    expect(attemptFor("A")).toMatchObject({ status: "FAILED", activeChargeKey: null, failureCode: "INSTRUMENT_DECLINED" });
  });

  it("leaves the attempt open when PayPal refuses a capture for a reason that is not a plain refusal", async () => {
    await pay("A");
    processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "busy", false, "PREVIOUS_REQUEST_IN_PROGRESS"));
    expect(await capture()).toBe("CONFIRMING");
    expect(attemptFor("A").status).toBe("PROCESSING");
  });

  it("reads what the order became when someone else already captured it", async () => {
    await pay("A");
    processor.capturePayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "taken", false, "ORDER_ALREADY_CAPTURED"));
    processor.getPayment.mockResolvedValue(capturedOrder("A"));
    expect(await capture()).toBe("PAID");
    expect(chargeOf("A").status).toBe("PAID");
  });
});

describe("refunds on a PayPal club charge", () => {
  it("shows a partial refund, then a full one, on the right charge only, and the ledger follows", async () => {
    await payAndConfirm("A");
    await payAndConfirm("B");
    expect((await apply(refundEvent({ eventId: "WH-r1", refundId: "RF1", value: "10.00" }))).outcome).toBe("REFUND_APPLIED");
    expect(chargeOf("A")).toMatchObject({ refundedCents: 1000 });
    expect(chargeRefundState(chargeOf("A") as never)).toBe("PARTIAL");
    expect(chargeOf("B").refundedCents).toBe(0);
    expect(balance("club-a")).toBe(PAID_CENTS - 1000);
    expect((await apply(refundEvent({ eventId: "WH-r2", refundId: "RF2", value: "16.06" }))).outcome).toBe("REFUND_APPLIED");
    expect(chargeRefundState(chargeOf("A") as never)).toBe("FULL");
    expect(balance("club-a")).toBe(0);
    expect(balance("club-b")).toBe(PAID_CENTS);
  });

  it("counts a refund once, however many of its events arrive", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "WH-r1", refundId: "RF1" }))).outcome).toBe("REFUND_APPLIED");
    expect((await apply(refundEvent({ eventId: "WH-r1b", refundId: "RF1" }))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(refundEvent({ eventId: "WH-r1", refundId: "RF1" }))).outcome).toBe("ALREADY_APPLIED");
    expect(chargeOf("A").refundedCents).toBe(1000);
    expect(db.refunds).toHaveLength(1);
  });

  it("counts a reversal like a refund, once, and a refund only once it has completed", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "WH-pend", refundId: "RFP", status: "PENDING" }))).outcome).toBe("REFUND_NOT_COMPLETED");
    expect(chargeOf("A").refundedCents).toBe(0);
    expect((await apply(refundEvent({ eventId: "WH-rev", refundId: "REV1", type: "PAYMENT.CAPTURE.REVERSED", status: "COMPLETED", value: "5.00" }))).outcome).toBe("REFUND_APPLIED");
    expect(chargeOf("A").refundedCents).toBe(500);
  });

  it("never lets a refund in club B's account reach club A's charge", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "WH-wrong", refundId: "RFW", merchant: MERCHANT.B }))).outcome).toBe("MERCHANT_MISMATCH");
    expect(chargeOf("A").refundedCents).toBe(0);
    expect(db.refunds).toHaveLength(0);
  });

  it("keeps a refund that would pass what was paid out of the total and raises it", async () => {
    await payAndConfirm("A");
    const result = await apply(refundEvent({ eventId: "WH-big", refundId: "RFBIG", value: "30.00" }));
    expect(result).toMatchObject({ outcome: "REFUND_EXCEEDS_PAYMENT", review: { reason: "REFUND_EXCEEDS_PAYMENT" } });
    expect(chargeOf("A").refundedCents).toBe(0);
  });

  it("refuses a refund in another currency, and ignores one for a payment it does not know", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "WH-eur", refundId: "RFE", currency: "EUR" }))).outcome).toBe("AMOUNT_MISMATCH");
    expect((await apply(refundEvent({ eventId: "WH-unk", refundId: "RFU", captureId: "NEVEROURS0001" }))).outcome).toBe("UNMATCHED");
    expect(chargeOf("A").refundedCents).toBe(0);
  });

  it("keeps the ledger off for a club without one, and never shows a refund without its payment", async () => {
    db.features.splice(db.features.findIndex((f) => f.organizationId === "club-a" && f.featureKey === "club-ledger"), 1);
    await payAndConfirm("A");
    expect(db.ledger.filter((l) => l.organizationId === "club-a")).toHaveLength(0);
    await apply(refundEvent({ eventId: "WH-r1" }));
    expect(chargeOf("A").refundedCents).toBe(1000);
    expect(db.ledger.filter((l) => l.organizationId === "club-a")).toHaveLength(0);
  });

  describe("a refund that arrives before its payment (the PayPal route asks for a retry)", () => {
    it("is not recorded, so PayPal sends it again, and is counted once the payment has been applied", async () => {
      await pay("A");
      const refund = refundEvent({ eventId: "WH-early", refundId: "RF-EARLY" });
      await expect(early(refund)).rejects.toBeInstanceOf(ClubRefundAwaitingPaymentError);
      expect(db.events).toHaveLength(0);
      expect(db.refunds).toHaveLength(0);
      await expect(early(refund)).rejects.toMatchObject({ refundId: "RF-EARLY", completed: true });
      expect((await apply(captureEvent("A"))).outcome).toBe("APPLIED");
      expect((await early(refund)).outcome).toBe("REFUND_APPLIED");
      expect(chargeOf("A")).toMatchObject({ refundedCents: 1000 });
      expect((await early(refund)).outcome).toBe("ALREADY_APPLIED");
    });

    it("without the retry option, the same refund is a plain unmatched record (the Square and Stripe behavior is unchanged)", async () => {
      await pay("A");
      expect((await apply(refundEvent({ eventId: "WH-plain" }))).outcome).toBe("UNMATCHED");
    });

    it("reports a refund that is not completed as not completed, so it is not alerted on", async () => {
      await pay("A");
      await expect(early(refundEvent({ eventId: "WH-pend", status: "PENDING" }))).rejects.toMatchObject({ completed: false });
    });

    it("stays a quiet ignore for a merchant we do not know, and for a merchant with no order waiting", async () => {
      await pay("A");
      expect((await early(refundEvent({ eventId: "WH-foreign", merchant: "UNKNOWNMERCH1" }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "WH-other", merchant: MERCHANT.B }))).outcome).toBe("UNMATCHED");
      expect(db.events).toHaveLength(2);
    });

    it("is not held back for a refund the open order cannot be: another currency, a larger amount, or an order far older", async () => {
      await pay("A");
      expect((await early(refundEvent({ eventId: "WH-eur", refundId: "R-EUR", currency: "EUR" }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "WH-big", refundId: "R-BIG", value: "26.07" }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "WH-old", refundId: "R-OLD", created: new Date(NOW.getTime() + 25 * 3_600_000) }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "WH-before", refundId: "R-BEFORE", created: new Date(NOW.getTime() - 3_600_000) }))).outcome).toBe("UNMATCHED");
      expect(db.events).toHaveLength(4);
    });

    it("is not held back by a leftover order on a connection that was disconnected", async () => {
      await pay("A");
      db.connections.find((c) => c.id === "conn-A")!.status = "DISCONNECTED";
      expect((await early(refundEvent({ eventId: "WH-disc", refundId: "R-DISC" }))).outcome).toBe("UNMATCHED");
    });

    it("stops being held once the waiting order has been closed", async () => {
      await pay("A");
      const refund = refundEvent({ eventId: "WH-exp", refundId: "R-EXP" });
      await expect(early(refund)).rejects.toBeInstanceOf(ClubRefundAwaitingPaymentError);
      attemptFor("A").status = "CANCELED";
      attemptFor("A").activeChargeKey = null;
      expect((await early(refund)).outcome).toBe("UNMATCHED");
    });

    it("is recorded as unmatched, with the review for a completed refund, once it is more than 72 hours old", async () => {
      await pay("A");
      const later = new Date(NOW.getTime() + 80 * 3_600_000);
      const result = await early(refundEvent({ eventId: "WH-72", refundId: "R-72" }), later);
      expect(result).toMatchObject({ outcome: "UNMATCHED", review: { attemptId: attemptFor("A").id, reason: "REFUND_BEFORE_PAYMENT" } });
      expect(await early(refundEvent({ eventId: "WH-72p", refundId: "R-72P", status: "PENDING" }), later)).toMatchObject({ outcome: "UNMATCHED", review: null });
    });

    it("stays a quiet ignore once the order was paid and the refund names some other payment", async () => {
      await payAndConfirm("A");
      expect((await early(refundEvent({ eventId: "WH-unrelated", captureId: "NEVEROURS0001" }))).outcome).toBe("UNMATCHED");
    });
  });
});

describe("an event that names no merchant", () => {
  const bare = (id: "A" | "B") => parsePayPalClubWebhook({
    id: "WH-bare", event_type: "PAYMENT.CAPTURE.COMPLETED", create_time: NOW.toISOString(),
    resource: { id: captureIdOf(id), status: "COMPLETED", amount: { currency_code: "USD", value: "26.06" }, custom_id: attemptFor(id).id, supplementary_data: { related_ids: { order_id: orderIdOf(id) } } },
  });

  it("is matched to a merchant only when PayPal says the capture is theirs", async () => {
    await pay("A");
    const event = bare("A");
    processor.confirmCaptureOwner.mockResolvedValue(MERCHANT.A);
    await resolveMissingMerchant(event, { processor });
    expect(processor.confirmCaptureOwner).toHaveBeenCalledWith({ captureId: captureIdOf("A"), accountId: MERCHANT.A });
    expect(event.event.merchantId).toBe(MERCHANT.A);
    expect((await apply(event.event)).outcome).toBe("APPLIED");
  });

  it("does not ask PayPal about an event that was already recorded", async () => {
    await pay("A");
    const event = bare("A");
    db.events.push({ id: "seen", providerEventId: event.event.eventId, eventType: event.event.eventType });
    await resolveMissingMerchant(event, { processor });
    expect(processor.confirmCaptureOwner).not.toHaveBeenCalled();
    expect(event.event.merchantId).toBeNull();
  });

  it("stays unmatched when PayPal does not know the capture for that merchant, or cannot be asked", async () => {
    await pay("A");
    for (const answer of [null, "reject"] as const) {
      const event = bare("A");
      if (answer === null) processor.confirmCaptureOwner.mockResolvedValue(null);
      else processor.confirmCaptureOwner.mockRejectedValue(new Error("network"));
      await resolveMissingMerchant(event, { processor });
      expect(event.event.merchantId).toBeNull();
      expect((await apply(event.event)).outcome).toBe("UNMATCHED");
      db.events.length = 0;
    }
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("finds the merchant of a refund that came before its payment among the orders it could be, so it is held back", async () => {
    await pay("A");
    await pay("B");
    processor.confirmCaptureOwner.mockImplementation(async ({ accountId }: { accountId: string }) => (accountId === MERCHANT.A ? MERCHANT.A : null));
    const refund = parsePayPalClubWebhook({
      id: "WH-bare-refund", event_type: "PAYMENT.CAPTURE.REFUNDED", create_time: new Date(NOW.getTime() + 3_600_000).toISOString(),
      resource: { id: "RF-BARE", status: "COMPLETED", amount: { currency_code: "USD", value: "10.00" }, links: [{ rel: "up", href: `https://api.sandbox.paypal.com/v2/payments/captures/${captureIdOf("A")}` }] },
    });
    await resolveMissingMerchant(refund, { processor });
    expect(refund.event.merchantId).toBe(MERCHANT.A);
    await expect(early(refund.event)).rejects.toBeInstanceOf(ClubRefundAwaitingPaymentError);
  });
});

describe("closing the open PayPal orders of a paused or disconnected connection", () => {
  it("closes that connection's orders that are still open, and only those", async () => {
    await pay("A");
    await pay("B");
    expect(await closeOpenPayPalOrders("conn-A", NOW)).toBe(1);
    expect(attemptFor("A")).toMatchObject({ status: "CANCELED", activeChargeKey: null, payerEmail: null });
    expect(attemptFor("B").status).toBe("PROCESSING");
    expect(await closeOpenPayPalOrders("conn-A", NOW)).toBe(0);
  });

  it("leaves a paid attempt alone, and a payer who then comes back cannot be charged", async () => {
    await payAndConfirm("A");
    expect(await closeOpenPayPalOrders("conn-A", NOW)).toBe(0);
    expect(attemptFor("A").status).toBe("SUCCEEDED");
    await pay("B");
    db.connections.find((c) => c.id === "conn-B")!.status = "PAUSED";
    await closeOpenPayPalOrders("conn-B", NOW);
    expect(await capturePayPalOrder({ attemptId: attemptFor("B").id, orderId: orderIdOf("B") }, { processor, now: NOW })).toBe("FAILED");
    expect(processor.capturePayment).not.toHaveBeenCalled();
  });

  it("still counts a capture that was already in flight when the club was switched off", async () => {
    await pay("A");
    await closeOpenPayPalOrders("conn-A", NOW);
    expect((await apply(captureEvent("A"))).outcome).toBe("APPLIED");
    expect(chargeOf("A").status).toBe("PAID");
  });
});

describe("settling a PayPal payment by lookup", () => {
  const later = new Date(NOW.getTime() + 2 * 3_600_000);

  it("captures an order that was approved but never captured, once", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(openOrder("A", "APPROVED"));
    processor.capturePayment.mockResolvedValue(capturedOrder("A"));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(1);
    expect(chargeOf("A").status).toBe("PAID");
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(0);
    expect(processor.capturePayment).toHaveBeenCalledTimes(1);
  });

  it("counts a capture whose webhook never came, through the same rules", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(capturedOrder("A"));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(1);
    expect(chargeOf("A").status).toBe("PAID");
    expect(attemptFor("A").providerPaymentId).toBe(captureIdOf("A"));
  });

  it("does not look at an order that is not an hour old yet, or settle one that names another attempt or amount", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(capturedOrder("A"));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: NOW })).toBe(0);
    processor.getPayment.mockResolvedValue(capturedOrder("A", { referenceId: "another-attempt" }));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(0);
    processor.getPayment.mockResolvedValue(capturedOrder("A", { amountCents: 1 }));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(0);
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("closes an order nobody approved once PayPal's own window has passed, and leaves a recent one alone", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(openOrder("A"));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(0);
    expect(attemptFor("A").status).toBe("PROCESSING");
    const muchLater = new Date(NOW.getTime() + 5 * 3_600_000);
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: muchLater })).toBe(1);
    expect(attemptFor("A")).toMatchObject({ status: "CANCELED", activeChargeKey: null });
  });

  it("leaves the attempt alone when PayPal cannot be reached", async () => {
    await pay("A");
    processor.getPayment.mockRejectedValue(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "down", true));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor, now: later })).toBe(0);
    expect(attemptFor("A").status).toBe("PROCESSING");
  });
});

describe("the shared card availability for a club", () => {
  it("says PayPal for a PayPal club, and whether the server can take that payment", async () => {
    expect(await getClubCardAvailability("club-a")).toEqual({ available: true, provider: "PAYPAL", providerReady: true });
    vi.stubEnv("PAYPAL_PARTNER_WEBHOOK_ID", "");
    expect(await getClubCardAvailability("club-a")).toEqual({ available: true, provider: "PAYPAL", providerReady: false });
  });

  it("is not available for a paused, pending or disconnected connection", async () => {
    for (const status of ["PAUSED", "PENDING_APPROVAL", "DISCONNECTED"]) {
      db.connections[0]!.status = status;
      expect((await getClubCardAvailability("club-a")).available).toBe(false);
    }
  });
});
