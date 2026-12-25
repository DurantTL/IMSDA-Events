import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The limits one person meets on `/api/sign-in`, with the real route and limit rules over an in-memory counter.
 * Synthetic data only.
 */

const mocks = vi.hoisted(() => ({ counts: new Map<string, number>() }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/security/turnstile", () => ({ requireTurnstile: async () => null, TURNSTILE_ACTIONS: { staffSignIn: "staff" } }));
vi.mock("@/modules/public-metrics/record", () => ({ countPublicMetric: vi.fn() }));
vi.mock("@/modules/account-merge/unified-sign-in", () => ({ unifiedPasswordSignIn: async () => ({ kind: "refused" }) }));
vi.mock("@/modules/rate-limit/repository", () => ({
  enforceRateLimitRules: async (rules: Array<{ policy: string; subjectHash: string; limit: number; windowSeconds: number }>) => {
    const decisions = rules.map((rule) => {
      const key = `${rule.policy}:${rule.subjectHash}`;
      const count = (mocks.counts.get(key) ?? 0) + 1;
      mocks.counts.set(key, count);
      return { policy: rule.policy, allowed: count <= rule.limit, limit: rule.limit, remaining: Math.max(0, rule.limit - count), count, windowSeconds: rule.windowSeconds, resetAfterSeconds: rule.windowSeconds };
    });
    return { allowed: decisions.every((decision) => decision.allowed), decisions };
  },
  refundRateLimitRule: vi.fn(),
}));

import { POST } from "@/app/api/sign-in/route";
import { staffLoginBudgets } from "@/modules/rate-limit/service";

async function attempt(email: string, address: string) {
  const response = await POST(new Request("https://events.imsda.test/api/sign-in", {
    method: "POST",
    headers: { origin: "https://events.imsda.test", "content-type": "application/json", "x-forwarded-for": address },
    body: JSON.stringify({ email, password: "not-the-password" }),
  }));
  return response.status;
}

beforeEach(() => {
  mocks.counts.clear();
  vi.stubEnv("RATE_LIMIT_TRUSTED_PROXY_HOPS", "1");
  vi.stubEnv("RATE_LIMIT_CLIENT_IP_HEADER", "x-forwarded-for");
});

afterEach(() => vi.unstubAllEnvs());

describe("the limits on /api/sign-in are the staff sign-in budgets", () => {
  it("allows the per address and account budget from one device network", async () => {
    for (let index = 0; index < staffLoginBudgets.clientAccount; index += 1) {
      expect(await attempt("desk@example.test", "192.0.2.10")).toBe(401);
    }
    expect(await attempt("desk@example.test", "192.0.2.10")).toBe(429);
  });

  it("allows the per account budget across several addresses", async () => {
    for (let index = 0; index < staffLoginBudgets.account; index += 1) {
      expect(await attempt("desk@example.test", `192.0.2.${20 + (index % 4)}`)).toBe(401);
    }
    expect(await attempt("desk@example.test", "192.0.2.99")).toBe(429);
  });

  it("allows the per address budget across several accounts on one venue network", async () => {
    for (let index = 0; index < staffLoginBudgets.client; index += 1) {
      expect(await attempt(`person${index}@example.test`, "192.0.2.50")).toBe(401);
    }
    expect(await attempt("one-more@example.test", "192.0.2.50")).toBe(429);
  });
});
