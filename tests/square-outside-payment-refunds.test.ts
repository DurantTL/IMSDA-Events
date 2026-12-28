import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  enqueueRefundNoticeMessage: vi.fn(),
}));

vi.mock("@/modules/event-sessions/fees", () => ({ applyRefundToSessionFees: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: dependencies.getPrisma }));
vi.mock("@/modules/public-access/repository", () => ({ authorizeRegistrationAccessToken: vi.fn() }));
vi.mock("@/modules/communications/transactional-messages", () => ({
  enqueuePaymentReceiptMessage: vi.fn(),
  enqueueRefundNoticeMessage: dependencies.enqueueRefundNoticeMessage,
}));
vi.mock("@/modules/communications/messaging-repository", () => ({ processQueuedMessageIdsAfterCommit: vi.fn() }));

import type { SquareRuntimeConfiguration } from "@/modules/payments/square-config";
import type { ParsedSquareWebhookEvent } from "@/modules/payments/square-domain";
import { recordIgnoredSquareRefunds } from "@/modules/payments/square-ignored-refunds";
import { processSquareWebhook } from "@/modules/payments/square-repository";

const configuration: SquareRuntimeConfiguration = {
  environment: "production",
  applicationId: "sq0idb-example",
  locationId: "main-location",
  accessToken: "access-token",
  apiUrl: "https://connect.squareup.com",
  apiVersion: "2026-07-15",
  scriptUrl: "https://web.squarecdn.com/v1/square.js",
  webhookSignatureKey: "signature-key",
  webhookNotificationUrl: "https://events.imsda.test/api/webhooks/square",
  paymentConfigured: true,
  webhookConfigured: true,
  issue: null,
};

/** A payment staff attached: no payment attempt behind it. */
const outsidePayment = {
  id: "payment-1",
  eventId: "event-1",
  registrationId: "registration-1",
  amount: 80,
  status: "SUCCEEDED",
  method: "CARD_REFERENCE",
  externalReference: "square-payment-1",
  paymentAttempt: null,
  refunds: [] as Array<{ id: string; amount: number; status: string }>,
  registration: { confirmationCode: "REG-ONE" },
};

function client(payments: unknown[] = [outsidePayment], held: unknown = null) {
  const db = {
    squareDuplicateCharge: { findUnique: vi.fn().mockResolvedValue(held), updateMany: vi.fn() },
    payment: { findFirst: vi.fn().mockResolvedValue(null), findMany: vi.fn().mockResolvedValue(payments) },
    refund: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "refund-1" }),
      update: vi.fn(),
    },
    squareWebhookEvent: {
      findUnique: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([{ objectId: "square-refund-1" }, { objectId: "square-refund-1" }]),
      create: vi.fn().mockResolvedValue({}),
    },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    cancellationExecutionRefund: { findMany: vi.fn().mockResolvedValue([] as Array<{ providerRefundId: string }>) },
    $executeRaw: vi.fn().mockResolvedValue(0),
    $queryRaw: vi.fn().mockResolvedValue([{ lifecycleState: "FINANCIAL_RECONCILIATION" }]),
    $transaction: vi.fn(async (operation: (tx: unknown) => unknown): Promise<unknown> => operation(db)),
  };
  dependencies.getPrisma.mockReturnValue(db);
  return db;
}

const providerRefund = (overrides: Record<string, unknown> = {}) => ({
  id: "square-refund-1",
  status: "COMPLETED",
  amount_money: { amount: 3_000, currency: "USD" },
  payment_id: "square-payment-1",
  location_id: "main-location",
  ...overrides,
});

const notice = (overrides: Record<string, unknown> = {}) => ({
  providerEventId: "square-refund-event-1",
  eventType: "refund.updated",
  occurredAt: new Date("2026-07-23T14:00:00.000Z"),
  kind: "REFUND",
  refund: providerRefund(overrides),
} as ParsedSquareWebhookEvent);

const fetcher = (refund = providerRefund()) => vi.fn(async () => new Response(JSON.stringify({ refund }), { status: 200 })) as unknown as typeof fetch;

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.enqueueRefundNoticeMessage.mockResolvedValue({ pendingMessageIds: [] });
});

describe("Square refunds of payments taken outside the site", () => {
  it("records the refund against the one counted payment with that Square id", async () => {
    const db = client();

    await expect(processSquareWebhook(notice(), "a".repeat(64), { configuration })).resolves.toMatchObject({ status: "PROCESSED" });

    expect(db.payment.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { externalReference: "square-payment-1", method: "CARD_REFERENCE", status: "SUCCEEDED", paymentAttempt: { is: null } },
    }));
    expect(db.refund.create).toHaveBeenCalledWith({ data: expect.objectContaining({ paymentId: "payment-1", amount: 30, externalReference: "square-refund-1" }) });
    expect(dependencies.enqueueRefundNoticeMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["more than the payment", [outsidePayment], null, { amount_money: { amount: 8_001, currency: "USD" } }],
    ["another currency", [outsidePayment], null, { amount_money: { amount: 3_000, currency: "CAD" } }],
    ["another location", [outsidePayment], null, { location_id: "other-location" }],
    ["two payments with the same id", [outsidePayment, { ...outsidePayment, id: "payment-2" }], null, {}],
    ["a held charge from the other environment", [outsidePayment], { paymentId: "payment-1", reason: "SECOND_PAYMENT_ON_ORDER", environment: "sandbox" }, {}],
  ])("records nothing for %s", async (_name, payments, held, overrides) => {
    const db = client(payments, held);

    await expect(processSquareWebhook(notice(overrides), "a".repeat(64), { configuration })).resolves.toMatchObject({ status: "IGNORED" });

    expect(db.refund.create).not.toHaveBeenCalled();
  });
});

describe("refund notices stored as ignored", () => {
  it("lists them and writes nothing without apply", async () => {
    const db = client();

    await expect(recordIgnoredSquareRefunds({ configuration, fetcher: fetcher() })).resolves.toEqual([
      { providerRefundId: "square-refund-1", outcome: "WOULD_RECORD", amountCents: 3_000, confirmationCode: "REG-ONE" },
    ]);

    expect(db.refund.create).not.toHaveBeenCalled();
    expect(db.squareWebhookEvent.create).not.toHaveBeenCalled();
    expect(db.auditLog.create).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it("records them with apply and queues no email", async () => {
    const db = client();

    await expect(recordIgnoredSquareRefunds({ apply: true, configuration, fetcher: fetcher() })).resolves.toEqual([
      expect.objectContaining({ outcome: "RECORDED" }),
    ]);

    expect(db.refund.create).toHaveBeenCalledTimes(1);
    expect(dependencies.enqueueRefundNoticeMessage).not.toHaveBeenCalled();
    expect(db.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ metadata: expect.objectContaining({ source: "RECORDED_LATER" }) }),
    }));
  });

  it("leaves a refund that is already recorded", async () => {
    const db = client();
    db.refund.findFirst.mockResolvedValue({ id: "refund-1" });

    await expect(recordIgnoredSquareRefunds({ apply: true, configuration, fetcher: fetcher() })).resolves.toEqual([
      { providerRefundId: "square-refund-1", outcome: "ALREADY_RECORDED" },
    ]);
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  it("leaves a refund Square has not completed", async () => {
    const db = client();

    await expect(recordIgnoredSquareRefunds({ apply: true, configuration, fetcher: fetcher(providerRefund({ status: "PENDING" })) })).resolves.toEqual([
      expect.objectContaining({ outcome: "NOT_COMPLETED" }),
    ]);
    expect(db.refund.create).not.toHaveBeenCalled();
  });

  it("asks for a review, and writes nothing, when the payment shows a refund under another reference", async () => {
    const earlier = { amount: 30, status: "SUCCEEDED", externalReference: "wr26:synthetic-1", reason: "Imported refund" };
    const db = client([{ ...outsidePayment, refunds: [earlier] }]);

    await expect(recordIgnoredSquareRefunds({ apply: true, configuration, fetcher: fetcher() })).resolves.toEqual([
      expect.objectContaining({ outcome: "NEEDS_REVIEW", existingRefunds: [{ amountCents: 3_000, reference: "wr26:synthetic-1" }] }),
    ]);
    await expect(processSquareWebhook(notice(), "a".repeat(64), { configuration })).resolves.toMatchObject({ status: "IGNORED" });
    expect(db.refund.create).not.toHaveBeenCalled();

    await expect(recordIgnoredSquareRefunds({ apply: true, reviewed: ["square-refund-1"], configuration, fetcher: fetcher() })).resolves.toEqual([
      expect.objectContaining({ outcome: "RECORDED" }),
    ]);
    expect(db.refund.create).toHaveBeenCalledTimes(1);
  });

  it("reports a refund that fails to save and carries on", async () => {
    const db = client();
    db.refund.create.mockRejectedValue(Object.assign(new Error("synthetic"), { code: "P2002" }));

    await expect(recordIgnoredSquareRefunds({ apply: true, configuration, fetcher: fetcher() })).resolves.toEqual([
      { providerRefundId: "square-refund-1", outcome: "FAILED", reason: "P2002" },
    ]);
  });

  it("prints a code for a refund Square cannot be asked about", async () => {
    client();
    const refusing = vi.fn(async () => new Response(JSON.stringify({ errors: [{ code: "UNAUTHORIZED", detail: "Synthetic refusal." }] }), { status: 401 })) as unknown as typeof fetch;

    await expect(recordIgnoredSquareRefunds({ configuration, fetcher: refusing })).resolves.toEqual([
      { providerRefundId: "square-refund-1", outcome: "UNREACHABLE", reason: "UNAUTHORIZED" },
    ]);
  });

  it("reviews an imported refund on a card payment with an attempt, but not one the cancellation flow sent", async () => {
    const attempt = { environment: "production", surchargeCents: 0, duplicateReason: null };
    const earlier = { id: "refund-0", amount: 20, status: "SUCCEEDED", externalReference: "square-refund-0", reason: "Cancellation approved" };
    const db = client();
    db.payment.findFirst.mockResolvedValue({ ...outsidePayment, paymentAttempt: attempt, refunds: [earlier] });

    await expect(recordIgnoredSquareRefunds({ configuration, fetcher: fetcher() })).resolves.toEqual([
      expect.objectContaining({ outcome: "NEEDS_REVIEW" }),
    ]);
    db.cancellationExecutionRefund.findMany.mockResolvedValue([{ providerRefundId: "square-refund-0" }]);
    await expect(recordIgnoredSquareRefunds({ configuration, fetcher: fetcher() })).resolves.toEqual([
      expect.objectContaining({ outcome: "WOULD_RECORD" }),
    ]);
  });
});
