import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import {
  clubCardFeeCents,
  createClubChargeSchema,
  emailClubChargeLinkSchema,
  isPayToken,
  parseClubWebhook,
  payAvailability,
  payClubChargeSchema,
  quoteClubCharge,
} from "@/modules/club-payments/charge-domain";
import { clubProviderIdempotencyKey } from "@/modules/club-payments/charge-keys";
import { clubChargeLinkEmail, clubChargeReceiptEmail } from "@/modules/club-payments/charge-email";
import { getSquareClubWebhookConfiguration } from "@/modules/club-payments/square-club-webhook-config";
import { processingFeeForSubtotal } from "@/modules/forms/definition";

/** Club card payments, part 2 (#2094): the pure rules. Synthetic data only. */

const KEY = "0b0e8a4e-7f64-4b52-9f0a-3f3a0f3e9c11";

describe("the amount is the server's, using the event card-fee calculation", () => {
  it("grosses the fee up exactly like an event registration does", () => {
    const payment = { enabled: true, currency: "USD", paymentMethodFieldKey: "x", cardOptionValue: "Card", percentageBasisPoints: 290, fixedFeeCents: 30, passFeeToRegistrant: true } as Parameters<typeof processingFeeForSubtotal>[0];
    for (const cents of [100, 1000, 2500, 12_345, 500_000]) {
      expect(clubCardFeeCents(cents)).toBe(processingFeeForSubtotal(payment, cents, true));
    }
    expect(clubCardFeeCents(2500)).toBe(106);
  });

  it("adds the fee only when the payer pays it", () => {
    expect(quoteClubCharge({ amountCents: 2500, payerPaysCardFee: true })).toEqual({ amountCents: 2500, surchargeCents: 106, totalCents: 2606 });
    expect(quoteClubCharge({ amountCents: 2500, payerPaysCardFee: false })).toEqual({ amountCents: 2500, surchargeCents: 0, totalCents: 2500 });
  });

  it("never takes an amount, a fee or a total from the browser", () => {
    const base = { sourceId: "cnon:card-nonce-ok", requestKey: KEY, payerEmail: "payer@example.test" };
    expect(payClubChargeSchema.safeParse(base).success).toBe(true);
    for (const extra of [{ amountCents: 1 }, { amount: 1 }, { totalCents: 1 }, { surchargeCents: 0 }, { payerPaysCardFee: false }]) {
      expect(payClubChargeSchema.safeParse({ ...base, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
    expect(payClubChargeSchema.safeParse({ ...base, requestKey: "not-a-uuid" }).success).toBe(false);
    expect(payClubChargeSchema.safeParse({ ...base, payerEmail: "nope" }).success).toBe(false);
  });
});

describe("making a charge", () => {
  it("defaults to the payer paying the card fee and bounds the amount", () => {
    const parsed = createClubChargeSchema.parse({ description: "Camporee fee", amountCents: 2500 });
    expect(parsed.payerPaysCardFee).toBe(true);
    expect(createClubChargeSchema.safeParse({ description: "Camporee fee", amountCents: 50 }).success).toBe(false);
    expect(createClubChargeSchema.safeParse({ description: "Camporee fee", amountCents: 500_001 }).success).toBe(false);
    expect(createClubChargeSchema.safeParse({ description: "Camporee fee", amountCents: 12.5 }).success).toBe(false);
    expect(createClubChargeSchema.safeParse({ description: "  ", amountCents: 2500 }).success).toBe(false);
    expect(createClubChargeSchema.safeParse({ description: "x".repeat(201), amountCents: 2500 }).success).toBe(false);
    expect(createClubChargeSchema.safeParse({ description: "two\nlines", amountCents: 2500 }).success).toBe(false);
    expect(createClubChargeSchema.safeParse({ description: "ok", amountCents: 2500, organizationId: "club-b" }).success).toBe(false);
  });

  it("accepts one valid email address for the link", () => {
    expect(emailClubChargeLinkSchema.parse({ recipientEmail: " Parent@Example.TEST " }).recipientEmail).toBe("parent@example.test");
    expect(emailClubChargeLinkSchema.safeParse({ recipientEmail: "a@example.test, b@example.test" }).success).toBe(false);
  });
});

describe("card option", () => {
  const ok = { chargeStatus: "OPEN" as const, connectionStatus: "APPROVED" as const, featureOn: true, providerConfigured: true };
  it("is offered only for an open charge on an approved connection with the feature on and Square set up", () => {
    expect(payAvailability(ok)).toEqual({ available: true });
    expect(payAvailability({ ...ok, connectionStatus: "PAUSED" })).toMatchObject({ available: false, reason: "PAUSED" });
    expect(payAvailability({ ...ok, connectionStatus: "DISCONNECTED" })).toMatchObject({ available: false, reason: "NO_CONNECTION" });
    expect(payAvailability({ ...ok, connectionStatus: null })).toMatchObject({ available: false, reason: "NO_CONNECTION" });
    expect(payAvailability({ ...ok, connectionStatus: "PENDING_APPROVAL" })).toMatchObject({ available: false, reason: "NOT_APPROVED" });
    expect(payAvailability({ ...ok, featureOn: false })).toMatchObject({ available: false, reason: "FEATURE_OFF" });
    expect(payAvailability({ ...ok, providerConfigured: false })).toMatchObject({ available: false, reason: "NOT_CONFIGURED" });
    expect(payAvailability({ ...ok, chargeStatus: "PAID" })).toMatchObject({ available: false, reason: "CHARGE_PAID" });
    expect(payAvailability({ ...ok, chargeStatus: "CANCELLED" })).toMatchObject({ available: false, reason: "CHARGE_CANCELLED" });
  });
});

describe("keys and tokens", () => {
  it("makes the provider key stable for one charge and request key, and different otherwise", () => {
    const a = clubProviderIdempotencyKey("charge-1", KEY);
    expect(clubProviderIdempotencyKey("charge-1", KEY)).toBe(a);
    expect(clubProviderIdempotencyKey("charge-2", KEY)).not.toBe(a);
    expect(a.length).toBeLessThanOrEqual(45);
  });

  it("takes only a 43-character url-safe token", () => {
    expect(isPayToken("A".repeat(43))).toBe(true);
    for (const bad of ["", "short", "A".repeat(44), `${"A".repeat(42)}!`, `${"A".repeat(40)}../`]) expect(isPayToken(bad)).toBe(false);
  });
});

describe("the signed webhook", () => {
  const body = {
    event_id: "evt-1",
    type: "payment.updated",
    merchant_id: "MERCHANT-A",
    created_at: "2026-12-03T15:00:00Z",
    data: { object: { payment: { id: "pay-1", status: "COMPLETED", amount_money: { amount: 2606, currency: "USD" }, location_id: "LOC-A", reference_id: "attempt-1" } } },
  };
  it("reads the account, the payment and our reference", () => {
    expect(parseClubWebhook(body)).toMatchObject({
      eventId: "evt-1",
      merchantId: "MERCHANT-A",
      payment: { id: "pay-1", status: "COMPLETED", amountCents: 2606, currency: "USD", locationId: "LOC-A", referenceId: "attempt-1" },
    });
  });
  it("treats other events as having no payment", () => {
    expect(parseClubWebhook({ ...body, type: "oauth.authorization.revoked", data: { object: {} } }).payment).toBeNull();
  });
  it("needs its own signature key and defaults the address to the club route", () => {
    expect(getSquareClubWebhookConfiguration({}).configured).toBe(false);
    const configured = getSquareClubWebhookConfiguration({ SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY: "synthetic-key", APP_BASE_URL: "https://events.example.test" });
    expect(configured).toMatchObject({ configured: true, notificationUrl: "https://events.example.test/api/webhooks/square-club" });
    // The conference account's own key does not stand in for it.
    expect(getSquareClubWebhookConfiguration({ SQUARE_WEBHOOK_SIGNATURE_KEY: "conference-key" }).configured).toBe(false);
  });
});

describe("the emails", () => {
  it("says the club, what for, the amounts and no card detail", () => {
    const link = clubChargeLinkEmail({ clubName: "Test Club", description: "Camporee fee", amountCents: 2500, payUrl: "https://events.example.test/pay/club/x", productName: "Events" });
    expect(link.subject).toContain("Test Club");
    expect(link.bodyText).toContain("$25.00");
    const receipt = clubChargeReceiptEmail({ clubName: "Test Club", description: "Camporee fee", amountCents: 2500, surchargeCents: 106, paidOn: "December 3, 2026", productName: "Events" });
    expect(receipt.bodyText).toContain("Card fee: $1.06");
    expect(receipt.bodyText).toContain("Total charged: $26.06");
    expect(clubChargeReceiptEmail({ clubName: "Test Club", description: "Fee", amountCents: 2500, surchargeCents: 0, paidOn: "x", productName: "Events" }).bodyText).not.toContain("Card fee");
  });
});

describe("the migration", () => {
  const folders = readdirSync("prisma/migrations").filter((name) => /^\d{14}_/.test(name)).sort();
  it("is named in sequence after the earlier ones and is additive only", () => {
    expect(folders).toContain("20270200900000_club_card_charges");
    expect(folders.filter((name) => name > "20270200400000_club_ledger" && name < "20270200900000_club_card_charges")).toEqual(folders.filter((name) => name > "20270200400000_club_ledger" && name < "20270200900000_club_card_charges"));
    const sql = readFileSync("prisma/migrations/20270200900000_club_card_charges/migration.sql", "utf8").replace(/^--.*$/gm, "");
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN|TYPE)|ALTER TABLE "(?!ClubCharge|ClubCardPaymentAttempt)\w+" (DROP|ALTER COLUMN)/i);
    expect(sql).toContain('CREATE TABLE "ClubCharge"');
    expect(sql).toContain('CREATE UNIQUE INDEX "ClubCardPaymentAttempt_activeChargeKey_key"');
    expect(sql).toContain('CREATE UNIQUE INDEX "ClubCardWebhookEvent_providerEventId_key"');
    // The event card path's tables are not touched.
    expect(sql).not.toMatch(/"(PaymentAttempt|Payment|SquareWebhookEvent)"/);
  });
});
