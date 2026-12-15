import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: onRequestError counts public server errors, and nothing for opted-out visitors or the staff workspace. Synthetic data only. */

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ executeRaw: vi.fn(), logError: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    $executeRaw: mocks.executeRaw,
    publicPageDaily: { findMany: async () => [] },
    publicErrorDaily: { findMany: async () => [] },
  }),
}));
vi.mock("@/lib/logger", () => ({ logWarn: vi.fn(), logError: mocks.logError, logInfo: vi.fn() }));

import { onRequestError } from "@/instrumentation";
import { flushPageTallies } from "@/modules/public-metrics/pages-repository";

const browser = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const fail = (routePath: string, headers: Record<string, string> = {}) =>
  onRequestError(
    new Error("Boom for pat@example.org"),
    { path: "/events/x", method: "GET", headers: { "user-agent": browser, ...headers } },
    { routerKind: "App Router", routePath, routeType: "render", renderSource: "react-server-components", revalidateReason: undefined } as never,
  );

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  mocks.executeRaw.mockResolvedValue(1);
  await flushPageTallies();
  vi.clearAllMocks();
  mocks.executeRaw.mockResolvedValue(1);
});

describe("onRequestError public counts", () => {
  it("records a public page error (control)", async () => {
    await fail("/(public)/events/[eventSlug]");
    await flushPageTallies();
    expect(mocks.executeRaw).toHaveBeenCalled();
  });
  it("records nothing for Global Privacy Control or Do Not Track", async () => {
    await fail("/(public)/events/[eventSlug]", { "sec-gpc": "1" });
    await fail("/(public)/events/[eventSlug]", { dnt: "1" });
    await flushPageTallies();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });
  it("records nothing for a staff workspace route", async () => {
    await fail("/(workspace)/admin/analytics");
    await flushPageTallies();
    expect(mocks.executeRaw).not.toHaveBeenCalled();
  });
});
