import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1560: the page-count beacon route answers 204 for everything and counts only what is allowed. */

const mocks = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/public-metrics/pages-repository", () => ({ recordPageHit: mocks.record }));

import { POST } from "@/app/api/public-metrics/page/route";

const post = (body: string, headers: Record<string, string> = {}) =>
  POST(new Request("http://localhost/api/public-metrics/page", { method: "POST", body, headers: { "user-agent": "Mozilla/5.0 Synthetic", ...headers } }));

beforeEach(() => mocks.record.mockClear());

describe("POST /api/public-metrics/page", () => {
  it("records a valid hit with the user agent for the bot rule only", async () => {
    const response = await post(JSON.stringify({ path: "/events/x", landing: true, ttfbMs: 120 }));
    expect(response.status).toBe(204);
    expect(mocks.record).toHaveBeenCalledWith({ path: "/events/x", landing: true, ttfbMs: 120, userAgent: "Mozilla/5.0 Synthetic" });
  });
  it("answers 204 and counts nothing for extra fields, bad JSON, oversize bodies and opted-out visitors", async () => {
    for (const body of [JSON.stringify({ path: "/events", userId: "u1" }), "not json", JSON.stringify({ path: "x".repeat(2000) })]) {
      expect((await post(body)).status).toBe(204);
    }
    expect((await post(JSON.stringify({ path: "/events" }), { "sec-gpc": "1" })).status).toBe(204);
    expect((await post(JSON.stringify({ path: "/events" }), { dnt: "1" })).status).toBe(204);
    expect(mocks.record).not.toHaveBeenCalled();
  });
});
