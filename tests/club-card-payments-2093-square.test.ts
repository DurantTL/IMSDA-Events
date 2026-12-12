import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createSquareOAuthAdapter } from "@/modules/club-payments/square-oauth-adapter";
import { ClubPaymentProviderError } from "@/modules/club-payments/provider";
import { getSquareOAuthConfiguration } from "@/modules/club-payments/square-oauth-config";

/** The Square adapter for club connections (#2093), with every HTTP call mocked. Synthetic values only. */

const configuration = getSquareOAuthConfiguration({
  SQUARE_OAUTH_APPLICATION_ID: "sandbox-sq0idb-synthetic",
  SQUARE_OAUTH_APPLICATION_SECRET: "synthetic-app-secret",
  APP_BASE_URL: "https://events.example.test",
});

type Call = { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null };
const calls: Call[] = [];
let replies: Array<{ status: number; body: unknown } | "network-error"> = [];

const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
  calls.push({
    url: String(input),
    method: String(init?.method),
    headers: init?.headers as Record<string, string>,
    body: init?.body ? JSON.parse(String(init.body)) : null,
  });
  const next = replies.shift();
  if (!next || next === "network-error") throw new TypeError("connection refused with secret-detail");
  return new Response(JSON.stringify(next.body), { status: next.status, headers: { "content-type": "application/json" } });
}) as typeof fetch;

const adapter = createSquareOAuthAdapter({ fetcher, configuration });

beforeEach(() => {
  calls.length = 0;
  replies = [];
});

describe("Square's sign-in address", () => {
  it("goes to the sandbox host with minimal scopes, the state and the callback address", async () => {
    const url = new URL(await adapter.authorizeUrl("state-123"));
    expect(url.origin).toBe("https://connect.squareupsandbox.com");
    expect(url.pathname).toBe("/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe("sandbox-sq0idb-synthetic");
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(["PAYMENTS_WRITE", "PAYMENTS_READ", "MERCHANT_PROFILE_READ"]);
    expect(url.searchParams.get("state")).toBe("state-123");
    expect(url.searchParams.get("redirect_uri")).toBe("https://events.example.test/api/club-payments/square/callback");
    expect(url.toString()).not.toContain("synthetic-app-secret");
  });

  it("uses the production host only when production is enabled", async () => {
    const production = createSquareOAuthAdapter({
      fetcher,
      configuration: getSquareOAuthConfiguration({
        SQUARE_ENVIRONMENT: "production",
        SQUARE_ENABLE_PRODUCTION: "true",
        SQUARE_OAUTH_ENABLE_PRODUCTION: "true",
        SQUARE_OAUTH_APPLICATION_ID: "sq0idp-synthetic",
        SQUARE_OAUTH_APPLICATION_SECRET: "synthetic-app-secret",
      }),
    });
    expect(new URL(await production.authorizeUrl("s")).origin).toBe("https://connect.squareup.com");
  });

  it("says it is not configured, and refuses to start, without the app settings", () => {
    const unset = createSquareOAuthAdapter({ fetcher, configuration: getSquareOAuthConfiguration({}) });
    expect(unset.isConfigured()).toBe(false);
    expect(() => unset.authorizeUrl("s")).toThrow(ClubPaymentProviderError);
  });
});

describe("finishing a connection", () => {
  it("exchanges the code on the server, then reads the business name and main location", async () => {
    replies = [
      { status: 200, body: { access_token: "access-synthetic", refresh_token: "refresh-synthetic", expires_at: "2027-01-02T00:00:00Z", merchant_id: "MERCHANT1" } },
      { status: 200, body: { merchant: { business_name: "  Test   Church ", main_location_id: "LOC1" } } },
    ];
    const connection = await adapter.completeConnection("one-time-code");
    expect(connection).toEqual({
      accessToken: "access-synthetic",
      refreshToken: "refresh-synthetic",
      expiresAt: new Date("2027-01-02T00:00:00Z"),
      accountId: "MERCHANT1",
      locationId: "LOC1",
      businessName: "Test Church",
    });
    expect(calls[0]).toMatchObject({ url: "https://connect.squareupsandbox.com/oauth2/token", method: "POST" });
    expect(calls[0]!.body).toMatchObject({ grant_type: "authorization_code", code: "one-time-code", client_id: "sandbox-sq0idb-synthetic" });
    expect(calls[1]).toMatchObject({ url: "https://connect.squareupsandbox.com/v2/merchants/me", method: "GET" });
    expect(calls[1]!.headers.Authorization).toBe("Bearer access-synthetic");
  });

  it("fails with a fixed sentence that holds nothing Square sent back", async () => {
    replies = [{ status: 400, body: { errors: [{ code: "BAD_CODE", detail: "code abc-secret-detail is wrong" }] } }];
    const error = await adapter.completeConnection("code").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ClubPaymentProviderError);
    expect(JSON.stringify([(error as Error).message, (error as Error).name])).not.toMatch(/secret-detail|abc/);
    replies = ["network-error"];
    const unreachable = await adapter.completeConnection("code").catch((caught: unknown) => caught);
    expect(unreachable).toMatchObject({ code: "UNAVAILABLE" });
    expect((unreachable as Error).message).not.toMatch(/secret-detail/);
  });

  it("rejects a reply without a token or a merchant", async () => {
    replies = [{ status: 200, body: { merchant_id: "M" } }];
    await expect(adapter.completeConnection("code")).rejects.toMatchObject({ code: "REJECTED" });
    replies = [{ status: 200, body: { access_token: "a", refresh_token: "r" } }];
    await expect(adapter.completeConnection("code")).rejects.toMatchObject({ code: "REJECTED" });
  });
});

describe("renewing and revoking", () => {
  it("renews with the refresh token and keeps it when Square does not send a new one", async () => {
    replies = [{ status: 200, body: { access_token: "access-2", expires_at: "2027-02-01T00:00:00Z" } }];
    const tokens = await adapter.renew("refresh-1");
    expect(tokens).toEqual({ accessToken: "access-2", refreshToken: "refresh-1", expiresAt: new Date("2027-02-01T00:00:00Z") });
    expect(calls[0]!.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1" });
  });

  it("revokes with the application secret, and reports a failure instead of throwing", async () => {
    replies = [{ status: 200, body: { success: true } }];
    await expect(adapter.revoke("access-1")).resolves.toBe("REVOKED");
    expect(calls[0]).toMatchObject({ url: "https://connect.squareupsandbox.com/oauth2/revoke" });
    expect(calls[0]!.headers.Authorization).toBe("Client synthetic-app-secret");
    expect(calls[0]!.body).not.toHaveProperty("revoke_only_access_token");
    replies = [{ status: 200, body: { success: true } }];
    await expect(adapter.revoke("access-1", { onlyThisToken: true })).resolves.toBe("REVOKED");
    expect(calls[1]!.body).toMatchObject({ access_token: "access-1", revoke_only_access_token: true });
    replies = [{ status: 500, body: {} }];
    await expect(adapter.revoke("access-1")).resolves.toBe("FAILED");
    replies = ["network-error"];
    await expect(adapter.revoke("access-1")).resolves.toBe("FAILED");
  });
});
