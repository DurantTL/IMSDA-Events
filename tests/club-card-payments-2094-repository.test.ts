import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club charges, the director side (#2094): make, cancel, replace the link, email the link. The database is a small in-memory
 * fake with two clubs, so another club's charge, another club's roster member and what the audit entries carry can be
 * checked. Synthetic data only.
 */

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const db = vi.hoisted(() => ({
  orgs: {} as Record<string, Record<string, any>>, // eslint-disable-line @typescript-eslint/no-explicit-any
  features: [] as string[],
  connections: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  roster: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  charges: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  attempts: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  outbox: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  audit: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  seq: 0,
}));

const select = (row: Row, fields?: Record<string, unknown>) => {
  if (!fields) return { ...row };
  const out: Row = {};
  for (const key of Object.keys(fields)) out[key] = row[key];
  return out;
};

const client = {
  organization: { findUnique: async ({ where }: { where: { id: string } }) => db.orgs[where.id] ?? null },
  clubOptionalFeature: {
    findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string } } }) =>
      db.features.includes(where.organizationId_featureKey.organizationId) ? { id: "f" } : null,
  },
  clubPaymentConnection: {
    findFirst: async ({ where }: { where: { organizationId: string; status: string } }) =>
      db.connections.find((c) => c.organizationId === where.organizationId && c.status === where.status) ?? null,
  },
  clubRosterMember: {
    findFirst: async ({ where }: { where: { id: string; organizationId: string; status: string } }) =>
      db.roster.find((m) => m.id === where.id && m.organizationId === where.organizationId && m.status === where.status) ?? null,
  },
  clubCharge: {
    create: async ({ data }: { data: Row }) => {
      const row = { id: `charge-${++db.seq}`, status: "OPEN", ...data };
      db.charges.push(row);
      return { id: row.id };
    },
    findFirst: async ({ where, select: fields }: { where: { id: string; organizationId: string }; select?: Record<string, unknown> }) => {
      const row = db.charges.find((c) => c.id === where.id && c.organizationId === where.organizationId);
      return row ? select(row, fields) : null;
    },
    update: async ({ where, data }: { where: { id: string }; data: Row }) => {
      const row = db.charges.find((c) => c.id === where.id)!;
      Object.assign(row, data);
      return { id: row.id };
    },
  },
  clubCardPaymentAttempt: {
    findFirst: async ({ where }: { where: { chargeId: string } }) => db.attempts.find((a) => a.chargeId === where.chargeId && a.activeChargeKey != null) ?? null,
  },
  messageOutbox: {
    create: async ({ data }: { data: Row }) => {
      const row = { id: `msg-${++db.seq}`, ...data };
      db.outbox.push(row);
      return { id: row.id };
    },
  },
  $queryRaw: async () => [],
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-card-payment-tests", APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { db.audit.push(entry); return entry; } }));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "Events", defaultSenderName: "Events" }) }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "Events", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/club-payments/charge-reconcile", () => ({ reconcileStaleClubAttempts: async () => 0 }));

import { cancelClubCharge, createClubCharge, emailClubChargeLink, replaceClubChargeLink } from "@/modules/club-payments/charge-repository";

const ACTOR = { accountId: "account-a" };
const DESCRIPTION = "Synthetic camporee pin";
const EMAIL = "payer@example.test";

function seed(id: "a" | "b") {
  const orgId = `club-${id}`;
  db.orgs[orgId] = { id: orgId, name: `Test Club ${id.toUpperCase()}`, type: "CLUB", isActive: true };
  db.features.push(orgId);
  db.connections.push({ id: `conn-${id}`, organizationId: orgId, status: "APPROVED" });
  db.roster.push({ id: `member-${id}`, organizationId: orgId, status: "ACTIVE" });
  db.charges.push({ id: `charge-${id}`, organizationId: orgId, status: "OPEN", description: DESCRIPTION, amountCents: 2500, payerPaysCardFee: true });
}

const input = (rosterMemberId?: string) => ({ description: DESCRIPTION, amountCents: 2500, payerPaysCardFee: true, ...(rosterMemberId ? { rosterMemberId } : {}) });

beforeEach(() => {
  for (const list of [db.features, db.connections, db.roster, db.charges, db.attempts, db.outbox, db.audit]) list.length = 0;
  for (const key of Object.keys(db.orgs)) delete db.orgs[key];
  db.seq = 0;
  seed("a");
  seed("b");
});

describe("another club's charge is not found", () => {
  it("cancel, new link and email link all say not found, and change nothing", async () => {
    await expect(cancelClubCharge("club-a", "charge-b", ACTOR)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(replaceClubChargeLink("club-a", "charge-b", ACTOR)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(emailClubChargeLink("club-a", "charge-b", EMAIL, ACTOR)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(db.charges.find((c) => c.id === "charge-b")).toMatchObject({ status: "OPEN" });
    expect(db.charges.find((c) => c.id === "charge-b")!.payTokenHash).toBeUndefined();
    expect(db.outbox).toHaveLength(0);
    expect(db.audit).toHaveLength(0);
  });
});

describe("making a charge", () => {
  it("refuses a roster member from another club", async () => {
    await expect(createClubCharge("club-a", input("member-b"), ACTOR)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
    expect(db.charges.filter((c) => c.organizationId === "club-a")).toHaveLength(1);
  });

  it("makes the charge with a link, and the audit entry holds ids and the amount only", async () => {
    const made = await createClubCharge("club-a", input("member-a"), ACTOR);
    expect(made.payUrl).toContain("/pay/club/");
    expect(db.charges.find((c) => c.id === made.id)).toMatchObject({ organizationId: "club-a", rosterMemberId: "member-a", status: "OPEN" });
    expect(db.audit).toHaveLength(1);
    const text = JSON.stringify(db.audit[0]);
    expect(text).not.toContain(DESCRIPTION);
    expect(text).toContain("2500");
  });

  it("makes no charge for a club without an approved connection", async () => {
    db.connections.find((c) => c.organizationId === "club-a")!.status = "PAUSED";
    await expect(createClubCharge("club-a", input(), ACTOR)).rejects.toMatchObject({ code: "CARD_NOT_AVAILABLE" });
  });
});

describe("cancelling, replacing and emailing", () => {
  it("cancels an open charge of this club and ends its link, with an audit entry free of the description", async () => {
    await cancelClubCharge("club-a", "charge-a", ACTOR);
    expect(db.charges.find((c) => c.id === "charge-a")).toMatchObject({ status: "CANCELLED", payTokenHash: null });
    expect(JSON.stringify(db.audit)).not.toContain(DESCRIPTION);
  });

  it("replaces the link, and the audit entry holds no description", async () => {
    const result = await replaceClubChargeLink("club-a", "charge-a", ACTOR);
    expect(result.payUrl).toContain("/pay/club/");
    expect(db.charges.find((c) => c.id === "charge-a")!.payTokenHash).toEqual(expect.any(String));
    expect(JSON.stringify(db.audit)).not.toContain(DESCRIPTION);
  });

  it("emails the link: the address is in the outbox row only, never in the audit entry", async () => {
    await emailClubChargeLink("club-a", "charge-a", EMAIL, ACTOR);
    expect(db.outbox).toHaveLength(1);
    expect(db.outbox[0]).toMatchObject({ recipientEmail: EMAIL, senderNameSnapshot: "Test Club A" });
    expect(JSON.stringify(db.audit)).not.toContain(EMAIL);
    expect(JSON.stringify(db.audit)).not.toContain(DESCRIPTION);
  });

  it("refuses a new link, an email and a cancel while a card payment is being confirmed", async () => {
    db.attempts.push({ id: "attempt-1", chargeId: "charge-a", activeChargeKey: "charge-a" });
    await expect(replaceClubChargeLink("club-a", "charge-a", ACTOR)).rejects.toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
    await expect(emailClubChargeLink("club-a", "charge-a", EMAIL, ACTOR)).rejects.toMatchObject({ code: "PAYMENT_IN_PROGRESS" });
    await expect(cancelClubCharge("club-a", "charge-a", ACTOR)).rejects.toMatchObject({ code: "WRONG_STATE" });
    expect(db.outbox).toHaveLength(0);
    expect(db.charges.find((c) => c.id === "charge-a")!.status).toBe("OPEN");
  });
});
