import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club payment plans (#2289): splitting and date rules, making and cancelling a plan, and the due and reminder emails
 * (send once, and everything that holds them back). The database is a small in-memory fake with two clubs that
 * understands the filters these queries use. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  orgs: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  connections: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  plans: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  charges: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  attempts: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  outbox: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  audit: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  emailConfigured: true,
  seq: 0,
  reconciled: [] as string[],
}));

/** Related rows, by the relation name a filter or select uses. */
function related(row: Row, key: string): unknown {
  if (key === "charge") return db.charges.find((charge) => charge.id === row.chargeId) ?? null;
  if (key === "connection") return db.connections.find((connection) => connection.id === row.connectionId) ?? null;
  if (key === "plan") return db.plans.find((plan) => plan.id === row.planId) ?? null;
  if (key === "charges") return db.charges.filter((charge) => charge.planId === row.id);
  if (key === "cardAttempts") return db.attempts.filter((attempt) => attempt.chargeId === row.id);
  if (key === "clubOptionalFeatures") return row.features.map((featureKey: string) => ({ featureKey }));
  return row[key];
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "AND") return (condition as Row[]).every((part) => matches(row, part));
    if (key === "OR") return (condition as Row[]).some((part) => matches(row, part));
    const value = related(row, key);
    if (condition === null) return value === null || value === undefined;
    if (typeof condition !== "object" || condition instanceof Date) return value === condition;
    if ("none" in condition) return !(value as Row[]).some((item) => matches(item, condition.none));
    if ("some" in condition) return (value as Row[]).some((item) => matches(item, condition.some));
    if ("in" in condition) return condition.in.includes(value);
    if ("not" in condition) return condition.not === null ? value !== null && value !== undefined : value !== condition.not;
    if ("lte" in condition) return value !== null && value !== undefined && (value as never) <= condition.lte;
    if ("lt" in condition) return value !== null && value !== undefined && (value as never) < condition.lt;
    return value !== null && matches(value as Row, condition);
  });
}

/** Rows come back with their `plan` and its active `cardAttempts` attached, which is all the selects here ask for by relation. */
const view = (row: Row) => ({ ...row, plan: related(row, "plan"), cardAttempts: db.attempts.filter((attempt) => attempt.chargeId === row.id && attempt.activeChargeKey != null) });

function model(rows: () => Row[], prefix: string) {
  return {
    create: async ({ data }: { data: Row }) => {
      const row = { id: `${prefix}-${++db.seq}`, cancelledAt: null, ...data };
      rows().push(row);
      return { id: row.id };
    },
    createMany: async ({ data }: { data: Row[] }) => {
      for (const item of data) rows().push({ id: `${prefix}-${++db.seq}`, status: "OPEN", payTokenHash: null, dueEmailSentAt: null, lateReminderSentAt: null, ...item });
      return { count: data.length };
    },
    findMany: async ({ where = {}, take, distinct }: { where?: Row; take?: number; distinct?: string[] }) => {
      let found = rows().filter((row) => matches(row, where));
      if (distinct) found = found.filter((row, index) => found.findIndex((other) => other[distinct[0]!] === row[distinct[0]!]) === index);
      return found.slice(0, take).map(view);
    },
    findFirst: async ({ where }: { where: Row }) => {
      const row = rows().find((item) => matches(item, where));
      return row ? view(row) : null;
    },
    findUnique: async ({ where }: { where: Row }) => {
      const row = rows().find((item) => item.id === where.id);
      return row ? view(row) : null;
    },
    update: async ({ where, data }: { where: { id: string }; data: Row }) => {
      const row = rows().find((item) => item.id === where.id)!;
      Object.assign(row, data);
      return { id: row.id };
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const found = rows().filter((row) => matches(row, where));
      for (const row of found) Object.assign(row, data);
      return { count: found.length };
    },
  };
}

const client = {
  organization: model(() => db.orgs, "org"),
  clubOptionalFeature: {
    findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string } } }) =>
      db.orgs.find((org) => org.id === where.organizationId_featureKey.organizationId)?.features.length ? { id: "f" } : null,
  },
  clubPaymentConnection: model(() => db.connections, "conn"),
  clubRosterMember: { findFirst: async ({ where }: { where: Row }) => (where.id === `member-${String(where.organizationId).slice(-1)}` ? { id: where.id } : null) },
  clubPaymentPlan: model(() => db.plans, "plan"),
  clubCharge: model(() => db.charges, "charge"),
  clubCardPaymentAttempt: model(() => db.attempts, "attempt"),
  messageOutbox: model(() => db.outbox, "msg"),
  $queryRaw: async () => [],
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { db.audit.push(entry); return entry; } }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Events" }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => db.emailConfigured,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: messageIds }) }));
vi.mock("@/modules/club-payments/provider-readiness", () => ({ clubProviderPayReady: () => true }));
vi.mock("@/modules/club-payments/charge-reconcile", () => ({ reconcileStaleClubAttempts: async ({ chargeId }: { chargeId: string }) => { db.reconciled.push(chargeId); return 0; } }));

import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import { createClubPaymentPlanSchema, planPartPaidCents, planTotals, splitPlanTotal } from "@/modules/club-payments/plan-domain";
import { cancelClubPlanEmailIfObsolete, sendDueClubPaymentPlanEmails } from "@/modules/club-payments/plan-emails";
import { cancelUnpaidPlanParts, createClubPaymentPlan } from "@/modules/club-payments/plan-repository";

const ACTOR = { accountId: "account-a" };
const EMAIL = "payer@example.test";
const DESCRIPTION = "Synthetic camporee fee";
/** 9 a.m. Central on the day of the first due date. */
const DUE_DAY = new Date("2027-01-05T15:00:00Z");
const days = (count: number, from = DUE_DAY) => new Date(from.getTime() + count * 24 * 60 * 60 * 1000);
const input = (over: Row = {}) => ({ description: DESCRIPTION, totalCents: 10000, payerPaysCardFee: true, payerEmail: EMAIL, dueDates: ["2027-01-05", "2027-03-05", "2027-05-05"], ...over });
const make = (over: Row = {}, club = "club-a") => createClubPaymentPlan(club, input(over), ACTOR, new Date("2026-12-22T15:00:00Z"));
const send = (now = DUE_DAY) => sendDueClubPaymentPlanEmails({ now });

beforeEach(() => {
  for (const list of [db.orgs, db.connections, db.plans, db.charges, db.attempts, db.outbox, db.audit, db.reconciled]) list.length = 0;
  db.emailConfigured = true;
  db.seq = 0;
  for (const letter of ["a", "b"]) {
    db.orgs.push({ id: `club-${letter}`, name: `Test Club ${letter.toUpperCase()}`, type: "CLUB", isActive: true, features: [CARD_PAYMENTS_FEATURE_KEY] });
    db.connections.push({ id: `conn-${letter}`, organizationId: `club-${letter}`, status: "APPROVED", provider: "SQUARE", providerAccountId: "acct", providerLocationId: "loc" });
  }
});

describe("splitting a total", () => {
  it("makes equal parts with the leftover cents on the first", () => {
    expect(splitPlanTotal(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitPlanTotal(6000, 6)).toEqual([1000, 1000, 1000, 1000, 1000, 1000]);
    expect(splitPlanTotal(2003, 2)).toEqual([1002, 1001]);
    for (const [total, count] of [[9999, 4], [500000, 6]] as const) expect(splitPlanTotal(total, count).reduce((sum, part) => sum + part, 0)).toBe(total);
  });
});

describe("what a plan must say", () => {
  const ok = (over: Row) => createClubPaymentPlanSchema.safeParse(input(over)).success;
  it("takes 2 to 6 real, ascending dates and parts of at least $10", () => {
    expect(ok({})).toBe(true);
    expect(ok({ dueDates: ["2027-01-05"] })).toBe(false);
    expect(ok({ dueDates: Array.from({ length: 7 }, (_, index) => `2027-0${index + 1}-05`) })).toBe(false);
    expect(ok({ dueDates: ["2027-01-05", "2027-01-05"] })).toBe(false);
    expect(ok({ dueDates: ["2027-03-05", "2027-01-05"] })).toBe(false);
    expect(ok({ dueDates: ["2027-02-30", "2027-03-05"] })).toBe(false);
    expect(ok({ totalCents: 2999 })).toBe(false);
    expect(ok({ totalCents: 3000 })).toBe(true);
    expect(ok({ totalCents: 500001 })).toBe(false);
    expect(ok({ payerEmail: "not-an-address" })).toBe(false);
  });

  it("refuses a first date before today in Central time, and accepts today", async () => {
    // 03:00 UTC on January 6 is still January 5 in Central time.
    await expect(createClubPaymentPlan("club-a", input(), ACTOR, new Date("2027-01-06T03:00:00Z"))).resolves.toBeDefined();
    await expect(createClubPaymentPlan("club-a", input(), ACTOR, new Date("2027-01-06T15:00:00Z"))).rejects.toMatchObject({ code: "DATE_IN_PAST" });
  });
});

describe("making and cancelling", () => {
  it("makes ordinary charges with no link yet, and audits ids and amounts only", async () => {
    const { id } = await make({ rosterMemberId: "member-a" });
    expect(db.charges.map((charge) => [charge.planSequence, charge.amountCents, charge.dueDate, charge.sourceKind, charge.payTokenHash, charge.planId])).toEqual([
      [1, 3334, "2027-01-05", "MANUAL", null, id],
      [2, 3333, "2027-03-05", "MANUAL", null, id],
      [3, 3333, "2027-05-05", "MANUAL", null, id],
    ]);
    expect(db.plans[0]).toMatchObject({ createdByAccountId: "account-a", createdByUserId: null, partCount: 3 });
    const audit = JSON.stringify(db.audit);
    expect(audit).not.toContain(EMAIL);
    expect(audit).not.toContain(DESCRIPTION);
  });

  it("refuses another club's roster member and a club without an approved connection", async () => {
    await expect(make({ rosterMemberId: "member-b" })).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    db.connections[0]!.status = "PAUSED";
    await expect(make()).rejects.toMatchObject({ code: "CARD_NOT_AVAILABLE" });
    expect(db.charges).toHaveLength(0);
  });

  it("does not find another club's plan", async () => {
    const { id } = await make({}, "club-b");
    await expect(cancelUnpaidPlanParts("club-a", id, ACTOR)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.charges.every((charge) => charge.status === "OPEN")).toBe(true);
  });

  it("cancels the unpaid parts, keeps the paid ones, and leaves a part being paid", async () => {
    const { id } = await make();
    db.charges[0]!.status = "PAID";
    db.attempts.push({ id: "attempt", chargeId: db.charges[1]!.id, activeChargeKey: db.charges[1]!.id });
    expect(await cancelUnpaidPlanParts("club-a", id, ACTOR)).toEqual({ cancelled: 1, leftAlone: 1 });
    expect(db.charges.map((charge) => charge.status)).toEqual(["PAID", "OPEN", "CANCELLED"]);
    expect(db.plans[0]!.payerEmail).toBe(EMAIL);
    await expect(cancelUnpaidPlanParts("club-a", id, ACTOR)).rejects.toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
    db.attempts.length = 0;
    expect(await cancelUnpaidPlanParts("club-a", id, ACTOR)).toEqual({ cancelled: 1, leftAlone: 0 });
    expect(db.plans[0]!.payerEmail).toBeNull();
    await expect(cancelUnpaidPlanParts("club-a", id, ACTOR)).rejects.toMatchObject({ code: "WRONG_STATE" });
  });
});

describe("the due email and the reminder", () => {
  it("sends the due part's link once, with a new link that says it replaces the earlier one", async () => {
    await make();
    expect(await send()).toMatchObject({ status: "RAN", dueSent: 1, reminded: 0, failed: 0, delivered: 1 });
    expect(await send()).toMatchObject({ dueSent: 0, reminded: 0 });
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]).toMatchObject({ templateKey: "CLUB_CHARGE_PLAN_DUE", recipientEmail: EMAIL, senderNameSnapshot: "Test Club A" });
    expect(db.outbox[0]!.bodyTextSnapshot).toContain("payment 1 of 3, due January 5, 2027");
    expect(db.outbox[0]!.bodyTextSnapshot).toContain("replaces any earlier link");
    expect(db.outbox[0]!.bodyTextSnapshot).toMatch(/https:\/\/events\.example\.test\/pay\/club\/[A-Za-z0-9_-]{43}/);
    expect(db.charges[0]!.payTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(db.audit)).not.toContain("/pay/club/");
  });

  it("sends one reminder 7 days after the first email, even when that was late", async () => {
    await make();
    // Skipped on the due date (no email set up), first sent 10 days later.
    db.emailConfigured = false;
    expect(await send()).toMatchObject({ status: "EMAIL_NOT_CONFIGURED" });
    db.emailConfigured = true;
    expect(await send(days(10))).toMatchObject({ dueSent: 1, reminded: 0 });
    expect(await send(days(11))).toMatchObject({ dueSent: 0, reminded: 0 });
    expect(await send(days(17))).toMatchObject({ dueSent: 0, reminded: 1 });
    expect(await send(days(30))).toMatchObject({ dueSent: 0, reminded: 0 });
    expect(db.outbox.map((message) => message.templateKey)).toEqual(["CLUB_CHARGE_PLAN_DUE", "CLUB_CHARGE_PLAN_REMINDER"]);
    expect(db.outbox[1]!.bodyTextSnapshot).toContain("It was due January 5, 2027");
  });

  it("waits until 8 a.m. Central and until the due date", async () => {
    await make();
    expect(await send(new Date("2027-01-05T13:59:00Z"))).toMatchObject({ status: "NOT_DUE" });
    expect(await send(days(-1))).toMatchObject({ dueSent: 0 });
    expect(db.outbox).toHaveLength(0);
  });

  const holds: [string, () => void, () => void][] = [
    ["a paid part", () => { db.charges[0]!.status = "PAID"; }, () => { db.charges[0]!.status = "OPEN"; }],
    ["a cancelled plan", () => { db.plans[0]!.cancelledAt = DUE_DAY; }, () => { db.plans[0]!.cancelledAt = null; }],
    ["a payment being confirmed", () => { db.attempts.push({ id: "x", chargeId: db.charges[0]!.id, activeChargeKey: db.charges[0]!.id }); }, () => { db.attempts.length = 0; }],
    ["an inactive club", () => { db.orgs[0]!.isActive = false; }, () => { db.orgs[0]!.isActive = true; }],
    ["the feature off", () => { db.orgs[0]!.features = []; }, () => { db.orgs[0]!.features = [CARD_PAYMENTS_FEATURE_KEY]; }],
    ["a paused connection", () => { db.connections[0]!.status = "PAUSED"; }, () => { db.connections[0]!.status = "APPROVED"; }],
  ];
  it.each(holds)("holds back for %s, and sends on a later sweep once it clears", async (_name, hold, clear) => {
    await make();
    hold();
    expect(await send()).toMatchObject({ dueSent: 0, reminded: 0, failed: 0 });
    expect(db.outbox).toHaveLength(0);
    expect(db.charges[0]!.dueEmailSentAt).toBeNull();
    clear();
    expect(await send(days(1))).toMatchObject({ dueSent: 1 });
  });

  it("drops the payer's address once nothing is left to pay", async () => {
    await make();
    for (const charge of db.charges) charge.status = "PAID";
    await send();
    expect(db.plans[0]!.payerEmail).toBeNull();
  });
});

describe("a queued email checked as it goes out", () => {
  /** What the delivery worker holds when it asks: the message claimed with a lock. */
  const claim = (index = 0) => Object.assign(db.outbox[index]!, { status: "PROCESSING", lockToken: "lock" }) as unknown as { id: string; lockToken: string; metadata: unknown; status: string };

  it("goes while the link is current and the part can be paid", async () => {
    await make();
    await send();
    expect(await cancelClubPlanEmailIfObsolete(claim())).toBe(false);
  });

  it("is dropped for good when the part was paid", async () => {
    await make();
    await send();
    db.charges[0]!.status = "PAID";
    expect(await cancelClubPlanEmailIfObsolete(claim())).toBe(true);
    expect(db.outbox[0]!.status).toBe("CANCELLED");
    expect(db.charges[0]!.dueEmailSentAt).not.toBeNull();
  });

  const holds: [string, () => void, () => void][] = [
    ["a replaced link", () => { db.charges[0]!.payTokenHash = "replaced"; }, () => {}],
    ["a payment being confirmed", () => { db.attempts.push({ id: "x", chargeId: db.charges[0]!.id, activeChargeKey: db.charges[0]!.id }); }, () => { db.attempts.length = 0; }],
    ["a paused connection", () => { db.connections[0]!.status = "PAUSED"; }, () => { db.connections[0]!.status = "APPROVED"; }],
    ["a disconnected club", () => { db.connections[0]!.status = "DISCONNECTED"; }, () => { db.connections[0]!.status = "APPROVED"; }],
    ["an inactive club", () => { db.orgs[0]!.isActive = false; }, () => { db.orgs[0]!.isActive = true; }],
    ["the feature off", () => { db.orgs[0]!.features = []; }, () => { db.orgs[0]!.features = [CARD_PAYMENTS_FEATURE_KEY]; }],
  ];
  it.each(holds)("is cancelled for %s and sent again later with a new link", async (_name, hold, clear) => {
    await make();
    await send();
    const firstLink = /pay\/club\/\S+/.exec(db.outbox[0]!.bodyTextSnapshot)![0];
    hold();
    expect(await cancelClubPlanEmailIfObsolete(claim())).toBe(true);
    expect(db.outbox[0]!.status).toBe("CANCELLED");
    expect(db.charges[0]!.dueEmailSentAt).toBeNull();
    clear();
    expect(await send(days(1))).toMatchObject({ dueSent: 1 });
    expect(db.outbox).toHaveLength(2);
    expect(db.outbox[1]!.idempotencyKey).not.toBe(db.outbox[0]!.idempotencyKey);
    expect(db.outbox[1]!.bodyTextSnapshot).not.toContain(firstLink);
  });
});

describe("a due email still queued when the reminder has gone", () => {
  it("does not give the due claim back", async () => {
    await make();
    await send();
    await send(days(7));
    db.charges[0]!.payTokenHash = "replaced";
    const due = Object.assign(db.outbox[0]!, { status: "PROCESSING", lockToken: "lock" }) as unknown as { id: string; lockToken: string; metadata: unknown };
    expect(await cancelClubPlanEmailIfObsolete(due)).toBe(true);
    expect(db.charges[0]!.dueEmailSentAt).not.toBeNull();
  });
});

describe("a part held by an abandoned card payment", () => {
  const attempt = (over: Row) => db.attempts.push({ id: "stuck", connectionId: "conn-a", chargeId: db.charges[0]!.id, activeChargeKey: db.charges[0]!.id, status: "PROCESSING", providerPaymentId: null, createdAt: days(-1), lastRequestedAt: days(-1), ...over });

  it("is looked up at the provider when the attempt has a payment id", async () => {
    await make();
    attempt({ provider: "SQUARE", providerPaymentId: "pay-1" });
    await send();
    expect(db.reconciled).toEqual([db.charges[0]!.id]);
  });

  it("is not looked up for a club with no live connection", async () => {
    await make();
    attempt({ provider: "SQUARE", providerPaymentId: "pay-1" });
    db.connections[0]!.status = "DISCONNECTED";
    await send();
    expect(db.reconciled).toEqual([]);
  });

  it.each(["STRIPE", "PAYPAL"])("is freed and emailed when a %s checkout never came back an hour ago", async (provider) => {
    await make();
    attempt({ provider });
    expect(await send()).toMatchObject({ dueSent: 1 });
    expect(db.attempts[0]).toMatchObject({ status: "FAILED", activeChargeKey: null, failureCode: "NO_RESPONSE" });
  });

  it("is never freed for a Square send that may have charged, or for a recent one", async () => {
    await make();
    attempt({ provider: "SQUARE" });
    expect(await send()).toMatchObject({ dueSent: 0 });
    expect(db.attempts[0]!.activeChargeKey).not.toBeNull();
    db.attempts.length = 0;
    attempt({ provider: "STRIPE", createdAt: days(0), lastRequestedAt: days(0) });
    expect(await send()).toMatchObject({ dueSent: 0 });
    expect(db.attempts[0]!.activeChargeKey).not.toBeNull();
  });
});

describe("refunds and far dates", () => {
  it("takes refunds off what a part has paid", () => {
    expect(planPartPaidCents({ status: "PAID", amountCents: 2000, refundedCents: 0 })).toBe(2000);
    expect(planPartPaidCents({ status: "PAID", amountCents: 2000, refundedCents: 500 })).toBe(1500);
    expect(planPartPaidCents({ status: "PAID", amountCents: 2000, refundedCents: 2100 })).toBe(0);
    expect(planPartPaidCents({ status: "OPEN", amountCents: 2000, refundedCents: 0 })).toBe(0);
  });

  it("totals a plan with the refunded amounts the part rows show", () => {
    expect(planTotals([
      { status: "PAID", amountCents: 3000, refundedCents: 3121 },
      { status: "PAID", amountCents: 3000, refundedCents: 500 },
      { status: "OPEN", amountCents: 3000, refundedCents: 0 },
      { status: "CANCELLED", amountCents: 3000, refundedCents: 0 },
    ])).toEqual({ paidCents: 2500, refundedCents: 3621, leftCents: 3000 });
  });

  it("refuses a due date more than a year ahead", async () => {
    await expect(make({ dueDates: ["2027-01-05", "2027-12-22"] })).resolves.toBeDefined();
    await expect(make({ dueDates: ["2027-01-05", "2027-12-23"] })).rejects.toMatchObject({ code: "DATE_TOO_FAR" });
  });
});
