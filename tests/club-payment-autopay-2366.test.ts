import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Automatic charges on club payment plans (#2366): what a payer can agree to, saving the card, charging once, refusals,
 * unanswered sends, and stopping. The database is a small in-memory fake with two clubs that runs transactions one at a
 * time and undoes a failed one, as the row locks and rollback do in PostgreSQL. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => {
  const tables = ["orgs", "connections", "plans", "charges", "attempts", "autopays", "items", "grants", "outbox", "audit"] as const;
  return {
    tables,
    orgs: [] as any[], connections: [] as any[], plans: [] as any[], charges: [] as any[], attempts: [] as any[], // eslint-disable-line @typescript-eslint/no-explicit-any
    autopays: [] as any[], items: [] as any[], grants: [] as any[], outbox: [] as any[], audit: [] as any[], // eslint-disable-line @typescript-eslint/no-explicit-any
    alerts: [] as string[],
    seq: 0,
    queue: Promise.resolve() as Promise<unknown>,
  };
});

/** A row with its relations, resolved when read. */
function view(row: Row): Row {
  const one = (list: Row[], id: unknown) => {
    const found = list.find((item) => item.id === id);
    return found ? view(found) : null;
  };
  const many = (list: Row[], key: string) => list.filter((item) => item[key] === row.id).map(view);
  const relations: Record<string, () => unknown> = {
    organization: () => one(db.orgs, row.organizationId),
    connection: () => one(db.connections, row.connectionId),
    plan: () => one(db.plans, row.planId),
    charges: () => many(db.charges, "planId"),
    charge: () => one(db.charges, row.chargeId),
    autopay: () => one(db.autopays, row.autopayId),
    items: () => many(db.items, "autopayId"),
    cardAttempts: () => many(db.attempts, "chargeId").filter((attempt) => attempt.activeChargeKey != null),
    autopayItems: () => many(db.items, "chargeId"),
    clubOptionalFeatures: () => (row.features ?? []).map((featureKey: string) => ({ featureKey })),
  };
  // A copy, as a real query result is: a later write does not change what was read.
  return new Proxy({ ...row }, {
    get: (target, key: string) => (key in target ? target[key] : relations[key]?.()),
  });
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, condition]) => {
    if (key === "AND") return (condition as Row[]).every((part) => matches(row, part));
    if (key === "OR") return (condition as Row[]).some((part) => matches(row, part));
    const value = view(row)[key];
    if (condition === undefined) return true;
    if (condition === null) return value === null || value === undefined;
    if (typeof condition !== "object" || condition instanceof Date) return value === condition;
    if ("none" in condition) return !(value as Row[]).some((item) => matches(item, condition.none));
    if ("some" in condition) return (value as Row[]).some((item) => matches(item, condition.some));
    if ("in" in condition) return condition.in.includes(value);
    if ("not" in condition) return condition.not === null ? value !== null && value !== undefined : value !== condition.not;
    if ("lte" in condition) return value != null && (value as never) <= condition.lte;
    if ("lt" in condition) return value != null && (value as never) < condition.lt;
    if ("gt" in condition) return value != null && (value as never) > condition.gt;
    return value != null && matches(value as Row, condition);
  });
}

function sorted(rows: Row[], orderBy: Row | Row[] | undefined) {
  const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((entry) => Object.entries(entry));
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      if (a[key] === b[key]) continue;
      return (a[key] < b[key] ? -1 : 1) * (direction === "desc" ? -1 : 1);
    }
    return 0;
  });
}

async function duplicate(): Promise<never> {
  const { Prisma } = await import("@prisma/client");
  throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
}

const defaults: Record<string, () => Row> = {
  attempts: () => ({ status: "PROCESSING", createdAt: new Date(), completedAt: null, providerPaymentId: null, providerStatus: null, failureCode: null, requestCount: 1, autopayId: null }),
  autopays: () => ({ status: "PENDING", createdAt: new Date(), linkVersion: 1, providerCustomerId: null, providerCardId: null, cardLabel: null, stoppedAt: null, stopReason: null }),
  items: () => ({ declineNoticeAt: null, gaveUpAt: null, gaveUpReason: null }),
  outbox: () => ({ status: "PENDING" }),
  charges: () => ({ status: "OPEN", payTokenHash: null, dueEmailSentAt: null, lateReminderSentAt: null, cancelledAt: null }),
  plans: () => ({ cancelledAt: null }),
};

const UNIQUE: Record<string, string[]> = { attempts: ["activeChargeKey", "clientIdempotencyKey"], autopays: ["livePlanKey", "setupAttemptId"], outbox: ["idempotencyKey"] };

function model(name: (typeof db.tables)[number]) {
  const rows = () => db[name] as Row[];
  const insert = async (data: Row) => {
    for (const key of UNIQUE[name] ?? []) if (data[key] != null && rows().some((row) => row[key] === data[key])) await duplicate();
    const row = { id: `${name}-000000-${++db.seq}`, ...defaults[name]?.(), ...data };
    rows().push(row);
    return row;
  };
  const apply = (row: Row, data: Row) => {
    for (const [key, value] of Object.entries(data)) row[key] = value && typeof value === "object" && "increment" in value ? row[key] + value.increment : value;
  };
  return {
    create: async ({ data }: { data: Row }) => view(await insert(data)),
    createMany: async ({ data }: { data: Row[] }) => {
      for (const item of data) await insert(item);
      return { count: data.length };
    },
    findMany: async ({ where = {}, take, orderBy }: { where?: Row; take?: number; orderBy?: Row } = {}) => sorted(rows().filter((row) => matches(row, where)), orderBy).slice(0, take).map(view),
    findFirst: async ({ where, orderBy }: { where: Row; orderBy?: Row }) => {
      const row = sorted(rows().filter((item) => matches(item, where)), orderBy)[0];
      return row ? view(row) : null;
    },
    findUnique: async ({ where }: { where: Row }) => {
      const row = rows().find((item) => matches(item, where));
      return row ? view(row) : null;
    },
    count: async ({ where }: { where: Row }) => rows().filter((row) => matches(row, where)).length,
    update: async ({ where, data }: { where: { id: string }; data: Row }) => {
      const row = rows().find((item) => item.id === where.id)!;
      apply(row, data);
      return view(row);
    },
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const found = rows().filter((row) => matches(row, where));
      for (const row of found) apply(row, data);
      return { count: found.length };
    },
  };
}

const client = {
  organization: model("orgs"),
  clubOptionalFeature: {
    findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string } } }) =>
      db.orgs.find((org) => org.id === where.organizationId_featureKey.organizationId)?.features.length ? { id: "f" } : null,
  },
  clubPaymentConnection: model("connections"),
  clubRosterMember: { findFirst: async () => null },
  clubPaymentPlan: model("plans"),
  clubCharge: model("charges"),
  clubCardPaymentAttempt: model("attempts"),
  clubAutopay: model("autopays"),
  clubAutopayItem: model("items"),
  clubDirectorGrant: { findMany: async ({ where }: { where: Row }) => db.grants.filter((grant) => grant.organizationId === where.organizationId) },
  messageOutbox: model("outbox"),
  $queryRaw: async () => [],
  $transaction: <T,>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
    const run = db.queue.then(async () => {
      const before = db.tables.map((name) => (db[name] as Row[]).map((row) => ({ row, copy: { ...row } })));
      try {
        return await fn(client);
      } catch (error) {
        db.tables.forEach((name, index) => {
          const list = db[name] as Row[];
          list.length = 0;
          for (const { row, copy } of before[index]!) list.push(Object.assign(row, copy));
        });
        throw error;
      }
    });
    db.queue = run.catch(() => undefined);
    return run;
  },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { db.audit.push(entry); return entry; } }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Events" }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async ({ messageIds }: { messageIds: string[] }) => ({ sentIds: messageIds }) }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: async () => true }));
vi.mock("@/modules/club-payments/provider-readiness", () => ({ clubProviderPayReady: () => true }));
vi.mock("@/modules/club-payments/charge-reconcile", () => ({ reconcileStaleClubAttempts: async () => 0, applyLookedUpPayment: async () => undefined }));
vi.mock("@/modules/club-payments/charge-alerts", () => ({ alertClubPaymentNeedsReview: async ({ attemptId }: { attemptId: string }) => { db.alerts.push(attemptId); } }));
vi.mock("@/modules/club-payments/token-store", () => ({ openAccessToken: () => "synthetic-token" }));
vi.mock("@/modules/club-payments/square-oauth-config", () => ({ getSquareOAuthConfiguration: () => ({ environment: "sandbox", apiUrl: "https://square.example.test", apiVersion: "2026-01-01" }) }));
vi.mock("@/modules/club-payments/stripe-connect-config", () => ({ getStripeConnectConfiguration: () => ({ mode: "test", configured: true, secretKey: "sk_test_synthetic" }) }));

import { AUTOPAY_CONSENT_VERSION, consentText } from "@/modules/club-payments/autopay-domain";
import { autopayStopLinks } from "@/modules/club-payments/autopay-link";
import { runClubAutopay } from "@/modules/club-payments/autopay-charges";
import { autopayAvailability, autopayOffer, loadAutopayStopView, loadPlanAutopays, stopAutopayByToken, stopPlanAutopayAsDirector } from "@/modules/club-payments/autopay-repository";
import { finishAutopaySetups } from "@/modules/club-payments/autopay-setup";
import { createSquareClubCardProcessor, type ChargeSavedRequest, type ChargeSavedResult, type ClubCardProcessor } from "@/modules/club-payments/card-adapter";
import { startClubCardPayment } from "@/modules/club-payments/charge-checkout";
import { quoteClubCharge } from "@/modules/club-payments/charge-domain";
import { CARD_PAYMENTS_FEATURE_KEY } from "@/modules/club-payments/domain";
import { sendDueClubPaymentPlanEmails } from "@/modules/club-payments/plan-emails";
import { cancelUnpaidPlanParts, createClubPaymentPlan } from "@/modules/club-payments/plan-repository";
import { createStripeClubCardProcessor } from "@/modules/club-payments/stripe-card-adapter";
import { parseStripeClubWebhook } from "@/modules/club-payments/stripe-club-webhook";
import { hashOpaqueToken } from "@/modules/access/tokens";

const ACTOR = { accountId: "account-a" };
const EMAIL = "payer@example.test";
const TOKEN = "t".repeat(43);
/** 9 a.m. Central. */
const at = (day: string) => new Date(`${day}T15:00:00Z`);
const PAY_DAY = at("2027-01-05");
const SECOND = "2027-03-05";

let sends: ChargeSavedRequest[] = [];
let answer: (request: ChargeSavedRequest) => ChargeSavedResult;
let saveFails: boolean;

const processor: ClubCardProcessor = {
  createPayment: async () => ({ id: "pay-first", status: "COMPLETED", amountCents: 0, currency: "USD", locationId: "loc", referenceId: null }) as never,
  getPayment: async () => { throw new Error("not used"); },
  saveCard: async () => {
    if (saveFails) throw new Error("synthetic outage");
    return { customerId: "cust-1", cardId: "card-1", label: "Visa ending 1111" };
  },
  chargeSaved: async (request) => {
    sends.push(request);
    return answer(request);
  },
};
const processorFor = () => processor;
const run = (day: string) => {
  vi.setSystemTime(at(day));
  return runClubAutopay({ now: at(day), processorFor });
};

async function makePlan(over: Row = {}, club = "club-a") {
  const { id } = await createClubPaymentPlan(club, { description: "Synthetic camporee fee", totalCents: 9000, payerPaysCardFee: true, payerEmail: EMAIL, dueDates: ["2027-01-05", SECOND, "2027-05-05"], autopayOffered: true, ...over }, ACTOR, at("2026-12-22"));
  return id;
}
const parts = (planId: string) => db.charges.filter((charge) => charge.planId === planId);
const connectionOf = (club = "club-a") => db.connections.find((connection) => connection.organizationId === club);

async function offerFor(planId: string, club = "club-a") {
  const first = parts(planId)[0]!;
  return autopayOffer(client as never, { id: first.id, organizationId: club, planId }, connectionOf(club), "Test Club A", PAY_DAY);
}

/** Pays the first part with the box ticked. */
async function payWithConsent(planId: string, consent?: { version: number; text: string }) {
  const first = parts(planId)[0]!;
  first.payTokenHash = hashOpaqueToken(TOKEN);
  const offer = await offerFor(planId);
  return startClubCardPayment(TOKEN, { requestKey: "request-key-1", sourceId: "source-1", payerEmail: EMAIL, autopay: consent ?? { version: AUTOPAY_CONSENT_VERSION, text: offer!.text } }, { processor, now: PAY_DAY });
}

/** The signed confirmation, as far as this feature can see it. */
function confirm(attempt: Row) {
  Object.assign(attempt, { status: "SUCCEEDED", activeChargeKey: null, providerPaymentId: attempt.providerPaymentId ?? "pay-x", completedAt: new Date() });
  Object.assign(db.charges.find((charge) => charge.id === attempt.chargeId)!, { status: "PAID" });
}

/** A plan whose first part is paid and whose card is saved. */
async function active(over: Row = {}) {
  const planId = await makePlan(over);
  await payWithConsent(planId);
  confirm(db.attempts[0]!);
  await finishAutopaySetups({ now: PAY_DAY, processorFor });
  return planId;
}

const autoAttempts = () => db.attempts.filter((attempt) => attempt.autopayId);
const emails = (templateKey: string) => db.outbox.filter((message) => message.templateKey === templateKey);

beforeEach(() => {
  vi.stubEnv("CLUB_AUTOPAY_ENABLED", "true");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(PAY_DAY);
  for (const name of db.tables) (db[name] as Row[]).length = 0;
  db.alerts.length = 0;
  db.seq = 0;
  db.queue = Promise.resolve();
  sends = [];
  saveFails = false;
  answer = () => ({ kind: "SENT", paymentId: `pay-auto-${sends.length}`, status: "COMPLETED" });
  for (const letter of ["a", "b"]) {
    db.orgs.push({ id: `club-${letter}`, name: `Test Club ${letter.toUpperCase()}`, type: "CLUB", isActive: true, guestEventId: null, features: [CARD_PAYMENTS_FEATURE_KEY] });
    db.connections.push({ id: `conn-${letter}`, organizationId: `club-${letter}`, status: "APPROVED", provider: "SQUARE", providerAccountId: `acct-${letter}`, providerLocationId: "loc", sealedAccessToken: "sealed", autopayScopesGrantedAt: at("2026-12-01") });
  }
  db.grants.push({ organizationId: "club-a", role: "DIRECTOR", revokedAt: null, effectiveFrom: at("2026-01-01"), effectiveTo: null, attendeeAccount: { email: "director@example.test" } });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("what a payer can agree to", () => {
  it("offers the unpaid parts due after today, with the card fee, in the approved wording", async () => {
    const planId = await makePlan();
    const offer = await offerFor(planId);
    const total = quoteClubCharge({ amountCents: 3000, payerPaysCardFee: true }).totalCents;
    expect(offer!.items.map((item) => [item.dueDate, item.totalCents])).toEqual([[SECOND, total], ["2027-05-05", total]]);
    expect(offer!.text).toBe(consentText("Test Club A", offer!.items));
    expect(offer!.text).toMatch(/^I allow Test Club A to save my card and charge it these amounts on these dates: March 5, 2027/);
    expect(offer!.text).toContain("If a charge is declined, it will be tried once more after 3 days, and then I will be emailed a link to pay.");
  });

  it("offers nothing when off, not chosen for the plan, not possible, or with nothing left after today", async () => {
    const planId = await makePlan();
    const notOffered = await makePlan({ autopayOffered: false });
    expect(await offerFor(notOffered)).toBeNull();
    connectionOf()!.autopayScopesGrantedAt = null;
    expect(await offerFor(planId)).toBeNull();
    expect(await autopayAvailability("club-a", client as never)).toEqual({ available: false, needsReconnect: true });
    connectionOf()!.provider = "PAYPAL";
    expect(await offerFor(planId)).toBeNull();
    connectionOf()!.provider = "STRIPE";
    expect(await offerFor(planId)).not.toBeNull();
    for (const part of parts(planId).slice(1)) part.dueDate = "2027-01-05";
    expect(await offerFor(planId)).toBeNull();
  });

  it("does nothing while the server switch is off", async () => {
    const planId = await active();
    vi.stubEnv("CLUB_AUTOPAY_ENABLED", "");
    expect(await offerFor(planId)).toBeNull();
    expect(await autopayAvailability("club-a", client as never)).toEqual({ available: false, needsReconnect: false });
    expect(await run(SECOND)).toMatchObject({ status: "OFF", sent: 0 });
    expect(sends).toHaveLength(0);
    // The ordinary pay link goes out again.
    expect(await sendDueClubPaymentPlanEmails({ now: at(SECOND) })).toMatchObject({ dueSent: 1 });
    await expect(makePlan()).rejects.toMatchObject({ code: "CARD_NOT_AVAILABLE" });
  });

  it("keeps the wording, ids, amounts and dates with the payment, and saves no card until it is confirmed", async () => {
    const planId = await makePlan();
    await payWithConsent(planId);
    const autopay = db.autopays[0]!;
    expect(autopay).toMatchObject({ status: "PENDING", planId, connectionId: "conn-a", consentVersion: 1, payerEmail: EMAIL, setupAttemptId: db.attempts[0]!.id });
    expect(autopay.consentText).toContain("save my card");
    expect(autopay.consentedAt).toEqual(PAY_DAY);
    expect(db.items.map((item) => item.chargeId)).toEqual(parts(planId).slice(1).map((charge) => charge.id));
    await finishAutopaySetups({ now: PAY_DAY, processorFor });
    expect(autopay.status).toBe("PENDING");
    confirm(db.attempts[0]!);
    await finishAutopaySetups({ now: PAY_DAY, processorFor });
    expect(autopay).toMatchObject({ status: "ACTIVE", providerCustomerId: "cust-1", providerCardId: "card-1", cardLabel: "Visa ending 1111" });
    expect(emails("CLUB_AUTOPAY_CONFIRMATION")).toHaveLength(1);
    expect(emails("CLUB_AUTOPAY_CONFIRMATION")[0]!.bodyTextSnapshot).toContain("/pay/club/stop/");
    expect(JSON.stringify(db.audit)).not.toContain(EMAIL);
  });

  it("takes no payment when the wording the payer saw is out of date", async () => {
    const planId = await makePlan();
    await expect(payWithConsent(planId, { version: AUTOPAY_CONSENT_VERSION, text: "Different wording" })).rejects.toMatchObject({ code: "PAYMENT_UNAVAILABLE" });
    expect(db.attempts).toHaveLength(0);
    expect(db.autopays).toHaveLength(0);
  });

  it("keeps the payment and the pay links when the card cannot be saved", async () => {
    saveFails = true;
    const planId = await makePlan();
    await payWithConsent(planId);
    confirm(db.attempts[0]!);
    await finishAutopaySetups({ now: PAY_DAY, processorFor });
    expect(db.autopays[0]!.status).toBe("PENDING");
    await finishAutopaySetups({ now: at("2027-01-07"), processorFor });
    expect(db.autopays[0]).toMatchObject({ status: "FAILED", stopReason: "CARD_NOT_SAVED", livePlanKey: null });
    expect(parts(planId)[0]!.status).toBe("PAID");
    expect(db.outbox.map((message) => message.recipientEmail)).toContain(EMAIL);
    expect(await sendDueClubPaymentPlanEmails({ now: at(SECOND) })).toMatchObject({ dueSent: 1 });
  });
});

describe("charging", () => {
  it("charges a part once, from the morning of its due date, for the agreed amount, and holds back its pay link", async () => {
    const planId = await active();
    expect(await run("2027-03-04")).toMatchObject({ sent: 0 });
    vi.setSystemTime(new Date(`${SECOND}T13:00:00Z`));
    expect(await runClubAutopay({ now: new Date(`${SECOND}T13:00:00Z`), processorFor })).toMatchObject({ status: "NOT_DUE" });
    expect(await sendDueClubPaymentPlanEmails({ now: at(SECOND) })).toMatchObject({ dueSent: 0 });
    vi.setSystemTime(at(SECOND));
    await Promise.all([runClubAutopay({ now: at(SECOND), processorFor }), runClubAutopay({ now: at(SECOND), processorFor })]);
    await run(SECOND);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({ customerId: "cust-1", cardId: "card-1", accountId: "acct-a", amountCents: db.items[0]!.totalCents });
    expect(autoAttempts()).toHaveLength(1);
    expect(autoAttempts()[0]).toMatchObject({ chargeId: parts(planId)[1]!.id, status: "PROCESSING" });
    // Nothing but the signed confirmation marks it paid.
    expect(parts(planId)[1]!.status).toBe("OPEN");
  });

  it("does not send while the payer is paying by hand, and stops a hand payment while it is charging", async () => {
    const planId = await active();
    const part = parts(planId)[1]!;
    db.attempts.push({ id: "hand", chargeId: part.id, activeChargeKey: part.id, status: "PROCESSING", createdAt: at(SECOND) });
    await run(SECOND);
    expect(sends).toHaveLength(0);
    db.attempts.pop();
    answer = () => ({ kind: "UNKNOWN" });
    await run(SECOND);
    parts(planId)[0]!.payTokenHash = null;
    part.payTokenHash = hashOpaqueToken(TOKEN);
    vi.setSystemTime(at("2027-03-07"));
    await expect(startClubCardPayment(TOKEN, { requestKey: "request-key-2", sourceId: "source-2", payerEmail: EMAIL }, { processor, now: at("2027-03-07") })).rejects.toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
    expect(autoAttempts()[0]).toMatchObject({ status: "PROCESSING", activeChargeKey: part.id });
  });

  it("does not charge an amount that is no longer the agreed one; the payer gets a pay link", async () => {
    const planId = await active();
    parts(planId)[1]!.amountCents = 5000;
    expect(await run(SECOND)).toMatchObject({ sent: 0, gaveUp: 1 });
    expect(sends).toHaveLength(0);
    expect(emails("CLUB_AUTOPAY_DIRECTOR").map((message) => message.recipientEmail)).toEqual(["director@example.test"]);
    expect(await sendDueClubPaymentPlanEmails({ now: at(SECOND) })).toMatchObject({ dueSent: 1 });
  });

  const stoppers: [string, (planId: string) => void | Promise<unknown>][] = [
    ["a paused connection", () => { connectionOf()!.status = "PAUSED"; }],
    ["another connection than the one agreed to", () => { connectionOf()!.id = "conn-new"; }],
    ["an inactive club", () => { db.orgs[0]!.isActive = false; }],
    ["the feature off", () => { db.orgs[0]!.features = []; }],
    ["a cancelled plan", (planId) => cancelUnpaidPlanParts("club-a", planId, ACTOR)],
    ["the director stopping it", (planId) => stopPlanAutopayAsDirector("club-a", planId, ACTOR)],
  ];
  it.each(stoppers)("sends nothing with %s", async (_name, change) => {
    const planId = await active();
    await change(planId);
    expect(await run(SECOND)).toMatchObject({ sent: 0 });
    expect(sends).toHaveLength(0);
  });
});

describe("a refused card", () => {
  beforeEach(() => {
    answer = () => ({ kind: "REFUSED", code: "CARD_DECLINED" });
  });

  it("is tried once more 3 days later, then handed back to a pay link and the director told", async () => {
    const planId = await active();
    expect(await run(SECOND)).toMatchObject({ refused: 1 });
    await run("2027-03-06");
    await run("2027-03-07");
    expect(sends).toHaveLength(1);
    expect(emails("CLUB_AUTOPAY_DECLINED")).toHaveLength(1);
    expect((await loadPlanAutopays("club-a", [planId])).get(planId)!.parts[parts(planId)[1]!.id]).toBe("RETRYING");
    expect(await run("2027-03-08")).toMatchObject({ refused: 1 });
    expect(sends).toHaveLength(2);
    expect(sends[1]!.idempotencyKey).not.toBe(sends[0]!.idempotencyKey);
    expect(await run("2027-03-09")).toMatchObject({ gaveUp: 1 });
    await run("2027-03-20");
    expect(sends).toHaveLength(2);
    expect(emails("CLUB_AUTOPAY_DIRECTOR")).toHaveLength(1);
    expect((await loadPlanAutopays("club-a", [planId])).get(planId)!.parts[parts(planId)[1]!.id]).toBe("GAVE_UP");
    expect(await sendDueClubPaymentPlanEmails({ now: at("2027-03-09") })).toMatchObject({ dueSent: 1 });
    const link = emails("CLUB_AUTOPAY_DECLINED").at(-1)!;
    expect(link.recipientEmail).toBe(EMAIL);
    expect(link.bodyTextSnapshot).toMatch(/\/pay\/club\/[A-Za-z0-9_-]{43}/);
    // The later part is still charged.
    expect(db.autopays[0]!.status).toBe("ACTIVE");
  });
});

describe("no answer", () => {
  beforeEach(() => {
    answer = () => ({ kind: "UNKNOWN" });
  });

  it("is never sent again to Square, and staff are alerted after a day", async () => {
    await active();
    await run(SECOND);
    await run(SECOND);
    await run("2027-03-08");
    expect(sends).toHaveLength(1);
    expect(autoAttempts()).toHaveLength(1);
    expect(db.alerts).toContain(autoAttempts()[0]!.id);
  });

  it("is repeated to Stripe only with the same key, and only while Stripe still knows it", async () => {
    connectionOf()!.provider = "STRIPE";
    await active();
    db.autopays[0]!.provider = "STRIPE";
    await run(SECOND);
    const later = (hours: number) => new Date(at(SECOND).getTime() + hours * 60 * 60 * 1000);
    for (const hours of [1, 2, 26]) {
      vi.setSystemTime(later(hours));
      await runClubAutopay({ now: later(hours), processorFor });
    }
    expect(sends).toHaveLength(3);
    expect(new Set(sends.map((send) => send.idempotencyKey)).size).toBe(1);
    expect(autoAttempts()).toHaveLength(1);
    expect(db.alerts).toContain(autoAttempts()[0]!.id);
  });
});

describe("the stop link", () => {
  const token = () => autopayStopLinks.token(db.autopays[0] as never);

  it("shows without changing anything, stops on the button, and can be pressed again", async () => {
    await active();
    const view = await loadAutopayStopView(token());
    expect(view).toMatchObject({ clubName: "Test Club A", active: true, inFlight: false, cardLabel: "Visa ending 1111" });
    expect(view!.upcoming).toHaveLength(2);
    expect(JSON.stringify(view)).not.toContain(EMAIL);
    expect(db.autopays[0]!.status).toBe("ACTIVE");
    expect(await stopAutopayByToken(token())).toBe(true);
    expect(await stopAutopayByToken(token())).toBe(true);
    expect(db.autopays[0]).toMatchObject({ status: "STOPPED", stopReason: "PAYER", payerEmail: null, livePlanKey: null });
    expect(db.audit.filter((entry) => entry.action === "CLUB_AUTOPAY_STOPPED")).toHaveLength(1);
    await run(SECOND);
    expect(sends).toHaveLength(0);
  });

  it("says a charge already sent may still go through", async () => {
    await active();
    await run(SECOND);
    expect(await loadAutopayStopView(token())).toMatchObject({ inFlight: true });
  });

  it("does nothing for a changed link", async () => {
    await active();
    const good = token();
    const bad = `${good.slice(0, -1)}${good.endsWith("A") ? "B" : "A"}`;
    expect(await loadAutopayStopView(bad)).toBeNull();
    expect(await stopAutopayByToken(bad)).toBe(false);
    expect(db.autopays[0]!.status).toBe("ACTIVE");
  });
});

describe("another club", () => {
  it("cannot stop or see this club's automatic charges", async () => {
    const planId = await active();
    await expect(stopPlanAutopayAsDirector("club-b", planId, ACTOR)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await loadPlanAutopays("club-b", [planId])).size).toBe(0);
    expect(db.autopays[0]!.status).toBe("ACTIVE");
  });
});

describe("Stripe confirmations", () => {
  const event = (metadata: Row) => ({
    id: "evt_synthetic", type: "payment_intent.succeeded", account: "acct_synthetic", created: 1_800_000_000,
    data: { object: { id: "pi_synthetic", object: "payment_intent", amount: 3121, amount_received: 3121, currency: "usd", status: "succeeded", metadata } },
  });

  it("reads a payment intent only when automatic charging made it", () => {
    expect(parseStripeClubWebhook(event({ attempt_id: "attempt-1", autopay: "1" })).event.payment).toMatchObject({ referenceId: "attempt-1", status: "COMPLETED" });
    expect(parseStripeClubWebhook(event({ attempt_id: "attempt-1" })).event.payment).toBeFalsy();
  });
});

describe("what the payment company is sent", () => {
  const charge = { accessToken: "synthetic-token", accountId: "acct", locationId: "loc", customerId: "cust", cardId: "card", amountCents: 3121, idempotencyKey: "key-1", referenceId: "attempt-1", note: "Test Club A" };
  const reply = (body: unknown, status = 200) => vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify(body), { status }));

  it("saves a Square card from the confirmed payment and charges it with its customer", async () => {
    const fetcher = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(
      String(url).endsWith("/v2/customers") ? { customer: { id: "cust" } }
        : String(url).endsWith("/v2/cards") ? { card: { id: "card", card_brand: "VISA", last_4: "1111" } }
          : { payment: { id: "pay", status: "COMPLETED" } },
    )));
    const square = createSquareClubCardProcessor({ fetcher: fetcher as unknown as typeof fetch });
    expect(await square.saveCard!({ accessToken: "synthetic-token", accountId: "acct", paymentId: "pay-first", autopayId: "autopay-1", email: EMAIL })).toEqual({ customerId: "cust", cardId: "card", label: "Visa ending 1111" });
    expect(await square.chargeSaved!(charge)).toEqual({ kind: "SENT", paymentId: "pay", status: "COMPLETED" });
    const bodies = (fetcher.mock.calls as unknown as [string, RequestInit][]).map((call) => JSON.parse(call[1].body as string));
    expect(bodies[1]).toMatchObject({ source_id: "pay-first", card: { customer_id: "cust" } });
    expect(bodies[2]).toMatchObject({ source_id: "card", customer_id: "cust", idempotency_key: "key-1", reference_id: "attempt-1" });
  });

  it("tells a Square refusal from no answer", async () => {
    const refused = createSquareClubCardProcessor({ fetcher: reply({ errors: [{ code: "CARD_DECLINED" }] }, 402) as unknown as typeof fetch });
    expect(await refused.chargeSaved!(charge)).toEqual({ kind: "REFUSED", code: "CARD_DECLINED" });
    const silent = createSquareClubCardProcessor({ fetcher: reply({}, 500) as unknown as typeof fetch });
    expect(await silent.chargeSaved!(charge)).toEqual({ kind: "UNKNOWN" });
  });

  it("charges Stripe on the church's account with the payer away, and no platform fee", async () => {
    const fetcher = reply({ id: "pi_synthetic", status: "succeeded" });
    const stripe = createStripeClubCardProcessor({ fetcher: fetcher as never, configuration: { configured: true, secretKey: "sk_test_synthetic" } as never });
    expect(await stripe.chargeSaved!(charge)).toMatchObject({ kind: "SENT", paymentId: "pi_synthetic" });
    const init = fetcher.mock.calls[0]![1]!;
    const headers = new Headers(init.headers);
    expect(headers.get("Stripe-Account")).toBe("acct");
    expect(headers.get("Idempotency-Key")).toBe("key-1");
    const form = new URLSearchParams(init.body as string);
    expect([form.get("off_session"), form.get("confirm"), form.get("customer"), form.get("payment_method"), form.get("metadata[attempt_id]"), form.get("metadata[autopay]")]).toEqual(["true", "true", "cust", "card", "attempt-1", "1"]);
    expect([...form.keys()].join()).not.toContain("application_fee");
  });
});
