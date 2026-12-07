import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club-made form fees (#2100): the fee rules, the amount the server works out, the card option only for a club with an
 * approved connection, the charge tied to one reply of one club, and how the answers page reads a reply back. Synthetic
 * data only: no real names, emails or phone numbers.
 */
const mocks = vi.hoisted(() => ({
  writeAuditLog: vi.fn(),
  queryRaw: vi.fn(),
  linkFindUnique: vi.fn(),
  linkUpdateMany: vi.fn(),
  linkFindMany: vi.fn(),
  formFindFirst: vi.fn(),
  replyCreate: vi.fn(),
  replyFindMany: vi.fn(),
  replyUpdateMany: vi.fn(),
  chargeCreate: vi.fn(),
  chargeFindFirst: vi.fn(),
  chargeFindMany: vi.fn(),
  chargeUpdate: vi.fn(),
  chargeUpdateMany: vi.fn(),
  reconcile: vi.fn(),
  attemptFindFirst: vi.fn(),
  connectionFindFirst: vi.fn(),
  featureFindUnique: vi.fn(),
  outboxFindMany: vi.fn(),
  sendAlert: vi.fn(),
  config: { oauth: true, webhook: true, stripe: true },
}));

const client = {
  $queryRaw: mocks.queryRaw,
  clubMadeForm: { findFirst: mocks.formFindFirst },
  clubMadeFormLink: { updateMany: mocks.linkUpdateMany, findUnique: mocks.linkFindUnique, findMany: mocks.linkFindMany },
  clubMadeFormReply: { create: mocks.replyCreate, findMany: mocks.replyFindMany, updateMany: mocks.replyUpdateMany },
  clubCharge: { create: mocks.chargeCreate, findFirst: mocks.chargeFindFirst, findMany: mocks.chargeFindMany, update: mocks.chargeUpdate, updateMany: mocks.chargeUpdateMany },
  clubCardPaymentAttempt: { findFirst: mocks.attemptFindFirst },
  clubPaymentConnection: { findFirst: mocks.connectionFindFirst },
  clubOptionalFeature: { findUnique: mocks.featureFindUnique },
  messageOutbox: { findMany: mocks.outboxFindMany },
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/club-payments/charge-reconcile", () => ({ reconcileStaleClubAttempts: mocks.reconcile }));
vi.mock("@/modules/club-made-forms/reply-alert", () => ({ sendMadeFormReplyAlert: mocks.sendAlert }));
vi.mock("@/modules/club-payments/square-oauth-config", () => ({
  getSquareOAuthConfiguration: () => ({ configured: mocks.config.oauth, environment: "sandbox", applicationId: "sandbox-sq0idb-synthetic" }),
}));
vi.mock("@/modules/club-payments/square-club-webhook-config", () => ({
  getSquareClubWebhookConfiguration: () => ({ configured: mocks.config.webhook }),
}));
vi.mock("@/modules/club-payments/stripe-connect-config", () => ({
  getStripeConnectConfiguration: () => ({ webhookConfigured: mocks.config.stripe }),
}));

import { hashOpaqueToken } from "@/modules/access/tokens";
import type { ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import {
  madeFormFeeCents,
  madeFormFeeLines,
  madeFormFeeSummary,
  madeFormPaymentState,
  parseMadeFormInput,
  readStoredMadeForm,
} from "@/modules/club-made-forms/domain";
import { resolveMadeFormLinkForFill, submitMadeFormViaLink } from "@/modules/club-made-forms/public";
import { getMadeFormTracking, setMadeFormReplyPaid } from "@/modules/club-made-forms/repository";

const now = new Date("2026-11-10T15:00:00Z");
const TOKEN = "t".repeat(43);
const director: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };

const questions = [
  { label: "Can you come?", type: "YES_NO" as const, required: true, options: [] },
  { label: "Which trip?", type: "PICK_ONE" as const, required: false, options: ["Camp-out", "Day trip"] },
  { label: "T-shirt", type: "PICK_SEVERAL" as const, required: false, options: ["Small", "Large"] },
];
const fee = {
  fixedCents: 500,
  choices: [
    { question: 2, option: "Camp-out", cents: 2500 },
    { question: 3, option: "Small", cents: 1200 },
    { question: 3, option: "Large", cents: 1200 },
  ],
  payerPaysCardFee: true,
};
const baseInput = { name: "Camp-out sign-up", note: "", questions };

describe("a form's fee rules", () => {
  it("is optional: a form without one parses to no fee", () => {
    expect(parseMadeFormInput(baseInput).fee).toBeNull();
    expect(parseMadeFormInput({ ...baseInput, fee: null }).fee).toBeNull();
    expect(readStoredMadeForm({ name: "Camp-out sign-up", note: "", questions })?.fee).toBeNull();
    expect(madeFormFeeCents(null, questions, { q_1: "Yes", q_2: "Camp-out" })).toBe(0);
    expect(madeFormFeeSummary(null)).toBe("No fee");
  });

  it("keeps a fixed amount, prices on choices, and the card-fee choice", () => {
    expect(parseMadeFormInput({ ...baseInput, fee }).fee).toEqual(fee);
    expect(parseMadeFormInput({ ...baseInput, fee: { fixedCents: 1500, choices: [] } }).fee).toEqual({ fixedCents: 1500, choices: [], payerPaysCardFee: true });
    expect(parseMadeFormInput({ ...baseInput, fee: { fixedCents: 0, choices: [], payerPaysCardFee: false } }).fee).toBeNull();
  });

  it("refuses a price on a choice the form does not offer, on a question that is not a pick question, twice, or too small", () => {
    const bad = (choices: unknown[], fixedCents = 0) => () => parseMadeFormInput({ ...baseInput, fee: { fixedCents, choices } });
    expect(bad([{ question: 2, option: "Hike", cents: 1000 }])).toThrow(ClubFormError);
    expect(bad([{ question: 1, option: "Yes", cents: 1000 }])).toThrow(ClubFormError);
    expect(bad([{ question: 9, option: "Small", cents: 1000 }])).toThrow(ClubFormError);
    expect(bad([{ question: 2, option: "Camp-out", cents: 1000 }, { question: 2, option: "Camp-out", cents: 1100 }])).toThrow(ClubFormError);
    expect(bad([{ question: 2, option: "Camp-out", cents: 99 }])).toThrow(ClubFormError);
    expect(bad([], 50)).toThrow(ClubFormError);
  });

  it("refuses a form whose dearest possible total is over a club charge's limit", () => {
    expect(() => parseMadeFormInput({ ...baseInput, fee: { fixedCents: 500_000, choices: [{ question: 2, option: "Camp-out", cents: 100 }] } })).toThrow(/at most \$5,000\.00/);
  });

  it("lists the prices for the family and summarizes them for the director", () => {
    expect(madeFormFeeLines(fee, questions)).toEqual([
      { label: "Fee for this form", cents: 500 },
      { label: "Which trip?: Camp-out", cents: 2500 },
      { label: "T-shirt: Small", cents: 1200 },
      { label: "T-shirt: Large", cents: 1200 },
    ]);
    expect(madeFormFeeSummary(fee)).toBe("$5.00 plus prices on some choices");
    expect(madeFormFeeSummary({ fixedCents: 1500, choices: [], payerPaysCardFee: true })).toBe("$15.00");
  });
});

describe("the amount is worked out from the answers", () => {
  it("adds the fixed amount and the price of each priced choice picked", () => {
    expect(madeFormFeeCents(fee, questions, { q_1: "Yes", q_2: "Camp-out", q_3: ["Small", "Large"] })).toBe(500 + 2500 + 1200 + 1200);
    expect(madeFormFeeCents(fee, questions, { q_1: "Yes", q_2: "Day trip" })).toBe(500);
    expect(madeFormFeeCents(fee, questions, { q_1: "No" })).toBe(500);
  });

  it("counts a choice once and ignores anything that is not a priced choice", () => {
    expect(madeFormFeeCents(fee, questions, { q_3: ["Small", "Small"] })).toBe(500 + 1200);
    expect(madeFormFeeCents(fee, questions, { q_2: ["Camp-out", "Day trip"] })).toBe(500);
    expect(madeFormFeeCents(fee, questions, { q_2: "Free", total: 1, fee: 0, amountCents: 1 })).toBe(500);
  });
});

describe("how a reply stands", () => {
  const charge = (status: "OPEN" | "PAID" | "CANCELLED", refundState: "NONE" | "PARTIAL" | "FULL" = "NONE") => ({ status, refundState });
  it("reads paid by card, refunded, paid by hand, card not finished and unpaid", () => {
    expect(madeFormPaymentState({ paidAt: null }, charge("PAID"))).toBe("CARD");
    expect(madeFormPaymentState({ paidAt: null }, charge("PAID", "PARTIAL"))).toBe("CARD_PARTLY_REFUNDED");
    expect(madeFormPaymentState({ paidAt: null }, charge("PAID", "FULL"))).toBe("CARD_REFUNDED");
    expect(madeFormPaymentState({ paidAt: now }, null)).toBe("HAND");
    expect(madeFormPaymentState({ paidAt: null }, charge("OPEN"))).toBe("CARD_PENDING");
    expect(madeFormPaymentState({ paidAt: null }, charge("CANCELLED"))).toBe("UNPAID");
    expect(madeFormPaymentState({ paidAt: null }, null)).toBe("UNPAID");
  });
});

const storedQuestions = questions;
function openLink(formFee: unknown = fee, overrides: Record<string, unknown> = {}) {
  return {
    id: "link-1",
    status: "OPEN",
    expiresAt: new Date("2026-11-20T00:00:00Z"),
    organizationId: "club-a",
    formId: "form-1",
    rosterMemberId: "member-1",
    rosterMember: { status: "ACTIVE", person: { firstName: "Sam", lastName: "Sample" } },
    organization: { name: "Riverton Pathfinders", isActive: true, type: "CLUB" },
    form: { id: "form-1", organizationId: "club-a", name: "Camp-out sign-up", note: "", questions: storedQuestions, fee: formFee, status: "OPEN" },
    ...overrides,
  };
}
const approved = { status: "APPROVED", provider: "SQUARE", providerAccountId: "acct-sq", providerLocationId: "loc-sq" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.config.oauth = true;
  mocks.config.webhook = true;
  mocks.config.stripe = true;
  mocks.queryRaw.mockResolvedValue([]);
  mocks.linkUpdateMany.mockResolvedValue({ count: 1 });
  mocks.writeAuditLog.mockResolvedValue(undefined);
  mocks.sendAlert.mockResolvedValue(undefined);
  mocks.replyCreate.mockResolvedValue({ id: "reply-1" });
  mocks.chargeCreate.mockResolvedValue({ id: "charge-1" });
  mocks.chargeFindFirst.mockResolvedValue(null);
  mocks.chargeFindMany.mockResolvedValue([]);
  mocks.attemptFindFirst.mockResolvedValue(null);
  mocks.replyUpdateMany.mockResolvedValue({ count: 1 });
  mocks.chargeUpdateMany.mockResolvedValue({ count: 1 });
  mocks.reconcile.mockResolvedValue(0);
  mocks.connectionFindFirst.mockResolvedValue(approved);
  mocks.featureFindUnique.mockResolvedValue({ id: "feature-1" });
  mocks.replyUpdateMany.mockResolvedValue({ count: 1 });
});

describe("a form with no fee behaves as it did before fees", () => {
  it("shows no cost, never asks the club's payment connection and makes no charge", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink(null));
    const view = await resolveMadeFormLinkForFill(TOKEN, now);
    expect(view.fee).toBeNull();
    const result = await submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "Camp-out" }, now);
    expect(result.payPath).toBeNull();
    expect(mocks.replyCreate.mock.calls[0][0].data.feeCents).toBeNull();
    expect(mocks.chargeCreate).not.toHaveBeenCalled();
    expect(mocks.connectionFindFirst).not.toHaveBeenCalled();
    expect(mocks.featureFindUnique).not.toHaveBeenCalled();
  });
});

describe("the card option on the parent's page", () => {
  async function cardAvailable() {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    return (await resolveMadeFormLinkForFill(TOKEN, now)).fee?.cardAvailable;
  }

  it("shows the cost and offers card payment only for an approved, active connection", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    const view = await resolveMadeFormLinkForFill(TOKEN, now);
    expect(view.fee).toMatchObject({ cardAvailable: true, payerPaysCardFee: true });
    expect(view.fee?.lines).toHaveLength(4);
  });

  it("offers none when the connection is missing, pending approval, paused or disconnected, the feature is off, or Square is not set up", async () => {
    for (const connection of [null, { ...approved, status: "PENDING_APPROVAL" }, { ...approved, status: "PAUSED" }, { ...approved, status: "DISCONNECTED" }, { ...approved, providerLocationId: null }]) {
      mocks.connectionFindFirst.mockResolvedValue(connection);
      expect(await cardAvailable(), JSON.stringify(connection)).toBe(false);
    }
    mocks.connectionFindFirst.mockResolvedValue(approved);
    mocks.featureFindUnique.mockResolvedValue(null);
    expect(await cardAvailable()).toBe(false);
    mocks.featureFindUnique.mockResolvedValue({ id: "feature-1" });
    mocks.config.webhook = false;
    expect(await cardAvailable()).toBe(false);
    // The shown cost is still there for the family.
    expect((await resolveMadeFormLinkForFill(TOKEN, now)).fee?.lines).toHaveLength(4);
  });

  it("offers card payment for a club that connected Stripe, only while Stripe is set up", async () => {
    mocks.featureFindUnique.mockResolvedValue({ id: "feature-1" });
    mocks.connectionFindFirst.mockResolvedValue({ ...approved, provider: "STRIPE", providerAccountId: "acct_stripe", providerLocationId: "acct_stripe" });
    expect(await cardAvailable()).toBe(true);
    mocks.config.stripe = false;
    expect(await cardAvailable()).toBe(false);
  });

  it("asks for the connection of the club that owns the link, never another club", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    await resolveMadeFormLinkForFill(TOKEN, now);
    expect(mocks.connectionFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-a", status: { not: "DISCONNECTED" } } }));
    expect(mocks.featureFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId_featureKey: { organizationId: "club-a", featureKey: "card-payments" } } }));
  });
});

describe("sending answers on a form with a fee", () => {
  it("works the amount out on the server and makes one charge for this reply, in this club, with the club's card-fee choice", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    // A hand-made request can add any key; none of them counts toward the amount.
    const result = await submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "Camp-out", q_3: ["Small"], total: 1, fee: 0, amountCents: 1, feeCents: 1 }, now);
    const reply = mocks.replyCreate.mock.calls[0][0].data;
    expect(reply).toMatchObject({ organizationId: "club-a", formId: "form-1", feeCents: 500 + 2500 + 1200 });
    expect(reply.answers).toEqual({ q_1: "Yes", q_2: "Camp-out", q_3: ["Small"] });
    const charge = mocks.chargeCreate.mock.calls[0][0].data;
    expect(charge).toMatchObject({
      organizationId: "club-a",
      rosterMemberId: "member-1",
      amountCents: 4200,
      payerPaysCardFee: true,
      sourceKind: "FORM_REPLY",
      formReplyId: reply.id,
      description: "Camp-out sign-up",
    });
    expect(result.payPath).toMatch(/^\/pay\/club\/[A-Za-z0-9_-]{43}$/);
    // Only the hash of the private pay link is stored.
    expect(charge.payTokenHash).toBe(hashOpaqueToken(result.payPath!.split("/").pop()!));
    expect(JSON.stringify(mocks.chargeCreate.mock.calls)).not.toContain(result.payPath!.split("/").pop()!);
    const audit = JSON.stringify(mocks.writeAuditLog.mock.calls);
    expect(audit).not.toContain("Camp-out");
    expect(audit).not.toContain("Small");
  });

  it("uses the club's choice not to pass the card fee on", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink({ ...fee, payerPaysCardFee: false }));
    await submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now);
    expect(mocks.chargeCreate.mock.calls[0][0].data).toMatchObject({ amountCents: 500, payerPaysCardFee: false });
  });

  it("keeps the amount on the reply and makes no charge when the club has no usable card connection", async () => {
    for (const connection of [null, { ...approved, status: "PENDING_APPROVAL" }, { ...approved, status: "PAUSED" }]) {
      mocks.chargeCreate.mockClear();
      mocks.replyCreate.mockClear();
      mocks.connectionFindFirst.mockResolvedValue(connection);
      mocks.linkFindUnique.mockResolvedValue(openLink());
      const result = await submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "Camp-out" }, now);
      expect(result.payPath).toBeNull();
      expect(mocks.replyCreate.mock.calls[0][0].data.feeCents).toBe(3000);
      expect(mocks.chargeCreate).not.toHaveBeenCalled();
    }
  });

  it("asks the connection again at the moment of sending, so a club paused after the page opened gets no charge", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink());
    const view = await resolveMadeFormLinkForFill(TOKEN, now);
    expect(view.fee?.cardAvailable).toBe(true);
    mocks.connectionFindFirst.mockResolvedValue({ ...approved, status: "PAUSED" });
    const result = await submitMadeFormViaLink(TOKEN, { q_1: "Yes" }, now);
    expect(result.payPath).toBeNull();
    expect(mocks.chargeCreate).not.toHaveBeenCalled();
  });

  it("makes no charge when the total is under what a card can take", async () => {
    mocks.linkFindUnique.mockResolvedValue(openLink({ fixedCents: 0, choices: [{ question: 2, option: "Camp-out", cents: 2500 }], payerPaysCardFee: true }));
    const result = await submitMadeFormViaLink(TOKEN, { q_1: "Yes", q_2: "Day trip" }, now);
    expect(result.payPath).toBeNull();
    expect(mocks.replyCreate.mock.calls[0][0].data.feeCents).toBe(0);
    expect(mocks.chargeCreate).not.toHaveBeenCalled();
  });
});

describe("the answers page", () => {
  const formRow = { id: "form-1", organizationId: "club-a", clubYear: "2026-27", name: "Camp-out sign-up", note: "", questions, fee, status: "OPEN", closedAt: null, createdAt: now };
  const links = [1, 2, 3, 4, 5].map((n) => ({
    id: `l${n}`, messageId: null, rosterMemberId: `m${n}`, status: "USED", expiresAt: new Date("2026-11-20T00:00:00Z"), usedAt: now, revokedAt: null, createdAt: now,
    rosterMember: { person: { firstName: `Member${n}`, lastName: "Sample" } },
  }));
  const replies = [1, 2, 3, 4, 5].map((n) => ({ id: `r${n}`, linkId: `l${n}`, answers: { q_1: "Yes" }, submittedAt: now, paidAt: n === 4 ? now : null, feeCents: 500 }));
  const chargeRow = (replyId: string, extra: Record<string, unknown>) => ({ formReplyId: replyId, organizationId: "club-a", status: "PAID", amountCents: 500, payerPaysCardFee: false, paidCents: 500, refundedCents: 0, ...extra });

  beforeEach(() => {
    mocks.formFindFirst.mockResolvedValue(formRow);
    mocks.linkFindMany.mockResolvedValue(links);
    mocks.replyFindMany.mockResolvedValue(replies);
    mocks.outboxFindMany.mockResolvedValue([]);
  });

  it("shows paid by card, refunded, paid by hand and unpaid per reply, and what was owed", async () => {
    mocks.chargeFindMany.mockResolvedValue([
      chargeRow("r1", {}),
      chargeRow("r2", { refundedCents: 500 }),
      chargeRow("r3", { refundedCents: 200 }),
    ]);
    const tracking = await getMadeFormTracking(director, "club-a", "form-1", now);
    const byName = Object.fromEntries(tracking.members.map((member) => [member.name, member.reply]));
    expect(byName["Member1 Sample"]).toMatchObject({ payment: "CARD", paid: true, feeCents: 500 });
    expect(byName["Member2 Sample"]).toMatchObject({ payment: "CARD_REFUNDED", paid: false });
    expect(byName["Member3 Sample"]).toMatchObject({ payment: "CARD_PARTLY_REFUNDED", paid: true });
    expect(byName["Member4 Sample"]).toMatchObject({ payment: "HAND", paid: true });
    expect(byName["Member5 Sample"]).toMatchObject({ payment: "UNPAID", paid: false });
    expect(tracking.feeSummary).toBe("$5.00 plus prices on some choices");
  });

  it("looks for charges by reply AND club, so another club's charge can never mark this club's reply paid", async () => {
    const crossClub = chargeRow("r1", { organizationId: "club-b" });
    mocks.chargeFindMany.mockImplementation(async ({ where }: { where: { organizationId: string; formReplyId: { in: string[] } } }) =>
      [crossClub].filter((charge) => charge.organizationId === where.organizationId && where.formReplyId.in.includes(charge.formReplyId)));
    const tracking = await getMadeFormTracking(director, "club-a", "form-1", now);
    expect(mocks.chargeFindMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organizationId: "club-a", sourceKind: "FORM_REPLY", formReplyId: { in: ["r1", "r2", "r3", "r4", "r5"] } } }));
    expect(tracking.members.find((member) => member.name === "Member1 Sample")?.reply).toMatchObject({ payment: "UNPAID", paid: false });
  });

  it("is unchanged for a form with no fee", async () => {
    mocks.formFindFirst.mockResolvedValue({ ...formRow, fee: null });
    mocks.replyFindMany.mockResolvedValue(replies.map((reply) => ({ ...reply, feeCents: null })));
    const tracking = await getMadeFormTracking(director, "club-a", "form-1", now);
    expect(tracking.fee).toBeNull();
    expect(tracking.members.map((member) => member.reply?.paid)).toEqual([false, false, false, true, false]);
  });
});

describe("the Paid tick on a reply with a card charge", () => {
  it("is refused for a reply paid by card, and refunds stay with the payment account", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "PAID" });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now)).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now)).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    expect(mocks.replyUpdateMany).not.toHaveBeenCalled();
  });

  it("closes an open card charge when ticked by hand, so the family can't pay twice, and waits while a payment is being confirmed", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "OPEN" });
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now);
    expect(mocks.chargeUpdate).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "charge-1" }, data: expect.objectContaining({ status: "CANCELLED", payTokenHash: null }) }));
    expect(mocks.replyUpdateMany.mock.calls[0][0].data).toEqual({ paidAt: now, paidByAccountId: "acct-1", cardClosedByTickAt: now });

    mocks.chargeUpdate.mockClear();
    mocks.replyUpdateMany.mockClear();
    mocks.attemptFindFirst.mockResolvedValue({ id: "attempt-1" });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now)).rejects.toMatchObject({ code: "MADE_FORM_LOCKED" });
    expect(mocks.chargeUpdate).not.toHaveBeenCalled();
    expect(mocks.replyUpdateMany).not.toHaveBeenCalled();
  });

  it("settles stale card attempts on this reply's charge before checking, so one can't keep blocking the tick", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "OPEN" });
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now);
    expect(mocks.reconcile).toHaveBeenCalledWith({ chargeId: "charge-1" }, { now });
  });

  it("settles nothing when the reply has no charge", async () => {
    mocks.chargeFindFirst.mockResolvedValue(null);
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now);
    expect(mocks.reconcile).not.toHaveBeenCalled();
  });

  it("opens the charge again when the tick that closed it is cleared, without a pay link", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "OPEN" });
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now);
    mocks.replyUpdateMany.mockClear();
    mocks.replyUpdateMany.mockResolvedValue({ count: 1 });
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "CANCELLED" });
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now);
    expect(mocks.replyUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: "r1", cardClosedByTickAt: { not: null } }), data: { cardClosedByTickAt: null } }));
    expect(mocks.chargeUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "charge-1", organizationId: "club-a", status: "CANCELLED", paidAt: null, paidCents: null, cardAttempts: { none: { OR: [{ status: "SUCCEEDED" }, { activeChargeKey: { not: null } }] } } },
      data: expect.objectContaining({ status: "OPEN", cancelledAt: null, payTokenHash: null }),
    }));
  });

  it("says whether the charge was opened again", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "CANCELLED" });
    mocks.replyUpdateMany.mockResolvedValue({ count: 1 });
    mocks.chargeUpdateMany.mockResolvedValue({ count: 1 });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now)).resolves.toEqual({ paid: false, reopened: true });
    mocks.chargeUpdateMany.mockResolvedValue({ count: 0 });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now)).resolves.toEqual({ paid: false, reopened: false });
  });

  it("does not open a cancelled charge again when a card payment arrived after it was cancelled, or is still being confirmed", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "CANCELLED" });
    mocks.replyUpdateMany.mockResolvedValue({ count: 1 });
    // A stand-in for the database: the guarded update matches nothing when the charge has a succeeded or an active attempt.
    const attempts: Array<{ status: string; activeChargeKey: string | null }> = [];
    mocks.chargeUpdateMany.mockImplementation(async ({ where }: { where: { cardAttempts: { none: { OR: Array<{ status?: string; activeChargeKey?: unknown }> } } } }) => {
      const blocked = attempts.some((attempt) => where.cardAttempts.none.OR.some((rule) => (rule.status ? attempt.status === rule.status : attempt.activeChargeKey !== null)));
      return { count: blocked ? 0 : 1 };
    });
    attempts.push({ status: "SUCCEEDED", activeChargeKey: null });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now)).resolves.toEqual({ paid: false, reopened: false });
    attempts.length = 0;
    attempts.push({ status: "PENDING", activeChargeKey: "key-1" });
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now)).resolves.toEqual({ paid: false, reopened: false });
    // The tick itself is still cleared.
    expect(mocks.replyUpdateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { paidAt: null, paidByAccountId: null } }));
    attempts.length = 0;
    await expect(setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now)).resolves.toEqual({ paid: false, reopened: true });
  });

  it("leaves a charge cancelled from the Charges page alone when the tick is cleared", async () => {
    mocks.chargeFindFirst.mockResolvedValue({ id: "charge-1", status: "CANCELLED" });
    // The reply carries no mark that a tick closed this charge, so the guarded update matches nothing.
    mocks.replyUpdateMany.mockImplementation(async (args: { data: Record<string, unknown> }) => ({ count: "cardClosedByTickAt" in args.data ? 0 : 1 }));
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", false, now);
    expect(mocks.chargeUpdateMany).not.toHaveBeenCalled();
    expect(mocks.chargeUpdate).not.toHaveBeenCalled();
  });

  it("looks for the charge by reply and club only", async () => {
    await setMadeFormReplyPaid(director, "club-a", "form-1", "r1", true, now);
    expect(mocks.chargeFindFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { formReplyId: "r1", organizationId: "club-a" } }));
  });
});

describe("what each page shows about money", () => {
  const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");

  it("keeps money detail off the helper views: they say only marked paid or not", () => {
    const shared = read("components/club-made-form-shared.tsx");
    expect(shared).not.toMatch(/formatCents|madeFormPaymentLabel|feeCents/);
    expect(shared).toContain("Marked paid by the club");
    expect(shared).toContain("Not marked paid");
  });

  it("asks before a Paid tick closes an open card payment, and says nothing owed for a $0 total", () => {
    expect(read("components/club-made-form-actions.tsx")).toContain("This closes the card payment link for this family.");
    const tables = read("components/club-made-form-tables.tsx");
    expect(tables).toContain("Nothing owed");
    expect(tables).toContain('closesCardCharge={member.reply.payment === "CARD_PENDING"}');
  });
});
