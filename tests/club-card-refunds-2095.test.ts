import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 3 (#2095): refunds made in a church's own Square dashboard and the club ledger lines. Two clubs
 * share one fake database so a refund for one can be tried against the other. The payment company is not involved and the
 * database client refuses any table the club path should not use (the event card path's tables), which is the proof that
 * conference money is not touched. Synthetic data only.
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
const matches = (row: Row, where: Record<string, unknown> = {}) => Object.entries(where).every(([key, test]) => (row[key] ?? null) === (test ?? null));

function pick(row: Row, select?: Record<string, any>): Row { // eslint-disable-line @typescript-eslint/no-explicit-any
  if (!select) return { ...row };
  const out: Row = {};
  for (const [key, on] of Object.entries(select)) {
    if (key === "organization") out.organization = pick(db.orgs[row.organizationId]!, on === true ? undefined : on.select);
    else if (key === "connection") out.connection = pick(db.connections.find((c) => c.id === row.connectionId)!, on.select);
    else if (on) out[key] = row[key];
  }
  return out;
}

function table(rows: Row[], unique: string[] = []) {
  const find = (where: Record<string, unknown>) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
  return {
    findFirst: async ({ where, select }: { where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const row = rows.find((r) => matches(r, where));
      return row ? pick(row, select) : null;
    },
    findUnique: async ({ where, select }: { where: Record<string, unknown>; select?: Record<string, unknown> }) => {
      const compound = Object.values(where).find((v) => v && typeof v === "object") as Record<string, unknown> | undefined;
      const row = compound ? rows.find((r) => Object.entries(compound).every(([k, v]) => r[k] === v)) : find(where);
      return row ? pick(row, select) : null;
    },
    create: async ({ data }: { data: Row }) => {
      for (const key of unique) {
        if (data[key] != null && rows.some((r) => r[key] === data[key])) throw new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "test" });
      }
      const row = { id: nextId("row"), createdAt: new Date(), ...data };
      rows.push(row);
      return { ...row };
    },
    createMany: async ({ data }: { data: Row[] }) => {
      let count = 0;
      for (const item of data) {
        if (unique.some((key) => rows.some((r) => r[key] === item[key]))) continue;
        rows.push({ id: nextId("row"), createdAt: new Date(), ...item });
        count += 1;
      }
      return { count };
    },
    update: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
      const row = find(where)!;
      Object.assign(row, data);
      return { ...row };
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
      const hits = rows.filter((r) => matches(r, where));
      for (const r of hits) Object.assign(r, data);
      return { count: hits.length };
    },
  };
}

const allowed = {
  clubCharge: table(db.charges),
  clubCardPaymentAttempt: table(db.attempts),
  clubCardWebhookEvent: table(db.events, ["providerEventId"]),
  clubChargeRefund: table(db.refunds, ["providerRefundId"]),
  clubLedgerEntry: table(db.ledger),
  clubOptionalFeature: {
    findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string; featureKey: string } } }) =>
      db.features.some((f) => f.organizationId === where.organizationId_featureKey.organizationId && f.featureKey === where.organizationId_featureKey.featureKey) ? { id: "f" } : null,
  },
  messageOutbox: table(db.outbox),
  $queryRaw: async () => [],
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(client),
};
// Any table outside the club path (the event card path's payment, refund and webhook tables included) is an error.
const client = new Proxy(allowed, {
  get(target, key) {
    if (typeof key === "string" && key in target) return target[key as keyof typeof target];
    if (key === "then") return undefined;
    throw new Error(`The club path touched an unexpected table: ${String(key)}`);
  },
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { db.audit.push(entry); return entry; } }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Events", defaultSenderName: "Events" }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => false,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));

import { chargeRefundState, parseClubWebhook } from "@/modules/club-payments/charge-domain";
import { processClubCardWebhook } from "@/modules/club-payments/charge-webhook";

const NOW = new Date("2026-12-10T15:00:00Z");
const PAID_CENTS = 2606;

function seedClub(id: "A" | "B", ledgerOn: boolean) {
  const orgId = `club-${id.toLowerCase()}`;
  db.orgs[orgId] = { id: orgId, name: `Test Club ${id}`, type: "CLUB", isActive: true };
  db.features.push({ organizationId: orgId, featureKey: "card-payments" });
  if (ledgerOn) db.features.push({ organizationId: orgId, featureKey: "club-ledger" });
  db.connections.push({ id: `conn-${id}`, organizationId: orgId, providerAccountId: `MERCHANT-${id}`, providerLocationId: `LOCATION-${id}` });
  db.charges.push({ id: `charge-${id}`, organizationId: orgId, description: `Camporee fee ${id}`, amountCents: 2500, payerPaysCardFee: true, status: "OPEN", paidCents: null, refundedCents: 0, lastRefundedAt: null });
  db.attempts.push({
    id: `attempt-${id}`,
    organizationId: orgId,
    chargeId: `charge-${id}`,
    connectionId: `conn-${id}`,
    status: "PROCESSING",
    amountCents: PAID_CENTS,
    surchargeCents: 106,
    currency: "USD",
    payerEmail: null,
    providerAccountId: `MERCHANT-${id}`,
    providerLocationId: `LOCATION-${id}`,
    providerPaymentId: `pay-${id}`,
  });
}

const apply = (body: unknown) => processClubCardWebhook(parseClubWebhook(body), "hash", NOW);

function paid(id: "A" | "B", eventId = `evt-pay-${id}`) {
  return apply({
    event_id: eventId,
    type: "payment.updated",
    merchant_id: `MERCHANT-${id}`,
    created_at: "2026-12-10T15:00:00Z",
    data: { object: { payment: { id: `pay-${id}`, status: "COMPLETED", amount_money: { amount: PAID_CENTS, currency: "USD" }, location_id: `LOCATION-${id}`, reference_id: `attempt-${id}` } } },
  });
}

function refund(input: { eventId: string; refundId?: string; paymentId?: string; merchant?: string; status?: string; amount?: number; type?: string; location?: string; currency?: string; at?: string }) {
  return apply({
    event_id: input.eventId,
    type: input.type ?? "refund.updated",
    merchant_id: input.merchant ?? "MERCHANT-A",
    created_at: "2026-12-11T16:00:00Z",
    data: { object: { refund: { id: input.refundId ?? "refund-1", status: input.status ?? "COMPLETED", payment_id: input.paymentId ?? "pay-A", amount_money: { amount: input.amount ?? 1000, currency: input.currency ?? "USD" }, location_id: input.location ?? "LOCATION-A", updated_at: input.at ?? "2026-12-11T16:00:00Z" } } },
  });
}

const chargeA = () => db.charges.find((c) => c.id === "charge-A")! as { amountCents: number; payerPaysCardFee: boolean; paidCents: number | null; refundedCents: number; status: string; lastRefundedAt: Date | null };
const chargeB = () => db.charges.find((c) => c.id === "charge-B")!;
const balance = (orgId: string) => db.ledger.filter((l) => l.organizationId === orgId && !l.voidedAt).reduce((sum, l) => sum + (l.kind === "INCOME" ? l.amountCents : -l.amountCents), 0);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  for (const list of [db.features, db.connections, db.charges, db.attempts, db.events, db.refunds, db.ledger, db.outbox, db.audit]) list.length = 0;
  for (const key of Object.keys(db.orgs)) delete db.orgs[key];
  db.seq = 0;
  seedClub("A", true);
  seedClub("B", true);
});

describe("refunds on a club charge", () => {
  it("shows a partial refund, then a full one, on the right charge only", async () => {
    await paid("A");
    await paid("B");
    expect((await refund({ eventId: "evt-r1", refundId: "refund-1", amount: 1000 })).outcome).toBe("REFUND_APPLIED");
    expect(chargeA()).toMatchObject({ refundedCents: 1000, paidCents: PAID_CENTS });
    expect(chargeRefundState(chargeA())).toBe("PARTIAL");
    expect(chargeA().lastRefundedAt).toEqual(new Date("2026-12-11T16:00:00Z"));

    expect((await refund({ eventId: "evt-r2", refundId: "refund-2", amount: PAID_CENTS - 1000 })).outcome).toBe("REFUND_APPLIED");
    expect(chargeRefundState(chargeA())).toBe("FULL");
    expect(chargeA().refundedCents).toBe(PAID_CENTS);
    // Club B's charge is untouched, and the charge itself stays paid.
    expect(chargeB()).toMatchObject({ refundedCents: 0, status: "PAID" });
    expect(chargeA().status).toBe("PAID");
  });

  it("counts a refund once: its created and updated events, and any repeat", async () => {
    await paid("A");
    expect((await refund({ eventId: "evt-1", type: "refund.created", status: "PENDING" })).outcome).toBe("REFUND_NOT_COMPLETED");
    expect(chargeA().refundedCents).toBe(0);
    expect((await refund({ eventId: "evt-2", status: "COMPLETED" })).outcome).toBe("REFUND_APPLIED");
    expect((await refund({ eventId: "evt-3", status: "COMPLETED" })).outcome).toBe("ALREADY_APPLIED");
    expect((await refund({ eventId: "evt-2", status: "COMPLETED" })).outcome).toBe("ALREADY_APPLIED");
    expect(chargeA().refundedCents).toBe(1000);
    expect(db.refunds).toHaveLength(1);
    expect(db.ledger.filter((l) => l.kind === "EXPENSE")).toHaveLength(1);
  });

  it("does not count a refund that did not complete", async () => {
    await paid("A");
    for (const [i, status] of ["PENDING", "FAILED", "REJECTED"].entries()) {
      expect((await refund({ eventId: `evt-x${i}`, refundId: `refund-x${i}`, status })).outcome).toBe("REFUND_NOT_COMPLETED");
    }
    expect(chargeA().refundedCents).toBe(0);
    expect(db.refunds).toHaveLength(0);
  });

  it("never lets a refund in one club's account touch another club's charge", async () => {
    await paid("A");
    await paid("B");
    // Club B's account sends a refund that names club A's payment.
    expect((await refund({ eventId: "evt-c1", merchant: "MERCHANT-B", paymentId: "pay-A" })).outcome).toBe("MERCHANT_MISMATCH");
    // A stranger account, and club A's account naming club B's payment.
    expect((await refund({ eventId: "evt-c2", merchant: "MERCHANT-STRANGER", paymentId: "pay-A" })).outcome).toBe("MERCHANT_MISMATCH");
    expect((await refund({ eventId: "evt-c3", merchant: "MERCHANT-A", paymentId: "pay-B" })).outcome).toBe("MERCHANT_MISMATCH");
    expect((await refund({ eventId: "evt-c4", paymentId: "pay-unknown" })).outcome).toBe("UNMATCHED");
    expect((await refund({ eventId: "evt-c5", location: "LOCATION-OTHER" })).outcome).toBe("AMOUNT_MISMATCH");
    expect((await refund({ eventId: "evt-c6", currency: "CAD" })).outcome).toBe("AMOUNT_MISMATCH");
    expect(chargeA().refundedCents).toBe(0);
    expect(chargeB().refundedCents).toBe(0);
    expect(db.refunds).toHaveLength(0);
  });

  it("ignores a refund for a payment that was never counted", async () => {
    expect((await refund({ eventId: "evt-n1" })).outcome).toBe("UNMATCHED");
    expect(db.refunds).toHaveLength(0);
  });

  it("raises a completed refund that arrives before its payment is counted, and stays quiet for an unknown payment", async () => {
    const early = await refund({ eventId: "evt-early" });
    expect(early).toMatchObject({ outcome: "UNMATCHED", review: { attemptId: "attempt-A", reason: "REFUND_BEFORE_PAYMENT" } });
    expect((await refund({ eventId: "evt-early-pending", refundId: "refund-p", status: "PENDING" })).review).toBeNull();
    expect((await refund({ eventId: "evt-unknown", refundId: "refund-u", paymentId: "pay-unknown" })).review).toBeNull();
    expect(db.refunds).toHaveLength(0);
  });

  it("keeps a refund of a duplicate payment as a record only: the charge, chip and ledger do not move", async () => {
    await paid("A");
    db.attempts.push({ ...db.attempts[0], id: "attempt-A2", status: "PROCESSING", providerPaymentId: "pay-A2" });
    const dup = await apply({
      event_id: "evt-dup",
      type: "payment.updated",
      merchant_id: "MERCHANT-A",
      created_at: "2026-12-10T15:05:00Z",
      data: { object: { payment: { id: "pay-A2", status: "COMPLETED", amount_money: { amount: PAID_CENTS, currency: "USD" }, location_id: "LOCATION-A", reference_id: "attempt-A2" } } },
    });
    expect(dup.outcome).toBe("DUPLICATE_PAYMENT");
    const result = await refund({ eventId: "evt-dup-r", refundId: "refund-dup", paymentId: "pay-A2" });
    expect(result).toMatchObject({ outcome: "REFUND_OF_REVIEWED_PAYMENT", review: null });
    expect(chargeA()).toMatchObject({ refundedCents: 0, lastRefundedAt: null, status: "PAID" });
    expect(chargeRefundState(chargeA())).toBe("NONE");
    expect(db.ledger.filter((l) => l.kind === "EXPENSE")).toHaveLength(0);
    expect(balance("club-a")).toBe(PAID_CENTS);
    expect(db.refunds).toHaveLength(1);
    // Seen again, it is not recorded twice.
    expect((await refund({ eventId: "evt-dup-r2", refundId: "refund-dup", paymentId: "pay-A2" })).outcome).toBe("ALREADY_APPLIED");
    expect(db.refunds).toHaveLength(1);
  });

  it("keeps a refund of a payment taken for a cancelled charge as a record only", async () => {
    chargeA().status = "CANCELLED";
    expect((await paid("A")).outcome).toBe("CHARGE_CANCELLED");
    expect((await refund({ eventId: "evt-can-r" })).outcome).toBe("REFUND_OF_REVIEWED_PAYMENT");
    expect(chargeA()).toMatchObject({ refundedCents: 0, lastRefundedAt: null, status: "CANCELLED" });
    expect(db.ledger).toHaveLength(0);
  });

  it("keeps a refund that would pass what was paid out of the total and raises it", async () => {
    await paid("A");
    const result = await refund({ eventId: "evt-big", amount: PAID_CENTS + 1 });
    expect(result).toMatchObject({ outcome: "REFUND_EXCEEDS_PAYMENT", review: { attemptId: "attempt-A", reason: "REFUND_EXCEEDS_PAYMENT" } });
    expect(chargeA().refundedCents).toBe(0);
    await refund({ eventId: "evt-ok", refundId: "refund-ok", amount: 2000 });
    expect((await refund({ eventId: "evt-over", refundId: "refund-over", amount: 700 })).outcome).toBe("REFUND_EXCEEDS_PAYMENT");
    expect(chargeA().refundedCents).toBe(2000);
  });

  it("writes an audit entry with ids and amounts only", async () => {
    await paid("A");
    await refund({ eventId: "evt-a1" });
    const entry = db.audit.find((a) => a.action === "CLUB_CARD_REFUND_RECORDED")!;
    expect(entry.metadata).toMatchObject({ organizationId: "club-a", chargeId: "charge-A", amountCents: 1000 });
    expect(JSON.stringify(entry)).not.toMatch(/Camporee|@/);
  });
});

describe("the club ledger lines", () => {
  it("adds a money-in line for a payment and a money-out line for each refund, so the balance is payments minus refunds", async () => {
    await paid("A");
    expect(db.ledger).toHaveLength(1);
    expect(db.ledger[0]).toMatchObject({ organizationId: "club-a", kind: "INCOME", amountCents: PAID_CENTS, occurredOn: "2026-12-10", idempotencyKey: "card-payment:attempt-A" });
    await refund({ eventId: "evt-l1", refundId: "refund-1", amount: 1000 });
    await refund({ eventId: "evt-l2", refundId: "refund-2", amount: 600, at: "2026-12-12T16:00:00Z" });
    expect(db.ledger.filter((l) => l.kind === "EXPENSE").map((l) => l.amountCents)).toEqual([1000, 600]);
    expect(balance("club-a")).toBe(PAID_CENTS - 1600);
    expect(balance("club-b")).toBe(0);
  });

  it("adds a payment line once even if the payment is seen again", async () => {
    await paid("A");
    await paid("A", "evt-pay-again");
    expect(db.ledger.filter((l) => l.kind === "INCOME")).toHaveLength(1);
  });

  it("adds nothing for a club that does not have the ledger on, and still counts the refund", async () => {
    db.features.splice(0, db.features.length, ...db.features.filter((f) => !(f.organizationId === "club-a" && f.featureKey === "club-ledger")));
    await paid("A");
    await refund({ eventId: "evt-off" });
    expect(db.ledger).toHaveLength(0);
    expect(chargeA().refundedCents).toBe(1000);
  });

  it("adds no refund line when the ledger was turned on after the payment (no back-fill)", async () => {
    db.features.splice(0, db.features.length, ...db.features.filter((f) => !(f.organizationId === "club-a" && f.featureKey === "club-ledger")));
    await paid("A");
    db.features.push({ organizationId: "club-a", featureKey: "club-ledger" });
    expect((await refund({ eventId: "evt-late" })).outcome).toBe("REFUND_APPLIED");
    expect(chargeA().refundedCents).toBe(1000);
    expect(db.ledger).toHaveLength(0);
  });

  it("puts a club's lines only in that club's ledger", async () => {
    await paid("A");
    await paid("B");
    await refund({ eventId: "evt-own", merchant: "MERCHANT-B", paymentId: "pay-B", location: "LOCATION-B", refundId: "refund-b" });
    expect(db.ledger.filter((l) => l.organizationId === "club-a")).toHaveLength(1);
    expect(db.ledger.filter((l) => l.organizationId === "club-b")).toHaveLength(2);
    expect(JSON.stringify(db.audit.filter((a) => a.action === "CLUB_LEDGER_ENTRY_ADDED"))).not.toMatch(/Camporee/);
  });
});

describe("conference money is not touched", () => {
  it("handles payments and refunds without reading or writing any event card table (the client refuses them)", async () => {
    await paid("A");
    await refund({ eventId: "evt-conf" });
    expect(db.refunds).toHaveLength(1);
  });

  function sourcesIn(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? sourcesIn(path) : path.endsWith(".ts") ? [path] : [];
    });
  }

  it("keeps the conference's payment and money-report code free of club charges and refunds", () => {
    const files = [...sourcesIn("modules/payments"), ...sourcesIn("modules/reporting")];
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/clubCharge|clubChargeRefund|clubCardPaymentAttempt|club-payments/);
    }
  });
});

describe("parsing refund events", () => {
  it("reads the refund and leaves other events alone", () => {
    const parsed = parseClubWebhook({ event_id: "e", type: "refund.created", merchant_id: "M", data: { object: { refund: { id: "r", status: "PENDING", payment_id: "p", amount_money: { amount: 5, currency: "USD" } } } } });
    expect(parsed.refund).toMatchObject({ id: "r", paymentId: "p", amountCents: 5, status: "PENDING" });
    expect(parsed.payment).toBeNull();
    expect(parseClubWebhook({ event_id: "e2", type: "oauth.authorization.revoked", data: { object: {} } }).refund).toBeNull();
  });

  it("derives the refund state, falling back to the quote for an older charge", () => {
    const base = { amountCents: 2500, payerPaysCardFee: false, paidCents: null, refundedCents: 0 };
    expect(chargeRefundState(base)).toBe("NONE");
    expect(chargeRefundState({ ...base, refundedCents: 100 })).toBe("PARTIAL");
    expect(chargeRefundState({ ...base, refundedCents: 2500 })).toBe("FULL");
    expect(chargeRefundState({ ...base, paidCents: 2606, refundedCents: 2500 })).toBe("PARTIAL");
  });
});
