import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/** Club card payments, Stripe (#2096): what the pay page says for a Stripe checkout that is still open. Synthetic data only. */
vi.mock("server-only", () => ({}));
vi.mock("next/script", () => ({ default: () => null }));

import { ClubChargePayment } from "@/components/club-charge-payment";
import type { PublicChargeView } from "@/modules/club-payments/charge-checkout";

const TOKEN = "T".repeat(43);

function view(overrides: Partial<PublicChargeView> = {}, provider: "STRIPE" | "SQUARE" = "STRIPE"): PublicChargeView {
  return {
    clubName: "Test Club",
    description: "Camporee fee",
    status: "OPEN",
    refund: { state: "NONE", refundedCents: 0, refundedAt: null },
    quote: { amountCents: 2500, surchargeCents: 106, totalCents: 2606 },
    payerPaysCardFee: true,
    confirming: false,
    stripeCheckoutOpen: false,
    paypalCheckoutOpen: false,
    state: provider === "STRIPE"
      ? { available: true, provider: "STRIPE", stripe: { mode: "test" } }
      : { available: true, provider: "SQUARE", square: { applicationId: "sq0idp-synthetic", locationId: "LOC", scriptUrl: "https://sandbox.web.squarecdn.com/v1/square.js", environment: "sandbox" } },
    ...overrides,
  };
}

const render = (v: PublicChargeView, returnedFrom: string | null = null) => renderToStaticMarkup(createElement(ClubChargePayment, { token: TOKEN, view: v, returnedFrom }));

describe("the pay page for a Stripe checkout that is still open", () => {
  it("offers to continue to Stripe, and never says the payment was sent", () => {
    const html = render(view({ confirming: true, stripeCheckoutOpen: true }));
    expect(html).toContain("Continue to Stripe");
    expect(html).toContain("Your payment is not finished yet");
    expect(html).not.toContain("Your payment was sent");
    expect(html).not.toContain("waiting for the confirmation");
  });

  it("offers it after the payer came back from Stripe unpaid", () => {
    expect(render(view({ confirming: true, stripeCheckoutOpen: true }), "canceled")).toContain("Continue to Stripe");
  });

  it("waits for the confirmation when the payer has just come back from Stripe's paid page", () => {
    const html = render(view({ confirming: true, stripeCheckoutOpen: true }), "paid");
    expect(html).toContain("Your payment was sent");
    expect(html).not.toContain("Continue to Stripe");
  });

  it("shows the plain pay button when no checkout is open", () => {
    const html = render(view());
    expect(html).toContain("Pay $26.06");
    expect(html).not.toContain("Continue to Stripe");
  });

  it("keeps Square's confirming message as it was", () => {
    const html = render(view({ confirming: true }, "SQUARE"));
    expect(html).toContain("Your payment was sent");
    expect(html).not.toContain("Continue to Stripe");
  });

  it("resets the button when the page is restored from the back-forward cache", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile("components/club-charge-payment.tsx", "utf8");
    expect(source).toMatch(/addEventListener\("pageshow"/);
    expect(source).toMatch(/event\.persisted/);
  });
});
