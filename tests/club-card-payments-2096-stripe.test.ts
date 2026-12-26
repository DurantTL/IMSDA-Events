import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 4 (#2096): Stripe Connect for a club's church account. The settings, the signed-webhook check, how
 * Stripe's events are read, the two adapters (connection and checkout) and the webhook route. Nothing reaches Stripe: every
 * call goes through a recording `fetch`. Synthetic values only.
 */
const handled = vi.hoisted(() => ({ process: vi.fn(), alert: vi.fn(), review: vi.fn(), refundAlert: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: () => undefined }));
vi.mock("@/modules/club-payments/charge-webhook", () => ({
  processClubCardWebhook: (...args: unknown[]) => handled.process(...args),
  ClubRefundAwaitingPaymentError: class ClubRefundAwaitingPaymentError extends Error {
    constructor(public refundId: string, public completed: boolean, public occurredAt: Date) { super("awaiting"); }
  },
}));
vi.mock("@/modules/club-payments/charge-alerts", () => ({
  alertClubPaymentNeedsReview: (...args: unknown[]) => handled.review(...args),
  alertClubRefundNeedsReview: (...args: unknown[]) => handled.refundAlert(...args),
}));
vi.mock("@/modules/operations/alerting", () => ({ dispatchAlerts: (...args: unknown[]) => handled.alert(...args) }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async () => undefined }));

import { getStripeConnectConfiguration } from "@/modules/club-payments/stripe-connect-config";
import { parseStripeClubWebhook, verifyStripeSignature } from "@/modules/club-payments/stripe-club-webhook";
import { encodeStripeForm } from "@/modules/club-payments/stripe-api";
import { createStripeOAuthAdapter } from "@/modules/club-payments/stripe-oauth-adapter";
import { createStripeClubCardProcessor } from "@/modules/club-payments/stripe-card-adapter";
import { SquareAdapterError } from "@/modules/payments/square-http";

const SECRET_KEY = "sk_test_syntheticSecretKey123";
const WEBHOOK_SECRET = "whsec_syntheticSigningSecret123";
const ENV = {
  STRIPE_CONNECT_SECRET_KEY: SECRET_KEY,
  STRIPE_CONNECT_CLIENT_ID: "ca_syntheticClientId123",
  STRIPE_CONNECT_WEBHOOK_SECRET: WEBHOOK_SECRET,
  APP_BASE_URL: "https://events.example.test",
};

describe("the Stripe platform settings", () => {
  it("is off while any setting is empty, so Stripe stays hidden", () => {
    expect(getStripeConnectConfiguration({}).configured).toBe(false);
    expect(getStripeConnectConfiguration({ ...ENV, STRIPE_CONNECT_SECRET_KEY: "" }).configured).toBe(false);
    expect(getStripeConnectConfiguration({ ...ENV, STRIPE_CONNECT_CLIENT_ID: "" }).configured).toBe(false);
    expect(getStripeConnectConfiguration({ ...ENV, STRIPE_CONNECT_CLIENT_ID: "not-a-client-id" }).configured).toBe(false);
    expect(getStripeConnectConfiguration({ ...ENV, STRIPE_CONNECT_SECRET_KEY: "pk_test_publishable" }).configured).toBe(false);
  });

  it("is configured in test mode, and takes payments only with the signing secret too", () => {
    const full = getStripeConnectConfiguration(ENV);
    expect(full).toMatchObject({ configured: true, webhookConfigured: true, mode: "test", redirectUri: "https://events.example.test/api/club-payments/stripe/callback" });
    const noWebhook = getStripeConnectConfiguration({ ...ENV, STRIPE_CONNECT_WEBHOOK_SECRET: "" });
    expect(noWebhook).toMatchObject({ configured: true, webhookConfigured: false });
    expect(getStripeConnectConfiguration({ ...ENV, STRIPE_CONNECT_WEBHOOK_SECRET: "not-a-secret" }).webhookConfigured).toBe(false);
  });

  it("refuses a live key unless production is switched on as well", () => {
    const live = { ...ENV, STRIPE_CONNECT_SECRET_KEY: "sk_live_syntheticLiveKey123" };
    expect(getStripeConnectConfiguration(live)).toMatchObject({ configured: false, webhookConfigured: false, mode: "live" });
    expect(getStripeConnectConfiguration({ ...live, STRIPE_CONNECT_ENABLE_PRODUCTION: "false" }).configured).toBe(false);
    expect(getStripeConnectConfiguration({ ...live, STRIPE_CONNECT_ENABLE_PRODUCTION: "true" })).toMatchObject({ configured: true, mode: "live" });
  });
});

describe("the form encoding", () => {
  it("nests keys the way Stripe reads them and leaves empty values out", () => {
    const encoded = encodeStripeForm({ mode: "payment", customer_email: null, line_items: [{ quantity: 1, price_data: { currency: "usd" } }], note: "a b&c" });
    expect(decodeURIComponent(encoded.replace(/\+/g, " "))).toBe("mode=payment&line_items[0][quantity]=1&line_items[0][price_data][currency]=usd&note=a b&c");
    expect(encoded).not.toContain("customer_email");
    expect(encoded).toContain("note=a%20b%26c");
  });
});

describe("the signed webhook check", () => {
  const NOW = new Date("2026-12-10T15:00:00Z");
  const body = '{"id":"evt_1"}';
  const sign = (payload: string, secret = WEBHOOK_SECRET, at = Math.floor(NOW.getTime() / 1000)) =>
    `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${payload}`).digest("hex")}`;

  it("accepts a good signature", () => {
    expect(verifyStripeSignature({ rawBody: body, header: sign(body), secret: WEBHOOK_SECRET, now: NOW })).toBe(true);
  });

  it("accepts it when Stripe sends more than one v1 signature and one is good", () => {
    const header = `${sign(body)},v1=${"0".repeat(64)}`;
    expect(verifyStripeSignature({ rawBody: body, header, secret: WEBHOOK_SECRET, now: NOW })).toBe(true);
  });

  it.each([
    ["a changed body", () => verifyStripeSignature({ rawBody: `${body} `, header: sign(body), secret: WEBHOOK_SECRET, now: NOW })],
    ["another secret", () => verifyStripeSignature({ rawBody: body, header: sign(body, "whsec_other"), secret: WEBHOOK_SECRET, now: NOW })],
    ["no header", () => verifyStripeSignature({ rawBody: body, header: "", secret: WEBHOOK_SECRET, now: NOW })],
    ["no secret", () => verifyStripeSignature({ rawBody: body, header: sign(body), secret: "", now: NOW })],
    ["a header with no signature", () => verifyStripeSignature({ rawBody: body, header: `t=${Math.floor(NOW.getTime() / 1000)}`, secret: WEBHOOK_SECRET, now: NOW })],
    ["a header with no time", () => verifyStripeSignature({ rawBody: body, header: `v1=${"a".repeat(64)}`, secret: WEBHOOK_SECRET, now: NOW })],
    ["a signature of the wrong length", () => verifyStripeSignature({ rawBody: body, header: `t=${Math.floor(NOW.getTime() / 1000)},v1=abcd`, secret: WEBHOOK_SECRET, now: NOW })],
    ["a signature made too long ago (replay)", () => verifyStripeSignature({ rawBody: body, header: sign(body, WEBHOOK_SECRET, Math.floor(NOW.getTime() / 1000) - 301), secret: WEBHOOK_SECRET, now: NOW })],
    ["a signature dated in the future", () => verifyStripeSignature({ rawBody: body, header: sign(body, WEBHOOK_SECRET, Math.floor(NOW.getTime() / 1000) + 301), secret: WEBHOOK_SECRET, now: NOW })],
  ])("refuses %s", (_name, run) => {
    expect(run()).toBe(false);
  });

  it("allows a signature inside the five minute window", () => {
    expect(verifyStripeSignature({ rawBody: body, header: sign(body, WEBHOOK_SECRET, Math.floor(NOW.getTime() / 1000) - 299), secret: WEBHOOK_SECRET, now: NOW })).toBe(true);
  });
});

describe("reading Stripe events", () => {
  const session = (extra: Record<string, unknown> = {}) => ({
    id: "cs_test_1", object: "checkout.session", mode: "payment", status: "complete", payment_status: "paid", amount_total: 2606, currency: "usd",
    client_reference_id: "attempt-1", payment_intent: "pi_test_1", ...extra,
  });
  const event = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: "evt_1", type, account: "acct_A", created: 1_796_914_800, livemode: false, data: { object }, ...extra });

  it("reads a paid checkout as a completed payment on the connected account, in capitals", () => {
    const { event: parsed, livemode } = parseStripeClubWebhook(event("checkout.session.completed", session()));
    expect(livemode).toBe(false);
    expect(parsed).toMatchObject({ eventId: "evt_1", merchantId: "acct_A", occurredAt: new Date(1_796_914_800_000) });
    expect(parsed.payment).toEqual({ id: "pi_test_1", status: "COMPLETED", amountCents: 2606, currency: "USD", locationId: "acct_A", referenceId: "attempt-1", alsoKnownAs: ["cs_test_1"] });
    expect(parsed.refund).toBeNull();
  });

  it("reads a checkout that is not paid yet as in progress, and the late outcomes as paid, failed or cancelled", () => {
    const status = (type: string, extra: Record<string, unknown> = {}) => parseStripeClubWebhook(event(type, session(extra))).event.payment?.status;
    expect(status("checkout.session.completed", { payment_status: "unpaid" })).toBe("PENDING");
    expect(status("checkout.session.async_payment_succeeded")).toBe("COMPLETED");
    expect(status("checkout.session.async_payment_failed", { payment_status: "unpaid" })).toBe("FAILED");
    expect(status("checkout.session.expired", { status: "expired", payment_status: "unpaid", payment_intent: null })).toBe("CANCELED");
  });

  it("uses the session id as the payment id until there is a payment intent, and accepts an expanded one", () => {
    expect(parseStripeClubWebhook(event("checkout.session.expired", session({ payment_intent: null }))).event.payment?.id).toBe("cs_test_1");
    expect(parseStripeClubWebhook(event("checkout.session.completed", session({ payment_intent: { id: "pi_test_9" } }))).event.payment?.id).toBe("pi_test_9");
  });

  it("ignores a subscription or setup checkout", () => {
    expect(parseStripeClubWebhook(event("checkout.session.completed", session({ mode: "subscription" }))).event.payment).toBeNull();
  });

  it("reads a refund by the payment intent it names, with only a succeeded one as completed", () => {
    const refund = (extra: Record<string, unknown> = {}, type = "refund.created") => parseStripeClubWebhook(event(type, { id: "re_1", object: "refund", amount: 1000, currency: "usd", status: "succeeded", payment_intent: "pi_test_1", created: 1_796_918_400, ...extra })).event;
    expect(refund().refund).toEqual({ id: "re_1", status: "COMPLETED", paymentId: "pi_test_1", amountCents: 1000, currency: "USD", locationId: "acct_A", updatedAt: new Date(1_796_918_400_000) });
    expect(refund({ status: "pending" }).refund?.status).toBe("PENDING");
    expect(refund({ status: "requires_action" }).refund?.status).toBe("PENDING");
    expect(refund({ status: "failed" }).refund?.status).toBe("FAILED");
    expect(refund({ status: "canceled" }).refund?.status).toBe("FAILED");
    expect(refund({}, "refund.updated").refund?.id).toBe("re_1");
    expect(refund({}, "charge.refund.updated").refund?.id).toBe("re_1");
    // A refund with no payment intent cannot be tied to a club payment.
    expect(refund({ payment_intent: null }).refund).toBeNull();
  });

  it("reads every other event as nothing to do, and a missing account as no account", () => {
    const other = parseStripeClubWebhook(event("charge.refunded", { id: "ch_1" })).event;
    expect(other.payment).toBeNull();
    expect(other.refund).toBeNull();
    expect(parseStripeClubWebhook(event("checkout.session.completed", session(), { account: undefined })).event.merchantId).toBeNull();
  });

  it("refuses a payment event whose shape is wrong", () => {
    expect(() => parseStripeClubWebhook(event("checkout.session.completed", { id: "cs_1" }))).toThrow();
    expect(() => parseStripeClubWebhook(event("refund.created", { id: "re_1" }))).toThrow();
    expect(() => parseStripeClubWebhook({ type: "x" })).toThrow();
  });
});

type Call = { url: string; method: string; headers: Record<string, string>; body: string | null };

function recorder(replies: Array<{ status?: number; body?: unknown } | "network-error">) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? init.body : null });
    const reply = replies.shift() ?? { status: 200, body: {} };
    if (reply === "network-error") throw new Error("socket closed");
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}
const form = (call: Call) => Object.fromEntries(new URLSearchParams(call.body ?? ""));

describe("the Stripe connection adapter", () => {
  const configuration = getStripeConnectConfiguration(ENV);

  it("sends the church to Stripe's own sign-in with the state, the client id and our redirect address", async () => {
    const adapter = createStripeOAuthAdapter({ configuration });
    const url = new URL(await adapter.authorizeUrl("state-123"));
    expect(url.origin + url.pathname).toBe("https://connect.stripe.com/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code", client_id: "ca_syntheticClientId123", scope: "read_write", state: "state-123", redirect_uri: "https://events.example.test/api/club-payments/stripe/callback",
    });
    expect(url.toString()).not.toContain(SECRET_KEY);
  });

  it("is not configured, and refuses to start, when the settings are empty", () => {
    const adapter = createStripeOAuthAdapter({ configuration: getStripeConnectConfiguration({}) });
    expect(adapter.isConfigured()).toBe(false);
    expect(() => adapter.authorizeUrl("s")).toThrow(expect.objectContaining({ code: "NOT_CONFIGURED" }));
  });

  it("exchanges the code with the platform key, and reads the account and business name", async () => {
    const { calls, fetcher } = recorder([
      { body: { access_token: "sk_test_church_access", refresh_token: "rt_church", stripe_user_id: "acct_church1", livemode: false } },
      { body: { id: "acct_church1", business_profile: { name: "  Test   Church\n" } } },
    ]);
    const connection = await createStripeOAuthAdapter({ configuration, fetcher }).completeConnection("ac_code");
    expect(connection).toEqual({ accessToken: "sk_test_church_access", refreshToken: "rt_church", expiresAt: null, accountId: "acct_church1", locationId: "acct_church1", businessName: "Test Church" });
    expect(calls[0]).toMatchObject({ url: "https://connect.stripe.com/oauth/token", method: "POST" });
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(form(calls[0]!)).toEqual({ grant_type: "authorization_code", code: "ac_code" });
    expect(calls[1]).toMatchObject({ url: "https://api.stripe.com/v1/accounts/acct_church1", method: "GET" });
  });

  it("still connects when the business name cannot be read", async () => {
    const { fetcher } = recorder([{ body: { access_token: "a", stripe_user_id: "acct_church1", livemode: false } }, "network-error"]);
    expect((await createStripeOAuthAdapter({ configuration, fetcher }).completeConnection("c")).businessName).toBeNull();
  });

  it("refuses an account from the other mode and lets go of it", async () => {
    const { calls, fetcher } = recorder([
      { body: { access_token: "a", stripe_user_id: "acct_church1", livemode: true } },
      { body: { id: "acct_church1" } },
      { body: {} },
    ]);
    await expect(createStripeOAuthAdapter({ configuration, fetcher }).completeConnection("c")).rejects.toMatchObject({ code: "REJECTED" });
    expect(calls.map((call) => call.url)).toContain("https://connect.stripe.com/oauth/deauthorize");
  });

  it("refuses a reply with no token or no real account, and never carries Stripe's text or the code in the error", async () => {
    for (const body of [{ stripe_user_id: "acct_church1", livemode: false }, { access_token: "a", livemode: false }, { access_token: "a", stripe_user_id: "not-an-account", livemode: false }]) {
      const { fetcher } = recorder([{ body }]);
      await expect(createStripeOAuthAdapter({ configuration, fetcher }).completeConnection("c")).rejects.toMatchObject({ code: "REJECTED" });
    }
    const { fetcher } = recorder([{ status: 400, body: { error: "invalid_grant", error_description: "Authorization code ac_secret_code is bad" } }]);
    const failure = await createStripeOAuthAdapter({ configuration, fetcher }).completeConnection("ac_secret_code").catch((error: Error) => error);
    expect(failure).toMatchObject({ code: "REJECTED" });
    expect((failure as Error).message).not.toMatch(/ac_secret_code|invalid_grant|bad/);
    const unavailable = recorder([{ status: 503 }]);
    await expect(createStripeOAuthAdapter({ configuration, fetcher: unavailable.fetcher }).completeConnection("c")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    const down = recorder(["network-error"]);
    await expect(createStripeOAuthAdapter({ configuration, fetcher: down.fetcher }).completeConnection("c")).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("renews with the refresh token and keeps it when Stripe sends none", async () => {
    const { calls, fetcher } = recorder([{ body: { access_token: "new-access" } }]);
    expect(await createStripeOAuthAdapter({ configuration, fetcher }).renew("rt_church")).toEqual({ accessToken: "new-access", refreshToken: "rt_church", expiresAt: null });
    expect(form(calls[0]!)).toEqual({ grant_type: "refresh_token", refresh_token: "rt_church" });
  });

  it("disconnects by asking Stripe to end the link for the stored account, without using the church's token", async () => {
    const { calls, fetcher } = recorder([{ body: { stripe_user_id: "acct_church1" } }]);
    expect(await createStripeOAuthAdapter({ configuration, fetcher }).revoke("church-access-token", { accountId: "acct_church1" })).toBe("REVOKED");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: "https://connect.stripe.com/oauth/deauthorize", method: "POST" });
    expect(form(calls[0]!)).toEqual({ client_id: "ca_syntheticClientId123", stripe_user_id: "acct_church1" });
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${SECRET_KEY}`);
    expect(JSON.stringify(calls[0])).not.toContain("church-access-token");
  });

  it("reports a failed disconnect instead of throwing, and leaves the account linked while another club uses it", async () => {
    expect(await createStripeOAuthAdapter({ configuration, fetcher: recorder([{ status: 401, body: {} }]).fetcher }).revoke("t", { accountId: "acct_church1" })).toBe("FAILED");
    expect(await createStripeOAuthAdapter({ configuration, fetcher: recorder(["network-error"]).fetcher }).revoke("t", { accountId: "acct_church1" })).toBe("FAILED");
    expect(await createStripeOAuthAdapter({ configuration, fetcher: recorder([{ status: 400, body: {} }]).fetcher }).revoke("t", { accountId: "acct_church1" })).toBe("FAILED");
    expect(await createStripeOAuthAdapter({ configuration: getStripeConnectConfiguration({}) }).revoke("t", { accountId: "acct_church1" })).toBe("FAILED");
    // No stored account: nothing is sent.
    const none = recorder([]);
    expect(await createStripeOAuthAdapter({ configuration, fetcher: none.fetcher }).revoke("t")).toBe("FAILED");
    expect(none.calls).toHaveLength(0);
    const shared = recorder([]);
    expect(await createStripeOAuthAdapter({ configuration, fetcher: shared.fetcher }).revoke("t", { onlyThisToken: true })).toBe("REVOKED");
    expect(shared.calls).toHaveLength(0);
  });
});

describe("the Stripe checkout adapter", () => {
  const configuration = getStripeConnectConfiguration(ENV);
  const NOW = new Date("2026-12-10T15:00:00Z");
  const request = {
    accessToken: "church-access-token",
    sourceId: "",
    idempotencyKey: "clubcharge_abc",
    amountCents: 2606,
    locationId: "acct_church1",
    accountId: "acct_church1",
    returnPath: "/pay/club/TOKEN",
    referenceId: "attempt-1",
    note: "Test Club: Camporee fee",
    buyerEmail: "payer@example.test",
  };
  const session = (extra: Record<string, unknown> = {}) => ({ id: "cs_test_1", status: "open", payment_status: "unpaid", amount_total: 2606, currency: "usd", client_reference_id: "attempt-1", payment_intent: null, url: "https://checkout.stripe.com/c/pay/cs_test_1", ...extra });

  it("makes a direct charge on the church's account with the platform key, and no platform fee", async () => {
    const { calls, fetcher } = recorder([{ body: session() }]);
    const result = await createStripeClubCardProcessor({ configuration, fetcher, now: () => NOW }).createPayment(request);
    expect(result).toEqual({ id: "cs_test_1", status: "OPEN", amountCents: 2606, currency: "USD", locationId: "acct_church1", referenceId: "attempt-1", paymentIntentId: null, checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const call = calls[0]!;
    expect(call).toMatchObject({ url: "https://api.stripe.com/v1/checkout/sessions", method: "POST" });
    expect(call.headers).toMatchObject({ Authorization: `Bearer ${SECRET_KEY}`, "Stripe-Account": "acct_church1", "Idempotency-Key": "clubcharge_abc" });
    // The church's own token is never what makes the call.
    expect(JSON.stringify(call)).not.toContain("church-access-token");
    const sent = form(call);
    expect(sent).toMatchObject({
      mode: "payment",
      "payment_method_types[0]": "card",
      client_reference_id: "attempt-1",
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][unit_amount]": "2606",
      "metadata[attempt_id]": "attempt-1",
      success_url: "https://events.example.test/pay/club/TOKEN?stripe=paid",
      cancel_url: "https://events.example.test/pay/club/TOKEN?stripe=canceled",
      expires_at: String(Math.floor(NOW.getTime() / 1000) + 31 * 60),
    });
    expect(Object.keys(sent).join(" ")).not.toMatch(/application_fee|transfer_data|on_behalf_of/);
    // The payer's address stays on our side: a reopened checkout is never pre-filled with it.
    expect(sent).not.toHaveProperty("customer_email");
    expect(call.body).not.toContain("payer%40example.test");
    // No card data is part of the request.
    expect(call.body).not.toMatch(/card\[|number|cvc/i);
  });

  it("refuses to send the payer anywhere but Stripe's hosted page", async () => {
    const { fetcher } = recorder([{ body: session({ url: "https://evil.example.test/pay" }) }]);
    await expect(createStripeClubCardProcessor({ configuration, fetcher }).createPayment(request)).rejects.toMatchObject({ code: "SQUARE_INVALID_RESPONSE" });
  });

  it("tells a definite refusal from an uncertain one, and keeps only Stripe's short code", async () => {
    const refused = await createStripeClubCardProcessor({ configuration, fetcher: recorder([{ status: 400, body: { error: { code: "parameter_invalid_integer", message: "amount payer@example.test" } } }]).fetcher }).createPayment(request).catch((error: SquareAdapterError) => error);
    expect(refused).toMatchObject({ retryable: false, code: "SQUARE_REQUEST_REJECTED", providerCode: "parameter_invalid_integer" });
    expect((refused as Error).message).not.toContain("payer@example.test");
    for (const status of [409, 429, 500, 503]) {
      const failure = await createStripeClubCardProcessor({ configuration, fetcher: recorder([{ status, body: {} }]).fetcher }).createPayment(request).catch((error: SquareAdapterError) => error);
      expect(failure).toMatchObject({ retryable: true });
    }
    const network = await createStripeClubCardProcessor({ configuration, fetcher: recorder(["network-error"]).fetcher }).createPayment(request).catch((error: SquareAdapterError) => error);
    expect(network).toMatchObject({ retryable: true });
  });

  it("will not run without the settings, the account or the return address", async () => {
    const off = createStripeClubCardProcessor({ configuration: getStripeConnectConfiguration({}), fetcher: recorder([]).fetcher });
    await expect(off.createPayment(request)).rejects.toMatchObject({ code: "SQUARE_NOT_CONFIGURED" });
    const on = createStripeClubCardProcessor({ configuration, fetcher: recorder([]).fetcher });
    await expect(on.createPayment({ ...request, accountId: undefined })).rejects.toMatchObject({ code: "SQUARE_NOT_CONFIGURED" });
    await expect(on.createPayment({ ...request, returnPath: undefined })).rejects.toMatchObject({ code: "SQUARE_NOT_CONFIGURED" });
  });

  it("looks a checkout up on the church's account and says whether it is open, paid or expired", async () => {
    const lookup = async (body: unknown) => {
      const { calls, fetcher } = recorder([{ body }]);
      const result = await createStripeClubCardProcessor({ configuration, fetcher }).getPayment({ accessToken: "", paymentId: "cs_test_1", accountId: "acct_church1" });
      return { result, call: calls[0]! };
    };
    const open = await lookup(session());
    expect(open.call).toMatchObject({ url: "https://api.stripe.com/v1/checkout/sessions/cs_test_1", method: "GET" });
    expect(open.call.headers["Stripe-Account"]).toBe("acct_church1");
    expect(open.result).toMatchObject({ status: "OPEN", checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const paid = await lookup(session({ status: "complete", payment_status: "paid", payment_intent: "pi_test_1", url: null }));
    expect(paid.result).toMatchObject({ id: "cs_test_1", status: "COMPLETED", paymentIntentId: "pi_test_1", checkoutUrl: null });
    expect((await lookup(session({ status: "expired", url: null }))).result).toMatchObject({ status: "CANCELED", checkoutUrl: null });
  });

  it("says a lookup that cannot be answered may be retried", async () => {
    const failure = await createStripeClubCardProcessor({ configuration, fetcher: recorder([{ status: 500, body: {} }]).fetcher }).getPayment({ accessToken: "", paymentId: "cs_1", accountId: "acct_church1" }).catch((error: SquareAdapterError) => error);
    expect(failure).toMatchObject({ retryable: true });
  });
});

describe("the Stripe webhook route", () => {
  const NOW = new Date("2026-12-10T15:00:00Z");
  const envelope = (extra: Record<string, unknown> = {}) => JSON.stringify({
    id: "evt_route_1", type: "checkout.session.completed", account: "acct_A", created: 1_796_914_800, livemode: false,
    data: { object: { id: "cs_test_1", mode: "payment", status: "complete", payment_status: "paid", amount_total: 2606, currency: "usd", client_reference_id: "attempt-1", payment_intent: "pi_1" } },
    ...extra,
  });
  const signed = (payload: string, secret = WEBHOOK_SECRET, at = Math.floor(Date.now() / 1000)) => `t=${at},v1=${createHmac("sha256", secret).update(`${at}.${payload}`).digest("hex")}`;
  const call = async (payload: string, header: string | null) => {
    const { POST } = await import("@/app/api/webhooks/stripe-club/route");
    return POST(new Request("https://events.example.test/api/webhooks/stripe-club", { method: "POST", body: payload, headers: header === null ? {} : { "stripe-signature": header } }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    handled.process.mockResolvedValue({ outcome: "APPLIED", receiptMessageId: null, review: null });
    handled.alert.mockResolvedValue(undefined);
  });

  it("applies an event with a good signature", async () => {
    const payload = envelope();
    const response = await call(payload, signed(payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, outcome: "APPLIED" });
    expect(handled.process).toHaveBeenCalledTimes(1);
    expect(handled.process.mock.calls[0]![0]).toMatchObject({ eventId: "evt_route_1", merchantId: "acct_A", payment: { id: "pi_1", status: "COMPLETED" } });
  });

  it.each([
    ["no signature", (): string | null => null],
    ["a wrong signature", (payload: string): string | null => signed(payload, "whsec_wrong")],
    ["a signature of another body", (): string | null => signed("{}")],
    ["an old signature", (payload: string): string | null => signed(payload, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600)],
  ])("refuses %s and changes nothing, and tells staff", async (_name, header) => {
    const payload = envelope();
    const response = await call(payload, header(payload));
    expect(response.status).toBe(403);
    expect(handled.process).not.toHaveBeenCalled();
    expect(handled.alert).toHaveBeenCalledTimes(1);
    expect(handled.alert.mock.calls[0]![0][0]).toMatchObject({ key: "system.club-payments.stripe-webhook-rejected", group: "site-health" });
    expect(JSON.stringify(await response.json())).not.toContain(WEBHOOK_SECRET);
  });

  it("answers 503 and does nothing when the signing secret is not set", async () => {
    vi.stubEnv("STRIPE_CONNECT_WEBHOOK_SECRET", "");
    const payload = envelope();
    expect((await call(payload, signed(payload))).status).toBe(503);
    expect(handled.process).not.toHaveBeenCalled();
  });

  it("ignores a live event while the site is in test mode, and the reverse", async () => {
    const live = envelope({ livemode: true });
    const response = await call(live, signed(live));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, outcome: "IGNORED" });
    expect(handled.process).not.toHaveBeenCalled();
  });

  it("treats an event that does not say its mode as a mismatch", async () => {
    const payload = JSON.stringify({ ...JSON.parse(envelope()), livemode: undefined });
    const response = await call(payload, signed(payload));
    expect(await response.json()).toEqual({ received: true, outcome: "IGNORED" });
    expect(handled.process).not.toHaveBeenCalled();
  });

  it("asks Stripe to retry a refund that arrived before its payment, and raises it once it is an hour old", async () => {
    const { ClubRefundAwaitingPaymentError } = await import("@/modules/club-payments/charge-webhook");
    const fresh = new Date(Date.now() - 60_000);
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("re_1", true, fresh));
    const payload = envelope();
    expect((await call(payload, signed(payload))).status).toBe(503);
    expect(handled.process.mock.calls[0]![3]).toEqual({ retryRefundBeforePayment: true });
    expect(handled.refundAlert).not.toHaveBeenCalled();
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("re_1", true, new Date(Date.now() - 2 * 3_600_000)));
    expect((await call(payload, signed(payload))).status).toBe(503);
    expect(handled.refundAlert).toHaveBeenCalledWith("re_1");
    handled.refundAlert.mockClear();
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("re_2", false, new Date(Date.now() - 2 * 3_600_000)));
    expect((await call(payload, signed(payload))).status).toBe(503);
    expect(handled.refundAlert).not.toHaveBeenCalled();
  });

  it("answers 503 without any alert for a hold-back under an hour old, and the unmatched record (200) once the hold-back is over", async () => {
    const { ClubRefundAwaitingPaymentError } = await import("@/modules/club-payments/charge-webhook");
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("re_9", true, new Date(Date.now() - 30 * 60_000)));
    const payload = envelope();
    expect((await call(payload, signed(payload))).status).toBe(503);
    expect(handled.refundAlert).not.toHaveBeenCalled();
    expect(handled.review).not.toHaveBeenCalled();
    // The hold-back ended (the waiting checkout expired or its connection was disconnected): the event is accepted.
    handled.process.mockResolvedValueOnce({ outcome: "UNMATCHED", receiptMessageId: null, review: null });
    const response = await call(payload, signed(payload));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, outcome: "UNMATCHED" });
    expect(handled.refundAlert).not.toHaveBeenCalled();
  });

  it("answers 400 for a signed body that is not a valid payment event, and 500 (so Stripe retries) when processing fails", async () => {
    const bad = envelope({ data: { object: { id: "cs_1" } } });
    expect((await call(bad, signed(bad))).status).toBe(400);
    const notJson = "not json";
    expect((await call(notJson, signed(notJson))).status).toBe(400);
    handled.process.mockRejectedValueOnce(new Error("database down"));
    const payload = envelope();
    expect((await call(payload, signed(payload))).status).toBe(500);
  });

  it("raises the staff alert when an event needs a human look", async () => {
    handled.process.mockResolvedValueOnce({ outcome: "AMOUNT_MISMATCH", receiptMessageId: null, review: { attemptId: "attempt-1", reason: "AMOUNT_MISMATCH" } });
    const payload = envelope();
    await call(payload, signed(payload));
    expect(handled.review).toHaveBeenCalledWith({ attemptId: "attempt-1", reason: "AMOUNT_MISMATCH" });
  });
});
