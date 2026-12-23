import { beforeEach, describe, expect, it, vi } from "vitest";

/** Price checks and payment attempts for merchandise (#147) are limited apart. */
const mocks = vi.hoisted(() => ({
  payment: vi.fn(),
  quoteLimit: vi.fn(),
  quote: vi.fn(async () => ({ totalCents: 3000, feeCents: 0 })),
  pay: vi.fn(async () => ({ status: "SUCCEEDED" })),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/rate-limit/service", () => ({ checkPublicPaymentRateLimit: mocks.payment, checkPublicMerchandiseQuoteRateLimit: mocks.quoteLimit }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/merchandise/card-payments", () => ({
  MerchandiseCardError: class extends Error {},
  getMerchandiseCardView: vi.fn(),
  payForMerchandise: mocks.pay,
  quoteMerchandisePurchase: mocks.quote,
}));

import { merchandiseRequestResponse } from "@/modules/merchandise/card-payment-http";

const lines = [{ variantId: "v1", quantity: 1 }];
const send = (body: string) => merchandiseRequestResponse(
  new Request("https://events.imsda.test/api/public/manage/synthetic/merchandise", { method: "POST", body }),
  { kind: "private-link", token: "synthetic" },
  "synthetic",
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.payment.mockResolvedValue({ allowed: false });
  mocks.quoteLimit.mockResolvedValue({ allowed: true });
});

describe("merchandise card rate limits", () => {
  it("a price check does not use the payment budget", async () => {
    expect((await send(JSON.stringify({ action: "quote", lines }))).status).toBe(200);
    expect(mocks.payment).not.toHaveBeenCalled();
  });

  it("a payment, or an unreadable request, uses the payment budget", async () => {
    const pay = { action: "pay", idempotencyKey: "00000000-0000-4000-8000-000000000000", sourceId: "s", expectedTotalCents: 3000, lines };
    expect((await send(JSON.stringify(pay))).status).toBe(429);
    expect((await send("not json")).status).toBe(429);
    expect(mocks.payment).toHaveBeenCalledTimes(2);
    expect(mocks.quoteLimit).not.toHaveBeenCalled();
    expect(mocks.pay).not.toHaveBeenCalled();
  });
});
