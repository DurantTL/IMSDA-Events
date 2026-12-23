import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const dependencies = vi.hoisted(() => ({ getCurrentSession: vi.fn(), setOnline: vi.fn() }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: dependencies.getCurrentSession }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ event: { findUnique: vi.fn().mockResolvedValue({ id: "event_1" }) } }) }));
vi.mock("@/modules/merchandise/catalog-repository", () => ({ getMerchandiseCatalog: vi.fn().mockResolvedValue({}) }));
vi.mock("@/modules/merchandise/catalog-approval", () => ({
  approveAndOpenCatalogSales: vi.fn(),
  closeCatalogSales: vi.fn(),
  setCatalogOnlinePayment: dependencies.setOnline,
  MerchandiseCatalogApprovalError: class extends Error {},
}));

import { PATCH } from "@/app/api/events/[eventId]/merchandise/approval/route";
import {
  isPurchaseOrder,
  merchandiseCardFeeCents,
  merchandiseCardRequestSchema,
  merchandiseRequestFingerprint,
} from "@/modules/merchandise/card-payment-domain";

const lines = [{ feePolicySnapshot: "PASSED_TO_BUYER", lineTotalCents: 5000 }, { feePolicySnapshot: "ABSORBED_BY_EVENT", lineTotalCents: 9000 }];
const definition = (passFeeToRegistrant: boolean) => ({
  title: "Synthetic", description: "Synthetic.", confirmationMessage: "Received.",
  sections: [{ id: "choices", title: "Choices", description: "", fields: [
    { id: "f_pay", key: "payment_method", label: "Payment", helpText: "", type: "SELECT", scope: "REGISTRATION", required: true, options: ["Card", "Later"] },
  ] }],
  payment: { enabled: true, currency: "USD", paymentMethodFieldKey: "payment_method", cardOptionValue: "Card", payLaterOptionValue: "Later", passFeeToRegistrant, percentageBasisPoints: 290, fixedFeeCents: 30 },
});

describe("merchandise card fee", () => {
  it("charges the form's approved card fee on passed-to-buyer lines only", () => {
    // Grossed up: ceil((5000 + 30) / 0.971) - 5000.
    expect(merchandiseCardFeeCents(definition(true), lines)).toBe(181);
  });
  it("is zero when the event absorbs the fee, when nothing is passed on, or without a form", () => {
    expect(merchandiseCardFeeCents(definition(false), lines)).toBe(0);
    expect(merchandiseCardFeeCents(definition(true), lines.slice(1))).toBe(0);
    expect(merchandiseCardFeeCents(null, lines)).toBe(0);
  });
});

describe("merchandise card request", () => {
  const pay = { action: "pay", idempotencyKey: "0b6f3c52-52a0-4a9f-9c39-9b0f6c0f7a11", sourceId: "synthetic", expectedTotalCents: 3000 };

  it("needs exactly one of an order or items, and accepts no amount of its own beyond the quote to compare", () => {
    expect(merchandiseCardRequestSchema.safeParse({ ...pay, orderId: "order_1" }).success).toBe(true);
    expect(merchandiseCardRequestSchema.safeParse(pay).success).toBe(false);
    expect(merchandiseCardRequestSchema.safeParse({ ...pay, orderId: "order_1", lines: [{ variantId: "v", quantity: 1 }] }).success).toBe(false);
    expect(merchandiseCardRequestSchema.safeParse({ ...pay, orderId: "order_1", amountCents: 1 }).success).toBe(false);
    expect(merchandiseCardRequestSchema.safeParse({ ...pay, orderId: "order_1", status: "PAID" }).success).toBe(false);
  });

  it("fingerprints what is bought, not the order of the lines", () => {
    const a = [{ variantId: "a", quantity: 1 }, { variantId: "b", quantity: 2 }];
    expect(merchandiseRequestFingerprint({ lines: a })).toBe(merchandiseRequestFingerprint({ lines: [...a].reverse() }));
    expect(merchandiseRequestFingerprint({ lines: a })).not.toBe(merchandiseRequestFingerprint({ orderId: "a" }));
    expect(isPurchaseOrder("purchase:x")).toBe(true);
    expect(isPurchaseOrder("registration:x")).toBe(false);
  });
});

describe("turning card payment on", () => {
  const call = (body: unknown) => PATCH(new Request("https://events.imsda.test/x", { method: "PATCH", body: JSON.stringify(body) }), { params: Promise.resolve({ eventId: "event_1" }) });
  beforeEach(() => vi.clearAllMocks());

  it("is for system administrators only", async () => {
    dependencies.getCurrentSession.mockResolvedValue({ user: { id: "u", globalRole: null } });
    expect((await call({ enabled: true })).status).toBe(403);
    expect(dependencies.setOnline).not.toHaveBeenCalled();
  });

  it("passes the choice through for an administrator and refuses anything else", async () => {
    dependencies.getCurrentSession.mockResolvedValue({ user: { id: "u", globalRole: "SYSTEM_ADMIN" } });
    expect((await call({ enabled: "yes" })).status).toBe(400);
    expect((await call({ enabled: true })).status).toBe(200);
    expect(dependencies.setOnline).toHaveBeenCalledWith("event_1", "u", true);
  });
});
