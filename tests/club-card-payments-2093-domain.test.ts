import { describe, expect, it } from "vitest";
import {
  BUILT_CLUB_PAYMENT_PROVIDERS,
  canTransition,
  cardStateFor,
  cleanBusinessName,
  CLUB_PAYMENT_STAFF_ACTIONS,
  SQUARE_OAUTH_SCOPES,
  takesCardPayments,
  tokenNeedsRenewal,
} from "@/modules/club-payments/domain";
import { clubOptionalFeatureDefinitions, CLUB_OPTIONAL_FEATURE_KEYS } from "@/modules/club-features/domain";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";

/** Club card payments, part 1 (#2093): the pure rules. Synthetic values only. */

describe("connection status rules", () => {
  it("allows each action only from its own status", () => {
    expect(canTransition("approve", "PENDING_APPROVAL")).toBe(true);
    expect(canTransition("approve", "APPROVED")).toBe(false);
    expect(canTransition("approve", "PAUSED")).toBe(false);
    expect(canTransition("approve", "DISCONNECTED")).toBe(false);
    expect(canTransition("pause", "APPROVED")).toBe(true);
    expect(canTransition("pause", "PENDING_APPROVAL")).toBe(false);
    expect(canTransition("resume", "PAUSED")).toBe(true);
    expect(canTransition("resume", "APPROVED")).toBe(false);
    for (const status of ["PENDING_APPROVAL", "APPROVED", "PAUSED"] as const) expect(canTransition("disconnect", status)).toBe(true);
    expect(canTransition("disconnect", "DISCONNECTED")).toBe(false);
    expect(CLUB_PAYMENT_STAFF_ACTIONS).toEqual(["approve", "pause", "resume", "disconnect"]);
  });

  it("takes card payments only when approved and the feature is on", () => {
    expect(takesCardPayments("APPROVED", true)).toBe(true);
    expect(takesCardPayments("APPROVED", false)).toBe(false);
    for (const status of ["PENDING_APPROVAL", "PAUSED", "DISCONNECTED"] as const) expect(takesCardPayments(status, true)).toBe(false);
  });

  it("maps a status to the club's status card, and none to not connected", () => {
    expect(cardStateFor(null)).toBe("NOT_CONNECTED");
    expect(cardStateFor("DISCONNECTED")).toBe("NOT_CONNECTED");
    expect(cardStateFor("PENDING_APPROVAL")).toBe("WAITING");
    expect(cardStateFor("APPROVED")).toBe("APPROVED");
    expect(cardStateFor("PAUSED")).toBe("PAUSED");
  });

  it("builds Square, Stripe and PayPal, and Square asks for only the payment and business-name permissions", () => {
    expect(BUILT_CLUB_PAYMENT_PROVIDERS).toEqual(["SQUARE", "STRIPE", "PAYPAL"]);
    expect([...SQUARE_OAUTH_SCOPES]).toEqual(["PAYMENTS_WRITE", "PAYMENTS_READ", "MERCHANT_PROFILE_READ"]);
  });
});

describe("token renewal timing and business names", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  it("renews a token with under seven days left, not one with more, and ignores no expiry", () => {
    expect(tokenNeedsRenewal(new Date("2026-12-09T12:00:00Z"), now)).toBe(true);
    expect(tokenNeedsRenewal(new Date("2026-12-11T12:00:00Z"), now)).toBe(false);
    expect(tokenNeedsRenewal(new Date("2026-12-01T12:00:00Z"), now)).toBe(true);
    expect(tokenNeedsRenewal(null, now)).toBe(false);
  });

  it("cleans a business name to short plain text", () => {
    expect(cleanBusinessName("  Test   Church\u0000 Fund ")).toBe("Test Church Fund");
    expect(cleanBusinessName("")).toBeNull();
    expect(cleanBusinessName(42)).toBeNull();
    expect(cleanBusinessName("x".repeat(500))).toHaveLength(120);
  });
});

describe("the Card payments optional feature", () => {
  it("is a listed feature, in plain words, saying whose account it is, the approval and that nothing is charged", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS).toContain("card-payments");
    const { title, description } = clubOptionalFeatureDefinitions["card-payments"];
    expect(title).toBe("Card payments");
    expect(description).toMatch(/church's own Square, Stripe or PayPal account/);
    expect(description).toMatch(/not the conference's/);
    expect(description).toMatch(/approve/);
    expect(description).toMatch(/connecting charges nothing/i);
  });
});

describe("Square OAuth configuration", () => {
  const base = { SQUARE_OAUTH_APPLICATION_ID: "sandbox-sq0idb-synthetic", SQUARE_OAUTH_APPLICATION_SECRET: "synthetic-secret", APP_BASE_URL: "https://events.example.test" };

  it("defaults to sandbox and builds the callback address", () => {
    const config = getSquareOAuthConfiguration(base);
    expect(config.configured).toBe(true);
    expect(config.environment).toBe("sandbox");
    expect(config.apiUrl).toBe("https://connect.squareupsandbox.com");
    expect(config.redirectUri).toBe("https://events.example.test/api/club-payments/square/callback");
  });

  it("is not configured while the application id or secret is empty", () => {
    expect(getSquareOAuthConfiguration({ ...base, SQUARE_OAUTH_APPLICATION_ID: "" }).configured).toBe(false);
    expect(getSquareOAuthConfiguration({ ...base, SQUARE_OAUTH_APPLICATION_SECRET: "" }).configured).toBe(false);
    expect(getSquareOAuthConfiguration({}).configured).toBe(false);
  });

  it("refuses production unless both enable switches are on, and the app id must match the environment", () => {
    const production: Record<string, string> = { ...base, SQUARE_ENVIRONMENT: "production", SQUARE_OAUTH_APPLICATION_ID: "sq0idp-synthetic" };
    expect(getSquareOAuthConfiguration(production).configured).toBe(false);
    expect(getSquareOAuthConfiguration({ ...production, SQUARE_ENABLE_PRODUCTION: "true" }).configured).toBe(false);
    expect(getSquareOAuthConfiguration({ ...production, SQUARE_OAUTH_ENABLE_PRODUCTION: "true" }).configured).toBe(false);
    expect(getSquareOAuthConfiguration({ ...production, SQUARE_ENABLE_PRODUCTION: "true", SQUARE_OAUTH_ENABLE_PRODUCTION: "false" }).configured).toBe(false);
    production.SQUARE_OAUTH_ENABLE_PRODUCTION = "true";
    const enabled = getSquareOAuthConfiguration({ ...production, SQUARE_ENABLE_PRODUCTION: "true" });
    expect(enabled.configured).toBe(true);
    expect(enabled.environment).toBe("production");
    expect(enabled.apiUrl).toBe("https://connect.squareup.com");
    // A sandbox app id with production selected, and a production id in sandbox, are both refused.
    expect(getSquareOAuthConfiguration({ ...production, SQUARE_ENABLE_PRODUCTION: "true", SQUARE_OAUTH_APPLICATION_ID: "sandbox-sq0idb-synthetic" }).configured).toBe(false);
    expect(getSquareOAuthConfiguration({ ...base, SQUARE_OAUTH_APPLICATION_ID: "sq0idp-synthetic" }).configured).toBe(false);
  });

  it("refuses an environment that is not sandbox or production", () => {
    expect(getSquareOAuthConfiguration({ ...base, SQUARE_ENVIRONMENT: "staging" }).configured).toBe(false);
  });
});
