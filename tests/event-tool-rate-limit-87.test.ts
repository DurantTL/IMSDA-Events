import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Every attendee event tool operation (#87) passes the real rate-limit policy checks. Only the database is faked. */

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(async () => [{ count: 1, windowEndsAt: new Date(Date.now() + 60_000) }]),
  rateLimitBucket: { deleteMany: vi.fn() },
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));

import { checkExhibitorRateLimit, checkNetworkingRateLimit } from "@/modules/rate-limit/service";

beforeEach(() => {
  vi.stubEnv("RATE_LIMIT_HASH_SECRET", "test-only-rate-limit-secret-with-at-least-32-characters");
});
afterEach(() => vi.unstubAllEnvs());

const request = new Request("https://events.imsda.test/api/attendee/booth-leads");

describe("attendee event tool rate limits", () => {
  it.each(["read", "share", "withdraw", "followup", "export"] as const)("accepts the exhibitor %s policy", async (operation) => {
    await expect(checkExhibitorRateLimit(request, "account-1", operation)).resolves.toMatchObject({ allowed: true });
  });

  it.each(["request", "respond", "profile", "withdraw", "safety"] as const)("accepts the networking %s policy", async (operation) => {
    await expect(checkNetworkingRateLimit(request, "account-1", operation)).resolves.toMatchObject({ allowed: true });
  });
});
