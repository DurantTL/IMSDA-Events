import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 4 (#2096): paying a club charge through Stripe, the connected-account webhook, refunds and
 * ledger lines, and settling by lookup, with two connected clubs so one club's event can be tried against the other. The
 * database is a small in-memory fake and Stripe is a stub: no HTTP happens. These are the same rules the Square path is held
 * to (`club-card-payments-2094-checkout`, `club-card-refunds-2095`), run on Stripe's events. Synthetic data only.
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
vi.mock("@/modules/club-payments/charge-alerts", () => ({ alertClubPaymentNeedsReview: alerts.review }));

import { hashOpaqueToken } from "@/modules/access/tokens";
import { getClubCardAvailability } from "@/modules/club-payments/availability";
import { loadPublicClubCharge, startClubCardPayment } from "@/modules/club-payments/charge-checkout";
import { reconcileStaleClubAttempts } from "@/modules/club-payments/charge-reconcile";
import { chargeRefundState } from "@/modules/club-payments/charge-domain";
import { ClubRefundAwaitingPaymentError, processClubCardWebhook } from "@/modules/club-payments/charge-webhook";
import { expireOpenStripeCheckouts } from "@/modules/club-payments/stripe-expire";
import { parseStripeClubWebhook } from "@/modules/club-payments/stripe-club-webhook";
import { sealAccessToken } from "@/modules/club-payments/token-store";
import { SquareAdapterError } from "@/modules/payments/square-http";

const NOW = new Date("2026-12-10T15:00:00Z");
const PAID_CENTS = 2606;
const TOKEN_A = "A".repeat(43);
const TOKEN_B = "B".repeat(43);
/** One request key per club, and a second for the same club's later visit. */
const KEY_A = "11111111-1111-4111-8111-111111111111";
const KEY_B = "22222222-2222-4222-8222-222222222222";
const KEY_A2 = "33333333-3333-4333-8333-333333333333";
const ACCOUNT = { A: "acct_synthA", B: "acct_synthB" } as const;
const STRIPE_ENV = {
  STRIPE_CONNECT_SECRET_KEY: "sk_test_syntheticSecretKey123",
  STRIPE_CONNECT_CLIENT_ID: "ca_syntheticClientId123",
  STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_syntheticSigningSecret123",
  APP_BASE_URL: "https://events.example.test",
};

function seedClub(id: "A" | "B", options: { account?: string; ledger?: boolean } = {}) {
  const orgId = `club-${id.toLowerCase()}`;
  const account = options.account ?? ACCOUNT[id];
  db.orgs[orgId] = { id: orgId, name: `Test Club ${id}`, type: "CLUB", isActive: true };
  db.features.push({ organizationId: orgId, featureKey: "card-payments" });
  if (options.ledger !== false) db.features.push({ organizationId: orgId, featureKey: "club-ledger" });
  db.connections.push({
    id: `conn-${id}`,
    organizationId: orgId,
    provider: "STRIPE",
    status: "APPROVED",
    providerAccountId: account,
    providerLocationId: account,
    sealedAccessToken: sealAccessToken(`conn-${id}`, `club-${id}-access-token-synthetic`),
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
const pay = (id: "A" | "B", requestKey = id === "A" ? KEY_A : KEY_B, extra: Record<string, unknown> = {}) =>
  startClubCardPayment(tokenOf(id), { requestKey, payerEmail: "payer@example.test", ...extra } as never, { processor, now: NOW });
const attemptFor = (id: "A" | "B") => db.attempts.find((a) => a.chargeId === `charge-${id}`)!;
const chargeOf = (id: "A" | "B") => db.charges.find((c) => c.id === `charge-${id}`)!;
const balance = (orgId: string) => db.ledger.filter((l) => l.organizationId === orgId && !l.voidedAt).reduce((sum, l) => sum + (l.kind === "INCOME" ? l.amountCents : -l.amountCents), 0);

type Checkout = { sessionId: string; account: string };
const sessionOf = (id: "A" | "B"): Checkout => ({ sessionId: `cs_test_${id}`, account: db.connections.find((c) => c.id === `conn-${id}`)!.providerAccountId });

/** What Stripe says about a checkout that is still open. */
function openSession(id: "A" | "B") {
  return { id: `cs_test_${id}`, status: "OPEN", amountCents: PAID_CENTS, currency: "USD", locationId: ACCOUNT[id], referenceId: attemptFor(id).id, paymentIntentId: null, checkoutUrl: `https://checkout.stripe.com/c/pay/cs_test_${id}` };
}

function checkoutResult(request: { referenceId: string; accountId?: string; amountCents: number }, number: number) {
  return {
    id: `cs_test_${number}`,
    status: "OPEN",
    amountCents: request.amountCents,
    currency: "USD",
    locationId: request.accountId ?? null,
    referenceId: request.referenceId,
    paymentIntentId: null,
    checkoutUrl: `https://checkout.stripe.com/c/pay/cs_test_${number}`,
  };
}

/** A connected-account Stripe event for one club's checkout, parsed the way the webhook route parses it. */
function sessionEvent(id: "A" | "B", input: { eventId?: string; type?: string; account?: string; status?: string; paymentStatus?: string; amount?: number; currency?: string; reference?: string; paymentIntent?: string | null } = {}) {
  return parseStripeClubWebhook({
    id: input.eventId ?? `evt_pay_${id}`,
    type: input.type ?? "checkout.session.completed",
    account: input.account ?? sessionOf(id).account,
    created: Math.floor(NOW.getTime() / 1000),
    livemode: false,
    data: {
      object: {
        id: attemptFor(id).providerPaymentId?.startsWith("cs_") ? attemptFor(id).providerPaymentId : `cs_test_${id}`,
        mode: "payment",
        status: input.status ?? "complete",
        payment_status: input.paymentStatus ?? "paid",
        amount_total: input.amount ?? PAID_CENTS,
        currency: input.currency ?? "usd",
        client_reference_id: input.reference ?? attemptFor(id).id,
        payment_intent: input.paymentIntent === undefined ? `pi_synth_${id}` : input.paymentIntent,
      },
    },
  }).event;
}

function refundEvent(input: { eventId: string; refundId?: string; paymentIntent?: string | null; account?: string; status?: string; amount?: number; type?: string; currency?: string; created?: Date }) {
  return parseStripeClubWebhook({
    id: input.eventId,
    type: input.type ?? "refund.updated",
    account: input.account ?? ACCOUNT.A,
    created: Math.floor((input.created ?? new Date(NOW.getTime() + 60 * 60 * 1000)).getTime() / 1000),
    livemode: false,
    data: { object: { id: input.refundId ?? "re_1", object: "refund", status: input.status ?? "succeeded", amount: input.amount ?? 1000, currency: input.currency ?? "usd", payment_intent: input.paymentIntent === undefined ? "pi_synth_A" : input.paymentIntent } },
  }).event;
}

const apply = (event: ReturnType<typeof sessionEvent>) => processClubCardWebhook(event, "hash", NOW);

/** Starts a checkout for the club and has Stripe confirm it, so the charge is paid. */
async function payAndConfirm(id: "A" | "B") {
  await pay(id);
  return apply(sessionEvent(id));
}

beforeEach(() => {
  vi.clearAllMocks();
  processor.createPayment.mockReset();
  processor.getPayment.mockReset();
  vi.unstubAllEnvs();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const [key, value] of Object.entries(STRIPE_ENV)) vi.stubEnv(key, value);
  for (const list of [db.features, db.connections, db.charges, db.attempts, db.events, db.refunds, db.ledger, db.outbox, db.audit]) list.length = 0;
  for (const key of Object.keys(db.orgs)) delete db.orgs[key];
  db.seq = 0;
  seedClub("A");
  seedClub("B");
  // The first checkout of each test is the club's own named session, so events can name it.
  processor.createPayment.mockImplementation(async (request: { referenceId: string; accountId?: string; amountCents: number }) => {
    const id = request.accountId === ACCOUNT.B ? "B" : "A";
    return { ...checkoutResult(request, 0), id: `cs_test_${id}`, checkoutUrl: `https://checkout.stripe.com/c/pay/cs_test_${id}` };
  });
});

describe("the pay page", () => {
  it("offers Stripe's hosted page for a Stripe club, and shows nothing about the account", async () => {
    const view = await loadPublicClubCharge(TOKEN_A);
    expect(view).toMatchObject({ clubName: "Test Club A", quote: { amountCents: 2500, surchargeCents: 106, totalCents: 2606 }, state: { available: true, provider: "STRIPE", stripe: { mode: "test" } } });
    const text = JSON.stringify(view);
    expect(text).not.toContain(ACCOUNT.A);
    expect(text).not.toContain("access-token");
    expect(text).not.toContain("sk_test");
    expect(text).not.toContain("Test Club B");
  });

  it.each(["PAUSED", "DISCONNECTED", "PENDING_APPROVAL"])("has no card option when the club's connection is %s", async (status) => {
    db.connections[0]!.status = status;
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    expect((await loadPublicClubCharge(TOKEN_B))!.state.available).toBe(true);
  });

  it("has no card option when Stripe's settings or its signing secret are not set, or the feature is off", async () => {
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", "");
    expect((await loadPublicClubCharge(TOKEN_A))!.state).toMatchObject({ available: false, reason: "NOT_CONFIGURED" });
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", STRIPE_ENV.STRIPE_CONNECT_WEBHOOK_SECRET);
    vi.stubEnv("STRIPE_CONNECT_SECRET_KEY", "");
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    vi.stubEnv("STRIPE_CONNECT_SECRET_KEY", STRIPE_ENV.STRIPE_CONNECT_SECRET_KEY);
    db.features.splice(db.features.findIndex((f) => f.organizationId === "club-a" && f.featureKey === "card-payments"), 1);
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
  });

  it("refuses a live key unless production is switched on", async () => {
    vi.stubEnv("STRIPE_CONNECT_SECRET_KEY", "sk_live_syntheticLiveKey123");
    expect((await loadPublicClubCharge(TOKEN_A))!.state.available).toBe(false);
    vi.stubEnv("STRIPE_CONNECT_ENABLE_PRODUCTION", "true");
    expect((await loadPublicClubCharge(TOKEN_A))!.state).toMatchObject({ available: true, provider: "STRIPE", stripe: { mode: "live" } });
  });
});

describe("starting a Stripe payment", () => {
  it("makes a checkout on the club's own account, sends the payer to Stripe, and counts nothing as paid", async () => {
    const result = await pay("A");
    expect(result).toMatchObject({ outcome: "CONFIRMING", redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_A" });
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
    expect(processor.createPayment.mock.calls[0]![0]).toMatchObject({
      accountId: ACCOUNT.A,
      returnPath: `/pay/club/${TOKEN_A}`,
      amountCents: PAID_CENTS,
      referenceId: attemptFor("A").id,
      buyerEmail: "payer@example.test",
      sourceId: "",
    });
    expect(attemptFor("A")).toMatchObject({
      provider: "STRIPE",
      environment: "test",
      providerAccountId: ACCOUNT.A,
      providerLocationId: ACCOUNT.A,
      providerPaymentId: "cs_test_A",
      status: "PROCESSING",
      amountCents: PAID_CENTS,
      surchargeCents: 106,
    });
    expect(chargeOf("A")).toMatchObject({ status: "OPEN", paidCents: null });
  });

  it("uses each club's own account: club B's checkout is made on B's, never A's", async () => {
    await pay("A");
    await pay("B");
    expect(processor.createPayment.mock.calls.map((call) => call[0].accountId)).toEqual([ACCOUNT.A, ACCOUNT.B]);
    expect(attemptFor("B")).toMatchObject({ providerAccountId: ACCOUNT.B, organizationId: "club-b" });
    expect(db.attempts).toHaveLength(2);
  });

  it("takes no card token for Stripe, but still refuses a Square club that sends none", async () => {
    expect((await pay("A")).outcome).toBe("CONFIRMING");
    db.connections[1]!.provider = "SQUARE";
    vi.stubEnv("SQUARE_OAUTH_APPLICATION_ID", "sandbox-sq0idb-synthetic");
    vi.stubEnv("SQUARE_OAUTH_APPLICATION_SECRET", "secret");
    vi.stubEnv("SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY", "key");
    await expect(pay("B")).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
    expect(db.attempts.filter((a) => a.chargeId === "charge-B")).toHaveLength(0);
  });

  it("answers the same request key again from the stored checkout, without a second one", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(openSession("A"));
    const again = await pay("A");
    expect(again).toMatchObject({ outcome: "CONFIRMING", redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_A" });
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
    expect(processor.getPayment).toHaveBeenCalledWith({ accessToken: "", paymentId: "cs_test_A", accountId: ACCOUNT.A });
    expect(db.attempts).toHaveLength(1);
  });

  it("lets a payer who left Stripe's page pick the same checkout back up with a new request key", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(openSession("A"));
    const again = await pay("A", KEY_A2, { payerEmail: "second@example.test" });
    expect(again).toMatchObject({ outcome: "CONFIRMING", redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_A" });
    expect(processor.createPayment).toHaveBeenCalledTimes(1);
    expect(db.attempts).toHaveLength(1);
    // The receipt goes to the person paying now, kept on our side.
    expect(attemptFor("A").payerEmail).toBe("second@example.test");
  });

  it("tells the pay page when a Stripe checkout is still open, rather than saying the payment was sent", async () => {
    expect(await loadPublicClubCharge(TOKEN_A)).toMatchObject({ confirming: false, stripeCheckoutOpen: false });
    await pay("A");
    expect(attemptFor("A").providerStatus).toBe("OPEN");
    expect(await loadPublicClubCharge(TOKEN_A)).toMatchObject({ confirming: true, stripeCheckoutOpen: true });
    // Once Stripe reports it as paid but not yet confirmed to us, it is no longer an open checkout.
    attemptFor("A").providerStatus = "PENDING";
    expect(await loadPublicClubCharge(TOKEN_A)).toMatchObject({ confirming: true, stripeCheckoutOpen: false });
    // Another club is unaffected.
    expect(await loadPublicClubCharge(TOKEN_B)).toMatchObject({ confirming: false, stripeCheckoutOpen: false });
  });

  it("ends the open Stripe checkouts of a connection on request, on that connection's account only, and never throws", async () => {
    await pay("A");
    await pay("B");
    const expirer = { createPayment: vi.fn(), getPayment: vi.fn(), expirePayment: vi.fn(async () => undefined) };
    expect(await expireOpenStripeCheckouts("conn-A", { processor: expirer })).toBe(1);
    expect(expirer.expirePayment).toHaveBeenCalledTimes(1);
    expect(expirer.expirePayment).toHaveBeenCalledWith({ paymentId: "cs_test_A", accountId: ACCOUNT.A });
    expirer.expirePayment.mockRejectedValueOnce(new Error("network"));
    await expect(expireOpenStripeCheckouts("conn-B", { processor: expirer })).resolves.toBe(1);
    await expect(expireOpenStripeCheckouts("conn-B", { processor: null })).resolves.toBe(0);
  });

  it("does not hand out the checkout once the club is paused", async () => {
    await pay("A");
    db.connections[0]!.status = "PAUSED";
    await expect(pay("A", KEY_A2)).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
    await expect(pay("A")).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
  });

  it("frees the charge when the checkout it finds has expired, so the payer can start again", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue({ id: "cs_test_A", status: "CANCELED", amountCents: PAID_CENTS, currency: "USD", locationId: ACCOUNT.A, referenceId: attemptFor("A").id, paymentIntentId: null, checkoutUrl: null });
    await expect(pay("A", KEY_A2)).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
    expect(attemptFor("A")).toMatchObject({ status: "CANCELED", activeChargeKey: null });
    expect(chargeOf("A").status).toBe("OPEN");
    processor.createPayment.mockImplementationOnce(async (request: { referenceId: string; accountId?: string; amountCents: number }) => ({ ...checkoutResult(request, 0), id: "cs_test_A2", checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_A2" }));
    expect((await pay("A", KEY_A2)).redirectUrl).toBe("https://checkout.stripe.com/c/pay/cs_test_A2");
  });

  it("keeps the attempt, and says so, when Stripe may or may not have the checkout; a definite no frees the charge", async () => {
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    await expect(pay("A")).rejects.toMatchObject({ code: "PAYMENT_UNCERTAIN" });
    expect(attemptFor("A")).toMatchObject({ status: "PROCESSING", providerPaymentId: null });
    processor.createPayment.mockRejectedValueOnce(new SquareAdapterError("SQUARE_REQUEST_REJECTED", "x", false, "parameter_invalid_integer"));
    await expect(pay("B")).rejects.toMatchObject({ code: "PAYMENT_FAILED" });
    expect(attemptFor("B")).toMatchObject({ status: "FAILED", activeChargeKey: null });
  });
});

describe("the signed Stripe webhook", () => {
  it("counts a paid checkout once: the charge is paid, a receipt is queued and the ledger has the payment", async () => {
    await pay("A");
    const result = await apply(sessionEvent("A"));
    expect(result.outcome).toBe("APPLIED");
    expect(chargeOf("A")).toMatchObject({ status: "PAID", paidCents: PAID_CENTS, paidByAttemptId: attemptFor("A").id });
    expect(attemptFor("A")).toMatchObject({ status: "SUCCEEDED", providerPaymentId: "pi_synth_A", activeChargeKey: null, payerEmail: null });
    expect(db.outbox).toHaveLength(1);
    expect(db.ledger).toEqual([expect.objectContaining({ organizationId: "club-a", kind: "INCOME", amountCents: PAID_CENTS, idempotencyKey: `card-payment:${attemptFor("A").id}` })]);
    expect(JSON.stringify(db.audit)).not.toContain("payer@example.test");
    // Club B is untouched.
    expect(chargeOf("B")).toMatchObject({ status: "OPEN" });
  });

  it("does not count a repeat: the same event id, or the same payment seen in another event", async () => {
    await pay("A");
    await apply(sessionEvent("A"));
    expect((await apply(sessionEvent("A"))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(sessionEvent("A", { eventId: "evt_late", type: "checkout.session.async_payment_succeeded" }))).outcome).toBe("ALREADY_APPLIED");
    expect(db.events.filter((e) => e.providerEventId === "evt_pay_A")).toHaveLength(1);
    expect(db.outbox).toHaveLength(1);
    expect(db.ledger).toHaveLength(1);
    expect(chargeOf("A").paidCents).toBe(PAID_CENTS);
  });

  it("never lets a late expiry or failure undo a payment that was counted", async () => {
    await pay("A");
    await apply(sessionEvent("A"));
    expect((await apply(sessionEvent("A", { eventId: "evt_failed", type: "checkout.session.async_payment_failed", paymentStatus: "unpaid" }))).outcome).toBe("ALREADY_APPLIED");
    // An expiry names no payment intent, so it does not even match the paid attempt.
    expect((await apply(sessionEvent("A", { eventId: "evt_expired", type: "checkout.session.expired", status: "expired", paymentStatus: "unpaid", paymentIntent: null }))).outcome).toBe("UNMATCHED");
    expect(chargeOf("A").status).toBe("PAID");
    expect(attemptFor("A").status).toBe("SUCCEEDED");
  });

  it("ignores an event from the wrong account: club B's account cannot pay club A's charge", async () => {
    await pay("A");
    await pay("B");
    const result = await apply(sessionEvent("A", { account: ACCOUNT.B }));
    expect(result.outcome).toBe("MERCHANT_MISMATCH");
    expect(chargeOf("A").status).toBe("OPEN");
    expect(chargeOf("B").status).toBe("OPEN");
    expect(attemptFor("A").status).toBe("PROCESSING");
    expect(db.ledger).toHaveLength(0);
    expect(db.outbox).toHaveLength(0);
  });

  it("ignores an event that names no account, or an attempt that does not exist", async () => {
    await pay("A");
    const noAccount = parseStripeClubWebhook({ id: "evt_none", type: "checkout.session.completed", created: 1, data: { object: { id: "cs_test_A", mode: "payment", status: "complete", payment_status: "paid", amount_total: PAID_CENTS, currency: "usd", client_reference_id: attemptFor("A").id, payment_intent: "pi_x" } } }).event;
    expect((await apply(noAccount)).outcome).toBe("UNMATCHED");
    expect((await apply(sessionEvent("A", { eventId: "evt_ref", reference: "no-such-attempt" }))).outcome).toBe("UNMATCHED");
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("keeps a payment whose amount or currency differs out of the count and raises it to staff", async () => {
    await pay("A");
    const amount = await apply(sessionEvent("A", { eventId: "evt_amount", amount: 100 }));
    expect(amount).toMatchObject({ outcome: "AMOUNT_MISMATCH", review: { reason: "AMOUNT_MISMATCH" } });
    const currency = await apply(sessionEvent("A", { eventId: "evt_currency", currency: "eur" }));
    expect(currency.outcome).toBe("AMOUNT_MISMATCH");
    expect(chargeOf("A")).toMatchObject({ status: "OPEN", paidCents: null });
    expect(attemptFor("A").status).toBe("PROCESSING");
    expect(db.ledger).toHaveLength(0);
  });

  it("waits on a checkout that is not paid yet, then counts it when it is", async () => {
    await pay("A");
    expect((await apply(sessionEvent("A", { eventId: "evt_wait", paymentStatus: "unpaid" }))).outcome).toBe("PROGRESS");
    expect(attemptFor("A")).toMatchObject({ status: "PROCESSING", providerPaymentId: "pi_synth_A" });
    expect(chargeOf("A").status).toBe("OPEN");
    expect((await apply(sessionEvent("A", { eventId: "evt_done", type: "checkout.session.async_payment_succeeded" }))).outcome).toBe("APPLIED");
    expect(chargeOf("A").status).toBe("PAID");
  });

  it("frees the charge when the checkout expires unpaid", async () => {
    await pay("A");
    const result = await apply(sessionEvent("A", { eventId: "evt_exp", type: "checkout.session.expired", status: "expired", paymentStatus: "unpaid", paymentIntent: null }));
    expect(result.outcome).toBe("FAILED_PAYMENT");
    expect(attemptFor("A")).toMatchObject({ status: "CANCELED", activeChargeKey: null });
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("tells two clubs on one Stripe account apart by the reference, not the account", async () => {
    db.connections.length = 0;
    db.charges.length = 0;
    for (const key of Object.keys(db.orgs)) delete db.orgs[key];
    db.features.length = 0;
    seedClub("A", { account: "acct_shared" });
    seedClub("B", { account: "acct_shared" });
    processor.createPayment.mockImplementation(async (request: { referenceId: string; accountId?: string; amountCents: number }) => ({ ...checkoutResult(request, 0), id: `cs_for_${request.referenceId}` }));
    await pay("A");
    await pay("B");
    const event = parseStripeClubWebhook({ id: "evt_shared", type: "checkout.session.completed", account: "acct_shared", created: 1, data: { object: { id: attemptFor("A").providerPaymentId, mode: "payment", status: "complete", payment_status: "paid", amount_total: PAID_CENTS, currency: "usd", client_reference_id: attemptFor("A").id, payment_intent: "pi_shared_A" } } }).event;
    expect((await apply(event)).outcome).toBe("APPLIED");
    expect(chargeOf("A").status).toBe("PAID");
    expect(chargeOf("B").status).toBe("OPEN");
  });

  it("raises a payment for a charge that was cancelled meanwhile, and does not count it", async () => {
    await pay("A");
    chargeOf("A").status = "CANCELLED";
    const result = await apply(sessionEvent("A"));
    expect(result).toMatchObject({ outcome: "CHARGE_CANCELLED", review: { reason: "CHARGE_CANCELLED" } });
    expect(chargeOf("A").paidCents).toBeNull();
    expect(db.ledger).toHaveLength(0);
  });

  it("answers an event type it does not use with nothing to do", async () => {
    await pay("A");
    const event = parseStripeClubWebhook({ id: "evt_other", type: "charge.refunded", account: ACCOUNT.A, created: 1, data: { object: { id: "ch_1" } } }).event;
    expect((await apply(event)).outcome).toBe("IGNORED");
  });
});

describe("refunds on a Stripe club charge", () => {
  it("shows a partial refund, then a full one, on the right charge only, and the ledger follows", async () => {
    await payAndConfirm("A");
    await payAndConfirm("B");
    expect((await apply(refundEvent({ eventId: "evt_r1", refundId: "re_1", amount: 1000 }))).outcome).toBe("REFUND_APPLIED");
    expect(chargeOf("A")).toMatchObject({ refundedCents: 1000, paidCents: PAID_CENTS });
    expect(chargeRefundState(chargeOf("A") as Parameters<typeof chargeRefundState>[0])).toBe("PARTIAL");
    expect((await apply(refundEvent({ eventId: "evt_r2", refundId: "re_2", amount: PAID_CENTS - 1000 }))).outcome).toBe("REFUND_APPLIED");
    expect(chargeRefundState(chargeOf("A") as Parameters<typeof chargeRefundState>[0])).toBe("FULL");
    expect(chargeOf("A").status).toBe("PAID");
    expect(chargeOf("B")).toMatchObject({ refundedCents: 0, status: "PAID" });
    expect(balance("club-a")).toBe(0);
    expect(balance("club-b")).toBe(PAID_CENTS);
    expect(db.ledger.filter((l) => l.kind === "EXPENSE")).toHaveLength(2);
  });

  it("counts a refund once, however many of its events arrive", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "evt_r1", type: "refund.created" }))).outcome).toBe("REFUND_APPLIED");
    expect((await apply(refundEvent({ eventId: "evt_r2", type: "refund.updated" }))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(refundEvent({ eventId: "evt_r3", type: "charge.refund.updated" }))).outcome).toBe("ALREADY_APPLIED");
    expect((await apply(refundEvent({ eventId: "evt_r1", type: "refund.created" }))).outcome).toBe("ALREADY_APPLIED");
    expect(chargeOf("A").refundedCents).toBe(1000);
    expect(db.refunds).toHaveLength(1);
    expect(db.ledger.filter((l) => l.kind === "EXPENSE")).toHaveLength(1);
  });

  it("counts a refund only once it has succeeded", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "evt_p", status: "pending" }))).outcome).toBe("REFUND_NOT_COMPLETED");
    expect((await apply(refundEvent({ eventId: "evt_f", status: "failed", refundId: "re_failed" }))).outcome).toBe("REFUND_NOT_COMPLETED");
    expect(chargeOf("A").refundedCents).toBe(0);
    expect((await apply(refundEvent({ eventId: "evt_s", status: "succeeded" }))).outcome).toBe("REFUND_APPLIED");
    expect(chargeOf("A").refundedCents).toBe(1000);
  });

  it("never lets a refund in club B's account reach club A's charge", async () => {
    await payAndConfirm("A");
    await payAndConfirm("B");
    const result = await apply(refundEvent({ eventId: "evt_cross", account: ACCOUNT.B, paymentIntent: "pi_synth_A" }));
    expect(result.outcome).toBe("MERCHANT_MISMATCH");
    expect(chargeOf("A").refundedCents).toBe(0);
    expect(chargeOf("B").refundedCents).toBe(0);
    expect(db.refunds).toHaveLength(0);
  });

  it("keeps a refund that would pass what was paid out of the total and raises it", async () => {
    await payAndConfirm("A");
    const result = await apply(refundEvent({ eventId: "evt_big", amount: PAID_CENTS + 1 }));
    expect(result).toMatchObject({ outcome: "REFUND_EXCEEDS_PAYMENT", review: { reason: "REFUND_EXCEEDS_PAYMENT" } });
    expect(chargeOf("A").refundedCents).toBe(0);
  });

  it("refuses a refund in another currency, and ignores one for a payment it does not know", async () => {
    await payAndConfirm("A");
    expect((await apply(refundEvent({ eventId: "evt_eur", currency: "eur" }))).outcome).toBe("AMOUNT_MISMATCH");
    expect((await apply(refundEvent({ eventId: "evt_unknown", paymentIntent: "pi_unknown" }))).outcome).toBe("UNMATCHED");
    expect((await apply(refundEvent({ eventId: "evt_nopi", paymentIntent: null }))).outcome).toBe("IGNORED");
    expect(chargeOf("A").refundedCents).toBe(0);
  });

  it("counts only the payment that paid the charge: a refund of another payment is kept as a record", async () => {
    await payAndConfirm("A");
    db.attempts.push({
      id: "attempt-A2", organizationId: "club-a", chargeId: "charge-A", connectionId: "conn-A", provider: "STRIPE", status: "SUCCEEDED",
      amountCents: PAID_CENTS, surchargeCents: 106, currency: "USD", providerAccountId: ACCOUNT.A, providerLocationId: ACCOUNT.A, providerPaymentId: "pi_second",
    });
    const result = await apply(refundEvent({ eventId: "evt_second", paymentIntent: "pi_second", refundId: "re_second" }));
    expect(result.outcome).toBe("REFUND_OF_REVIEWED_PAYMENT");
    expect(chargeOf("A").refundedCents).toBe(0);
    expect(db.refunds).toHaveLength(1);
    expect(db.ledger.filter((l) => l.kind === "EXPENSE")).toHaveLength(0);
  });

  it("keeps the ledger off for a club without one, and never shows a refund without its payment", async () => {
    db.features.splice(db.features.findIndex((f) => f.organizationId === "club-a" && f.featureKey === "club-ledger"), 1);
    await payAndConfirm("A");
    expect(db.ledger).toHaveLength(0);
    await apply(refundEvent({ eventId: "evt_r" }));
    expect(chargeOf("A").refundedCents).toBe(1000);
    expect(db.ledger).toHaveLength(0);
    // Turning the ledger on later does not back-fill, and a refund then has no payment line to follow.
    db.features.push({ organizationId: "club-a", featureKey: "club-ledger" });
    await apply(refundEvent({ eventId: "evt_r2", refundId: "re_2", amount: 500 }));
    expect(chargeOf("A").refundedCents).toBe(1500);
    expect(db.ledger).toHaveLength(0);
  });

  it("does not match a refund that arrives before the checkout is confirmed: the payment is not known by its intent yet", async () => {
    await pay("A");
    const result = await apply(refundEvent({ eventId: "evt_early" }));
    expect(result.outcome).toBe("UNMATCHED");
    expect(chargeOf("A").refundedCents).toBe(0);
  });

  describe("a refund that arrives before its payment (the Stripe route asks for a retry)", () => {
    const early = (event: ReturnType<typeof refundEvent>) => processClubCardWebhook(event, "hash", NOW, { retryRefundBeforePayment: true });

    it("is not recorded, so Stripe sends it again, and is counted once the payment has been applied", async () => {
      await pay("A");
      const refund = refundEvent({ eventId: "evt_early", refundId: "re_early" });
      await expect(early(refund)).rejects.toBeInstanceOf(ClubRefundAwaitingPaymentError);
      expect(db.events).toHaveLength(0);
      expect(db.refunds).toHaveLength(0);
      await expect(early(refund)).rejects.toMatchObject({ refundId: "re_early", completed: true });
      expect((await apply(sessionEvent("A"))).outcome).toBe("APPLIED");
      // The same refund event, resent after the payment.
      expect((await early(refund)).outcome).toBe("REFUND_APPLIED");
      expect(chargeOf("A")).toMatchObject({ refundedCents: 1000 });
      expect(db.refunds).toHaveLength(1);
      expect((await early(refund)).outcome).toBe("ALREADY_APPLIED");
    });

    it("reports a refund that is not completed as not completed, so it is not alerted on", async () => {
      await pay("A");
      await expect(early(refundEvent({ eventId: "evt_pending", status: "pending" }))).rejects.toMatchObject({ completed: false });
    });

    it("stays a quiet ignore for an account we do not know, and for an account with no checkout waiting", async () => {
      await pay("A");
      expect((await early(refundEvent({ eventId: "evt_foreign", account: "acct_unknownZ" }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "evt_other", account: ACCOUNT.B }))).outcome).toBe("UNMATCHED");
      expect(db.events).toHaveLength(2);
    });

    it("is not held back for a refund the open checkout cannot be: another currency, a larger amount, or a checkout far older", async () => {
      await pay("A");
      expect((await early(refundEvent({ eventId: "evt_eur", refundId: "re_eur", currency: "eur" }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "evt_big", refundId: "re_big", amount: PAID_CENTS + 1 }))).outcome).toBe("UNMATCHED");
      // A refund more than a day after the checkout started, and one stamped before it started.
      expect((await early(refundEvent({ eventId: "evt_old", refundId: "re_old", created: new Date(NOW.getTime() + 25 * 3_600_000) }))).outcome).toBe("UNMATCHED");
      expect((await early(refundEvent({ eventId: "evt_before", refundId: "re_before", created: new Date(NOW.getTime() - 3_600_000) }))).outcome).toBe("UNMATCHED");
      expect(db.events).toHaveLength(4);
    });

    it("is not held back by a leftover checkout on a connection that was disconnected", async () => {
      await pay("A");
      db.connections.find((c) => c.id === "conn-A")!.status = "DISCONNECTED";
      expect((await early(refundEvent({ eventId: "evt_disc", refundId: "re_disc" }))).outcome).toBe("UNMATCHED");
      expect(db.events).toHaveLength(1);
    });

    it("stops being held once the waiting checkout has expired", async () => {
      await pay("A");
      const refund = refundEvent({ eventId: "evt_exp", refundId: "re_exp" });
      await expect(early(refund)).rejects.toBeInstanceOf(ClubRefundAwaitingPaymentError);
      attemptFor("A").status = "CANCELED";
      attemptFor("A").activeChargeKey = null;
      expect((await early(refund)).outcome).toBe("UNMATCHED");
    });

    it("is recorded as unmatched, with the review for a completed refund, once it is more than 72 hours old", async () => {
      await pay("A");
      const refund = refundEvent({ eventId: "evt_72", refundId: "re_72" });
      const later = new Date(NOW.getTime() + 80 * 3_600_000);
      const result = await processClubCardWebhook(refund, "hash", later, { retryRefundBeforePayment: true });
      expect(result).toMatchObject({ outcome: "UNMATCHED", review: { attemptId: attemptFor("A").id, reason: "REFUND_BEFORE_PAYMENT" } });
      expect(db.events).toHaveLength(1);
      const pending = refundEvent({ eventId: "evt_72p", refundId: "re_72p", status: "pending" });
      expect(await processClubCardWebhook(pending, "hash", later, { retryRefundBeforePayment: true })).toMatchObject({ outcome: "UNMATCHED", review: null });
    });

    it("stays a quiet ignore once the checkout was paid and the refund names some other payment", async () => {
      await payAndConfirm("A");
      expect((await early(refundEvent({ eventId: "evt_unrelated", paymentIntent: "pi_never_ours" }))).outcome).toBe("UNMATCHED");
    });
  });
});

describe("settling a Stripe payment by lookup", () => {
  const LATER = new Date(NOW.getTime() + 2 * 60 * 60 * 1000);
  const completed = () => ({ id: "cs_test_A", status: "COMPLETED", amountCents: PAID_CENTS, currency: "USD", locationId: ACCOUNT.A, referenceId: attemptFor("A").id, paymentIntentId: "pi_synth_A", checkoutUrl: null });

  it("counts a payment whose webhook never came, once, through the same rules", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(completed());
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: LATER })).toBe(1);
    expect(processor.getPayment).toHaveBeenCalledWith({ accessToken: "club-A-access-token-synthetic", paymentId: "cs_test_A", accountId: ACCOUNT.A });
    expect(chargeOf("A")).toMatchObject({ status: "PAID", paidCents: PAID_CENTS });
    expect(attemptFor("A")).toMatchObject({ status: "SUCCEEDED", providerPaymentId: "pi_synth_A" });
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: LATER })).toBe(0);
    expect(db.ledger).toHaveLength(1);
  });

  it("does not look at a checkout that is not an hour old yet, or settle one that names another attempt or amount", async () => {
    await pay("A");
    processor.getPayment.mockResolvedValue(completed());
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: NOW })).toBe(0);
    expect(processor.getPayment).not.toHaveBeenCalled();
    processor.getPayment.mockResolvedValue({ ...completed(), referenceId: "another-attempt" });
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: LATER })).toBe(0);
    processor.getPayment.mockResolvedValue({ ...completed(), amountCents: 100 });
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: LATER })).toBe(0);
    expect(chargeOf("A").status).toBe("OPEN");
  });

  it("leaves the attempt alone when Stripe cannot be reached, and frees the charge when the checkout expired", async () => {
    await pay("A");
    processor.getPayment.mockRejectedValue(new SquareAdapterError("SQUARE_REQUEST_UNCERTAIN", "x", true));
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: LATER })).toBe(0);
    expect(attemptFor("A").status).toBe("PROCESSING");
    processor.getPayment.mockResolvedValue({ ...completed(), status: "CANCELED", paymentIntentId: null });
    expect(await reconcileStaleClubAttempts({ chargeId: "charge-A" }, { processor: processor as never, now: LATER })).toBe(1);
    expect(attemptFor("A")).toMatchObject({ status: "CANCELED", activeChargeKey: null });
  });
});

describe("the shared card availability for a club", () => {
  it("says which company an approved club uses, and whether the server can take that payment", async () => {
    expect(await getClubCardAvailability("club-a")).toEqual({ available: true, provider: "STRIPE", providerReady: true });
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", "");
    expect(await getClubCardAvailability("club-a")).toEqual({ available: true, provider: "STRIPE", providerReady: false });
  });

  it("is not available for a paused, pending or disconnected connection, or a club with none", async () => {
    for (const status of ["PAUSED", "PENDING_APPROVAL", "DISCONNECTED"]) {
      db.connections[0]!.status = status;
      expect(await getClubCardAvailability("club-a")).toEqual({ available: false, provider: null, providerReady: false });
    }
    expect(await getClubCardAvailability("club-none")).toEqual({ available: false, provider: null, providerReady: false });
    // Club B is unaffected.
    expect((await getClubCardAvailability("club-b")).available).toBe(true);
  });

  it("answers Square for a Square club", async () => {
    db.connections[0]!.provider = "SQUARE";
    expect(await getClubCardAvailability("club-a")).toMatchObject({ available: true, provider: "SQUARE", providerReady: false });
  });
});
