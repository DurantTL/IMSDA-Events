import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club card payments, part 5 (#2102): PayPal for a club's church account. The settings, how PayPal's events are verified and
 * read, the two adapters (partner sign-up and order) and the three routes (webhook, return, sign-up callback). Nothing reaches
 * PayPal: every call goes through a recording `fetch`. Synthetic values only.
 */
const handled = vi.hoisted(() => ({ process: vi.fn(), alert: vi.fn(), review: vi.fn(), refundAlert: vi.fn(), capture: vi.fn(), resolve: vi.fn() }));
const callback = vi.hoisted(() => ({ find: vi.fn(), spend: vi.fn(), complete: vi.fn(), access: vi.fn() }));
const limited = vi.hoisted(() => ({ check: vi.fn() }));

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
vi.mock("@/modules/club-payments/paypal-capture", () => ({ capturePayPalOrder: (...args: unknown[]) => handled.capture(...args) }));
vi.mock("@/modules/club-payments/paypal-merchant", () => ({ resolveMissingMerchant: (...args: unknown[]) => handled.resolve(...args) }));
vi.mock("@/modules/operations/alerting", () => ({ dispatchAlerts: (...args: unknown[]) => handled.alert(...args) }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: async () => undefined }));
vi.mock("@/modules/club-payments/repository", () => ({
  findOAuthStateClub: (...args: unknown[]) => callback.find(...args),
  spendOAuthState: (...args: unknown[]) => callback.spend(...args),
  completeClubPaymentConnection: (...args: unknown[]) => callback.complete(...args),
}));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChargePayRateLimit: (...args: unknown[]) => limited.check(...args) }));
vi.mock("@/modules/club-payments/access", () => ({ requireClubPaymentsAccess: (...args: unknown[]) => callback.access(...args) }));

import { connectResultCopy, isConnectResult } from "@/modules/club-payments/domain";
import { centsToPayPalValue, createPayPalClient, payPalAuthAssertion, payPalValueToCents } from "@/modules/club-payments/paypal-api";
import { createPayPalClubCardProcessor, payPalOrderResult } from "@/modules/club-payments/paypal-card-adapter";
import { parsePayPalClubWebhook, payPalEventEnvironment, verifyPayPalWebhook } from "@/modules/club-payments/paypal-club-webhook";
import { createPayPalOnboardingAdapter } from "@/modules/club-payments/paypal-onboarding-adapter";
import { getPayPalPartnerConfiguration, payPalReturnUrl } from "@/modules/club-payments/paypal-partner-config";
import { clubProviderPayReady } from "@/modules/club-payments/provider-readiness";
import { SquareAdapterError } from "@/modules/payments/square-http";

const ENV = {
  PAYPAL_PARTNER_CLIENT_ID: "AYnSyntheticClientId123",
  PAYPAL_PARTNER_CLIENT_SECRET: "syntheticClientSecret123",
  PAYPAL_PARTNER_MERCHANT_ID: "PARTNERSYNTH1",
  PAYPAL_PARTNER_WEBHOOK_ID: "WEBHOOKSYNTH1",
  PAYPAL_PARTNER_ENVIRONMENT: "sandbox",
  APP_BASE_URL: "https://events.example.test",
};
const configuration = getPayPalPartnerConfiguration(ENV);

type Call = { url: string; method: string; headers: Record<string, string>; body: string | null };
type Reply = { status?: number; body?: unknown } | "network-error";

/** A recording `fetch`. The first call of every client is the platform sign-in, so it gets a token unless a test says otherwise. */
function recorder(replies: Reply[], options: { token?: boolean } = {}) {
  const calls: Call[] = [];
  const queue = [...replies];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? init.body : null });
    if (options.token !== false && url.endsWith("/v1/oauth2/token")) return new Response(JSON.stringify({ access_token: "platform-token-synthetic", expires_in: 3600 }), { status: 200 });
    const reply = queue.shift() ?? { status: 200, body: {} };
    if (reply === "network-error") throw new Error("socket closed");
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status ?? 200 });
  }) as unknown as typeof fetch;
  return { calls, fetcher, apiCalls: () => calls.filter((call) => !call.url.endsWith("/v1/oauth2/token")) };
}

describe("the PayPal partner settings", () => {
  it("is off while any setting is empty, so PayPal stays hidden", () => {
    expect(getPayPalPartnerConfiguration({}).configured).toBe(false);
    for (const key of ["PAYPAL_PARTNER_CLIENT_ID", "PAYPAL_PARTNER_CLIENT_SECRET", "PAYPAL_PARTNER_MERCHANT_ID"] as const) {
      expect(getPayPalPartnerConfiguration({ ...ENV, [key]: "" }).configured).toBe(false);
    }
  });

  it("is configured in the sandbox, and takes payments only with the webhook id too", () => {
    expect(configuration).toMatchObject({ configured: true, webhookConfigured: true, mode: "sandbox", apiUrl: "https://api-m.sandbox.paypal.com", webUrl: "https://www.sandbox.paypal.com", redirectUri: "https://events.example.test/api/club-payments/paypal/callback" });
    expect(getPayPalPartnerConfiguration({ ...ENV, PAYPAL_PARTNER_WEBHOOK_ID: "" })).toMatchObject({ configured: true, webhookConfigured: false });
    expect(clubProviderPayReady("PAYPAL")).toBe(false);
  });

  it("is the sandbox unless the live environment is chosen, and refuses live unless production is switched on", () => {
    expect(getPayPalPartnerConfiguration({ ...ENV, PAYPAL_PARTNER_ENVIRONMENT: "" }).mode).toBe("sandbox");
    expect(getPayPalPartnerConfiguration({ ...ENV, PAYPAL_PARTNER_ENVIRONMENT: "production" }).mode).toBe("sandbox");
    const live = { ...ENV, PAYPAL_PARTNER_ENVIRONMENT: "live" };
    expect(getPayPalPartnerConfiguration(live)).toMatchObject({ configured: false, webhookConfigured: false, mode: "live" });
    expect(getPayPalPartnerConfiguration({ ...live, PAYPAL_PARTNER_ENABLE_PRODUCTION: "false" }).configured).toBe(false);
    expect(getPayPalPartnerConfiguration({ ...live, PAYPAL_PARTNER_ENABLE_PRODUCTION: "true" })).toMatchObject({ configured: true, mode: "live", apiUrl: "https://api-m.paypal.com" });
  });

  it("builds the payer's return address from the attempt, never from the pay link", () => {
    expect(payPalReturnUrl(configuration, "attempt-1")).toBe("https://events.example.test/api/club-payments/paypal/return/attempt-1");
    expect(payPalReturnUrl(configuration, "attempt-1", true)).toBe("https://events.example.test/api/club-payments/paypal/return/attempt-1?canceled=1");
  });
});

describe("the small helpers", () => {
  it("reads money exactly, without floating point, and refuses what is not money", () => {
    expect(payPalValueToCents("26.06")).toBe(2606);
    expect(payPalValueToCents("26.6")).toBe(2660);
    expect(payPalValueToCents("26")).toBe(2600);
    expect(payPalValueToCents("0.07")).toBe(7);
    for (const bad of ["", "-1.00", "1.234", "abc", "1,000.00", "1e3", null, undefined]) expect(payPalValueToCents(bad)).toBeNull();
    expect(centsToPayPalValue(2606)).toBe("26.06");
    expect(centsToPayPalValue(7)).toBe("0.07");
    expect(centsToPayPalValue(2600)).toBe("26.00");
  });

  it("makes the unsigned auth assertion that names the platform and the church's merchant", () => {
    const [header, payload, signature] = payPalAuthAssertion("client-1", "MERCH1").split(".");
    expect(JSON.parse(Buffer.from(header!, "base64").toString())).toEqual({ alg: "none" });
    expect(JSON.parse(Buffer.from(payload!, "base64").toString())).toEqual({ iss: "client-1", payer_id: "MERCH1" });
    expect(signature).toBe("");
  });

  it("signs in as the platform once and reuses the token, and says PayPal cannot be reached", async () => {
    const { calls, fetcher } = recorder([{ body: {} }, { body: {} }]);
    const client = createPayPalClient(fetcher, () => configuration);
    await client.request({ path: "/v2/x", method: "GET" });
    await client.request({ path: "/v2/y", method: "GET", asMerchant: "MERCH1", requestId: "req-1" });
    expect(calls.filter((call) => call.url.endsWith("/v1/oauth2/token"))).toHaveLength(1);
    const token = calls[0]!;
    expect(token.headers.Authorization).toBe(`Basic ${Buffer.from("AYnSyntheticClientId123:syntheticClientSecret123").toString("base64")}`);
    expect(token.body).toBe("grant_type=client_credentials");
    expect(calls[2]!.headers).toMatchObject({ Authorization: "Bearer platform-token-synthetic", "PayPal-Request-Id": "req-1" });
    expect(calls[2]!.headers["PayPal-Auth-Assertion"]).toBeTruthy();
    expect(calls[1]!.headers).not.toHaveProperty("PayPal-Auth-Assertion");
    const down = (async () => { throw new Error("socket closed"); }) as unknown as typeof fetch;
    await expect(createPayPalClient(down, () => configuration).request({ path: "/v2/x", method: "GET" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    // A sign-in PayPal refuses is a rejection, not an outage.
    await expect(createPayPalClient(recorder([], { token: false }).fetcher, () => configuration).request({ path: "/v2/x", method: "GET" })).rejects.toMatchObject({ code: "REJECTED" });
  });

  it("sends the partner attribution code when there is one, and keeps only PayPal's short issue name from an error", async () => {
    const attributed = getPayPalPartnerConfiguration({ ...ENV, PAYPAL_PARTNER_ATTRIBUTION_ID: "SYNTHETIC_BN_CODE" });
    const { calls, fetcher } = recorder([{ status: 422, body: { name: "UNPROCESSABLE_ENTITY", message: "payer@example.test", details: [{ issue: "ORDER_NOT_APPROVED" }] } }]);
    const response = await createPayPalClient(fetcher, () => attributed).request({ path: "/v2/x", method: "POST", json: {} });
    expect(calls[1]!.headers["PayPal-Partner-Attribution-Id"]).toBe("SYNTHETIC_BN_CODE");
    expect(response).toMatchObject({ ok: false, status: 422, errorCode: "ORDER_NOT_APPROVED" });
    expect(JSON.stringify(response.errorCode)).not.toContain("payer@example.test");
  });
});

const sandboxLinks = [{ rel: "up", href: "https://api.sandbox.paypal.com/v2/payments/captures/CAP1SYNTH0001" }];
const envelope = (type: string, resource: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: "WH-1", event_type: type, create_time: "2026-12-10T15:00:00Z", resource, ...extra });
const capture = (extra: Record<string, unknown> = {}) => ({
  id: "CAP1SYNTH0001", status: "COMPLETED", amount: { currency_code: "USD", value: "26.06" }, custom_id: "attempt-1",
  payee: { merchant_id: "MERCHSYNTHA01" }, supplementary_data: { related_ids: { order_id: "ORDER1SYNTH01" } }, links: sandboxLinks, ...extra,
});

describe("checking a PayPal webhook", () => {
  const rawBody = JSON.stringify(envelope("PAYMENT.CAPTURE.COMPLETED", capture()));
  const headers = (extra: Record<string, string | null> = {}) => {
    const values: Record<string, string | null> = {
      "paypal-auth-algo": "SHA256withRSA",
      "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-SYNTH",
      "paypal-transmission-id": "tx-1",
      "paypal-transmission-sig": "c2lnbmF0dXJl",
      "paypal-transmission-time": "2026-12-10T15:00:01Z",
      ...extra,
    };
    return { get: (name: string) => values[name] ?? null };
  };
  const verify = (replies: Reply[], head = headers(), config = configuration) => {
    const rec = recorder(replies);
    return { rec, result: verifyPayPalWebhook({ rawBody, headers: head, client: createPayPalClient(rec.fetcher, () => config), configuration: config }) };
  };

  it("asks PayPal to verify the event with the webhook id, passing the body along byte for byte", async () => {
    const { rec, result } = verify([{ body: { verification_status: "SUCCESS" } }]);
    expect(await result).toBe(true);
    const call = rec.apiCalls()[0]!;
    expect(call).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v1/notifications/verify-webhook-signature", method: "POST" });
    expect(call.body).toContain('"webhook_id":"WEBHOOKSYNTH1"');
    expect(call.body!.endsWith(`"webhook_event":${rawBody}}`)).toBe(true);
    expect(JSON.parse(call.body!)).toMatchObject({ auth_algo: "SHA256withRSA", transmission_id: "tx-1", transmission_sig: "c2lnbmF0dXJl" });
  });

  it("refuses an event PayPal does not vouch for (a bad signature, or another environment's webhook)", async () => {
    expect(await verify([{ body: { verification_status: "FAILURE" } }]).result).toBe(false);
    expect(await verify([{ status: 400, body: { name: "VALIDATION_ERROR" } }]).result).toBe(false);
  });

  it("refuses an event with a missing transmission header, or a certificate that is not PayPal's, without asking PayPal", async () => {
    for (const bad of [{ "paypal-transmission-sig": null }, { "paypal-auth-algo": "" }, { "paypal-cert-url": "https://evil.example.test/cert" }, { "paypal-cert-url": "http://api.paypal.com/cert" }, { "paypal-cert-url": "https://paypal.com.evil.test/cert" }, { "paypal-cert-url": "not a url" }] as Array<Record<string, string | null>>) {
      const { rec, result } = verify([], headers(bad));
      expect(await result).toBe(false);
      expect(rec.apiCalls()).toHaveLength(0);
    }
  });

  it("refuses a body that is not JSON, and does nothing without the webhook id", async () => {
    const rec = recorder([]);
    expect(await verifyPayPalWebhook({ rawBody: "not json", headers: headers(), client: createPayPalClient(rec.fetcher, () => configuration), configuration })).toBe(false);
    expect(await verify([], headers(), getPayPalPartnerConfiguration({ ...ENV, PAYPAL_PARTNER_WEBHOOK_ID: "" })).result).toBe(false);
  });

  it("says so when PayPal cannot be asked, so the route can ask PayPal to resend rather than reject", async () => {
    await expect(verify([{ status: 503 }]).result).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(verify(["network-error"]).result).rejects.toMatchObject({ code: "UNAVAILABLE" });
    // A platform sign-in refused on both tries says nothing about the event, so it is uncertain, not a failed signature.
    await expect(verify([{ status: 401 }, { status: 401 }]).result).rejects.toMatchObject({ code: "UNAVAILABLE" });
    expect(await verify([{ status: 401 }, { body: { verification_status: "SUCCESS" } }]).result).toBe(true);
  });
});

describe("reading PayPal events", () => {
  it("reads a completed capture as a payment by the merchant it was paid to, with the order as an alias", () => {
    const { event, environment, captureId } = parsePayPalClubWebhook(envelope("PAYMENT.CAPTURE.COMPLETED", capture()));
    expect(environment).toBe("sandbox");
    expect(captureId).toBe("CAP1SYNTH0001");
    expect(event).toMatchObject({ eventId: "WH-1", eventType: "PAYMENT.CAPTURE.COMPLETED", merchantId: "MERCHSYNTHA01", occurredAt: new Date("2026-12-10T15:00:00Z") });
    expect(event.payment).toEqual({ id: "CAP1SYNTH0001", status: "COMPLETED", amountCents: 2606, currency: "USD", locationId: "MERCHSYNTHA01", referenceId: "attempt-1", alsoKnownAs: ["ORDER1SYNTH01"] });
    expect(event.refund).toBeNull();
  });

  it("reads the other capture outcomes: pending, denied and declined", () => {
    const status = (type: string, extra: Record<string, unknown> = {}) => parsePayPalClubWebhook(envelope(type, capture(extra))).event.payment?.status;
    expect(status("PAYMENT.CAPTURE.PENDING", { status: "PENDING" })).toBe("PENDING");
    expect(status("PAYMENT.CAPTURE.DENIED", { status: "DECLINED" })).toBe("FAILED");
    expect(status("PAYMENT.CAPTURE.DENIED", { status: "COMPLETED" })).toBe("FAILED");
    expect(status("PAYMENT.CAPTURE.COMPLETED", { status: "PENDING" })).toBe("PENDING");
  });

  it("reads an approved order as in progress and says which order is ready to be captured", () => {
    const parsed = parsePayPalClubWebhook(envelope("CHECKOUT.ORDER.APPROVED", {
      id: "ORDER1SYNTH01", status: "APPROVED", purchase_units: [{ custom_id: "attempt-1", amount: { currency_code: "USD", value: "26.06" }, payee: { merchant_id: "MERCHSYNTHA01" } }],
    }));
    expect(parsed.approvedOrderId).toBe("ORDER1SYNTH01");
    expect(parsed.event).toMatchObject({ merchantId: "MERCHSYNTHA01", payment: { id: "ORDER1SYNTH01", status: "APPROVED", amountCents: 2606, referenceId: "attempt-1" } });
  });

  it("reads a refund by the capture its `up` link names, with only a completed one as completed", () => {
    const refund = (extra: Record<string, unknown> = {}, type = "PAYMENT.CAPTURE.REFUNDED") => parsePayPalClubWebhook(envelope(type, {
      id: "RF1", status: "COMPLETED", amount: { currency_code: "USD", value: "10.00" }, payee: { merchant_id: "MERCHSYNTHA01" }, update_time: "2026-12-10T16:00:00Z",
      links: [{ rel: "self", href: "https://api.sandbox.paypal.com/v2/payments/refunds/RF1" }, ...sandboxLinks], ...extra,
    })).event;
    expect(refund().refund).toEqual({ id: "RF1", status: "COMPLETED", paymentId: "CAP1SYNTH0001", amountCents: 1000, currency: "USD", locationId: "MERCHSYNTHA01", updatedAt: new Date("2026-12-10T16:00:00Z") });
    expect(refund({ status: "PENDING" }).refund?.status).toBe("PENDING");
    expect(refund({ status: "FAILED" }).refund?.status).toBe("FAILED");
    expect(refund({ status: "CANCELLED" }).refund?.status).toBe("FAILED");
    expect(refund({}, "PAYMENT.CAPTURE.REVERSED").refund).toMatchObject({ id: "RF1", paymentId: "CAP1SYNTH0001", status: "COMPLETED" });
    // No status is not "done", a reversal's minus sign is only a direction, and the merchant may be named on the payer.
    expect(refund({ status: undefined }).refund?.status).toBe("PENDING");
    expect(refund({ amount: { currency_code: "USD", value: "-10.00" } }, "PAYMENT.CAPTURE.REVERSED").refund).toMatchObject({ amountCents: 1000 });
    expect(refund({ payee: undefined, payer: { merchant_id: "MERCHSYNTHA01" } }).refund?.locationId).toBe("MERCHSYNTHA01");
    // A refund that names no capture cannot be tied to a club payment; a reversal that names none is read as the capture itself.
    expect(refund({ links: [] }).refund).toBeNull();
    expect(refund({ links: [] }, "PAYMENT.CAPTURE.REVERSED").refund).toMatchObject({ paymentId: "RF1" });
  });

  it("reads every other event as nothing to do, and a missing merchant as no merchant", () => {
    const other = parsePayPalClubWebhook(envelope("BILLING.SUBSCRIPTION.CREATED", { id: "SUB1" })).event;
    expect(other.payment).toBeNull();
    expect(other.refund).toBeNull();
    expect(parsePayPalClubWebhook(envelope("PAYMENT.CAPTURE.COMPLETED", capture({ payee: undefined }))).event.merchantId).toBeNull();
  });

  it("refuses a payment event whose shape or amount is wrong", () => {
    expect(() => parsePayPalClubWebhook(envelope("PAYMENT.CAPTURE.COMPLETED", { id: "CAP1" }))).toThrow();
    expect(() => parsePayPalClubWebhook(envelope("PAYMENT.CAPTURE.COMPLETED", capture({ amount: { currency_code: "USD", value: "twenty" } })))).toThrow();
    expect(() => parsePayPalClubWebhook(envelope("PAYMENT.CAPTURE.REFUNDED", { id: "RF1" }))).toThrow();
    expect(() => parsePayPalClubWebhook({ event_type: "x" })).toThrow();
  });

  it("tells the sandbox from the live PayPal by the addresses in the event", () => {
    const env = (href: string[]) => payPalEventEnvironment({ resource: { links: href.map((value) => ({ href: value })) } });
    expect(env(["https://api.sandbox.paypal.com/v2/payments/captures/X"])).toBe("sandbox");
    expect(env(["https://api.paypal.com/v2/payments/captures/X"])).toBe("live");
    expect(env([])).toBeNull();
    expect(env(["https://api.sandbox.paypal.com/a", "https://api.paypal.com/b"])).toBeNull();
    expect(env(["https://evil.example.test/sandbox"])).toBeNull();
  });
});

describe("the PayPal partner sign-up adapter", () => {
  const referral = { links: [{ rel: "self", href: "https://api-m.sandbox.paypal.com/v2/customer/partner-referrals/R1" }, { rel: "action_url", href: "https://www.sandbox.paypal.com/bizsignup/partner/entry?referralToken=synthetic" }] };
  const granted = [{ oauth_third_party: [{ partner_client_id: "AYnSyntheticClientId123", scopes: ["https://uri.paypal.com/services/payments/realtimepayment", "https://uri.paypal.com/services/payments/payment/authcapture", "https://uri.paypal.com/services/payments/refund"] }] }];
  /** PayPal's tracking-id lookup answers with the merchant and tracking id only. */
  const lookup = (extra: Record<string, unknown> = {}) => ({ merchant_id: "MERCHSYNTHA01", tracking_id: "state-123", ...extra });
  /** The seller status for that merchant carries the account's abilities and what it granted the platform. */
  const status = (extra: Record<string, unknown> = {}) => ({ merchant_id: "MERCHSYNTHA01", legal_name: "  Test   Church\n", payments_receivable: true, primary_email_confirmed: true, oauth_integrations: granted, ...extra });
  const complete = (replies: Reply[], code = "MERCHSYNTHA01", state = "state-123") => createPayPalOnboardingAdapter({ configuration, fetcher: recorder(replies).fetcher }).completeConnection(code, { state });

  it("makes a partner referral with our state as its tracking id and sends the church to PayPal's own sign-up", async () => {
    const { apiCalls, fetcher } = recorder([{ body: referral }]);
    const url = await createPayPalOnboardingAdapter({ configuration, fetcher }).authorizeUrl("state-123");
    expect(url).toBe("https://www.sandbox.paypal.com/bizsignup/partner/entry?referralToken=synthetic");
    const call = apiCalls()[0]!;
    expect(call).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v2/customer/partner-referrals", method: "POST" });
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({
      tracking_id: "state-123",
      partner_config_override: { return_url: "https://events.example.test/api/club-payments/paypal/callback" },
      legal_consents: [{ type: "SHARE_DATA_CONSENT", granted: true }],
    });
    expect(body.operations[0].api_integration_preference.rest_api_integration).toMatchObject({ integration_type: "THIRD_PARTY", third_party_details: { features: ["PAYMENT", "REFUND"] } });
    expect(JSON.stringify(body)).not.toMatch(/PARTNER_FEE|partner_fee/i);
    expect(call.headers.Authorization).toBe("Bearer platform-token-synthetic");
    expect(url).not.toContain("syntheticClientSecret");
  });

  it("is not configured, and refuses to start, when the settings are empty", async () => {
    const adapter = createPayPalOnboardingAdapter({ configuration: getPayPalPartnerConfiguration({}), fetcher: recorder([]).fetcher });
    expect(adapter.isConfigured()).toBe(false);
    await expect(adapter.authorizeUrl("s")).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  });

  it("will not send the church anywhere but PayPal's own website, or without an address", async () => {
    for (const links of [[{ rel: "action_url", href: "https://evil.example.test/signup" }], [{ rel: "self", href: "https://www.sandbox.paypal.com/x" }], [{ rel: "action_url", href: "https://www.paypal.com/live-signup" }], []]) {
      await expect(createPayPalOnboardingAdapter({ configuration, fetcher: recorder([{ body: { links } }]).fetcher }).authorizeUrl("s")).rejects.toMatchObject({ code: "REJECTED" });
    }
  });

  it("looks the church up by the tracking id, then reads its seller status for the business name and that it can take payments", async () => {
    const { apiCalls, fetcher } = recorder([{ body: lookup() }, { body: status() }]);
    const connection = await createPayPalOnboardingAdapter({ configuration, fetcher }).completeConnection("MERCHSYNTHA01", { state: "state-123" });
    expect(connection).toEqual({ accessToken: "paypal-merchant:MERCHSYNTHA01", refreshToken: null, expiresAt: null, accountId: "MERCHSYNTHA01", locationId: "MERCHSYNTHA01", businessName: "Test Church" });
    expect(apiCalls()).toHaveLength(2);
    expect(apiCalls()[0]).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v1/customer/partners/PARTNERSYNTH1/merchant-integrations?tracking_id=state-123", method: "GET" });
    expect(apiCalls()[1]).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v1/customer/partners/PARTNERSYNTH1/merchant-integrations/MERCHSYNTHA01", method: "GET" });
  });

  it("takes the account from PayPal's answer, so an address that names another merchant, or another tracking id, is refused", async () => {
    await expect(complete([{ body: lookup() }, { body: status() }], "SOMEONEELSE01")).rejects.toMatchObject({ code: "REJECTED" });
    await expect(complete([{ body: lookup({ tracking_id: "another-state" }) }, { body: status() }])).rejects.toMatchObject({ code: "REJECTED" });
    await expect(complete([{ body: lookup() }, { body: status({ merchant_id: "SOMEONEELSE01" }) }])).rejects.toMatchObject({ code: "REJECTED" });
    // The address may carry no merchant id at all: PayPal's own answer still decides.
    await expect(complete([{ body: lookup() }, { body: status() }], "")).resolves.toMatchObject({ accountId: "MERCHSYNTHA01" });
    await expect(createPayPalOnboardingAdapter({ configuration, fetcher: recorder([]).fetcher }).completeConnection("MERCHSYNTHA01")).rejects.toMatchObject({ code: "REJECTED" });
  });

  it("refuses an account that cannot take payments yet, or a reply with no real merchant", async () => {
    for (const replies of [
      [{ body: lookup() }, { body: status({ payments_receivable: false }) }],
      [{ body: lookup() }, { body: status({ payments_receivable: undefined }) }],
      [{ body: lookup({ merchant_id: "x" }) }],
      [{ body: lookup({ merchant_id: undefined }) }],
    ] as Reply[][]) {
      await expect(complete(replies, "")).rejects.toMatchObject({ code: "REJECTED" });
    }
  });

  it("names an unconfirmed email so the church can fix it", async () => {
    await expect(complete([{ body: lookup() }, { body: status({ primary_email_confirmed: false }) }], "")).rejects.toMatchObject({ code: "REJECTED", reason: "EMAIL_UNCONFIRMED" });
  });

  it("does not trust the browser's word that permission was given: PayPal's seller status must list this app with payment and refund scopes", async () => {
    const other = [{ oauth_third_party: [{ partner_client_id: "SomeOtherApp", scopes: ["https://uri.paypal.com/services/payments/payment/authcapture", "https://uri.paypal.com/services/payments/refund"] }] }];
    const partial = [{ oauth_third_party: [{ partner_client_id: "AYnSyntheticClientId123", scopes: ["https://uri.paypal.com/services/payments/payment/authcapture"] }] }];
    for (const oauth_integrations of [undefined, [], other, partial]) {
      await expect(complete([{ body: lookup() }, { body: status({ oauth_integrations }) }], "")).rejects.toMatchObject({ code: "REJECTED", reason: "PERMISSION_MISSING" });
    }
  });

  it("is uncertain, not a refusal, when the seller status cannot be read", async () => {
    await expect(complete([{ body: lookup() }, { status: 503 }], "")).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(complete([{ body: lookup() }, { status: 404 }], "")).rejects.toMatchObject({ code: "REJECTED" });
  });

  it("never carries PayPal's text or the church's details in an error, and says when PayPal cannot be reached", async () => {
    const failure = await createPayPalOnboardingAdapter({ configuration, fetcher: recorder([{ status: 400, body: { name: "INVALID_REQUEST", message: "church@example.test is bad" } }]).fetcher }).completeConnection("MERCHSYNTHA01", { state: "state-123" }).catch((error: Error) => error);
    expect(failure).toMatchObject({ code: "REJECTED" });
    expect((failure as Error).message).not.toMatch(/church@example|INVALID_REQUEST|bad/);
    await expect(createPayPalOnboardingAdapter({ configuration, fetcher: recorder([{ status: 503 }]).fetcher }).completeConnection("", { state: "state-123" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
    await expect(createPayPalOnboardingAdapter({ configuration, fetcher: recorder(["network-error"]).fetcher }).completeConnection("", { state: "state-123" })).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("has no token to renew, and reports that PayPal cannot revoke the church's permission instead of throwing", async () => {
    const adapter = createPayPalOnboardingAdapter({ configuration, fetcher: recorder([]).fetcher });
    await expect(adapter.renew("x")).rejects.toMatchObject({ code: "REJECTED" });
    expect(await adapter.revoke("paypal-merchant:MERCHSYNTHA01", { accountId: "MERCHSYNTHA01" })).toBe("FAILED");
    expect(await adapter.revoke("paypal-merchant:MERCHSYNTHA01", { onlyThisToken: true })).toBe("FAILED");
  });
});

describe("the PayPal order adapter", () => {
  const request = {
    accessToken: "paypal-merchant:MERCHSYNTHA01",
    sourceId: "",
    idempotencyKey: "clubcharge_abc",
    amountCents: 2606,
    locationId: "MERCHSYNTHA01",
    accountId: "MERCHSYNTHA01",
    returnPath: "/pay/club/PAYTOKEN",
    referenceId: "attempt-1",
    note: "Test Club: Camporee fee",
    buyerEmail: "payer@example.test",
  };
  const order = (extra: Record<string, unknown> = {}) => ({
    id: "ORDER1SYNTH01", status: "PAYER_ACTION_REQUIRED",
    purchase_units: [{ custom_id: "attempt-1", amount: { currency_code: "USD", value: "26.06" }, payee: { merchant_id: "MERCHSYNTHA01" } }],
    links: [{ rel: "self", href: "https://api.sandbox.paypal.com/v2/checkout/orders/ORDER1SYNTH01" }, { rel: "payer-action", href: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1SYNTH01" }],
    ...extra,
  });
  const captured = (extra: Record<string, unknown> = {}) => order({
    status: "COMPLETED",
    links: [],
    purchase_units: [{ custom_id: "attempt-1", amount: { currency_code: "USD", value: "26.06" }, payee: { merchant_id: "MERCHSYNTHA01" }, payments: { captures: [{ id: "CAP1SYNTH0001", status: "COMPLETED", amount: { currency_code: "USD", value: "26.06" }, custom_id: "attempt-1", payee: { merchant_id: "MERCHSYNTHA01" } }] } }],
    ...extra,
  });

  it("makes an order with the church as the seller, no platform fee, and the return addresses on this site", async () => {
    const { apiCalls, fetcher } = recorder([{ status: 201, body: order() }]);
    const result = await createPayPalClubCardProcessor({ configuration, fetcher }).createPayment(request);
    expect(result).toEqual({ id: "ORDER1SYNTH01", status: "OPEN", amountCents: 2606, currency: "USD", locationId: "MERCHSYNTHA01", referenceId: "attempt-1", paymentIntentId: null, checkoutUrl: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1SYNTH01" });
    const call = apiCalls()[0]!;
    expect(call).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v2/checkout/orders", method: "POST" });
    expect(call.headers).toMatchObject({ Authorization: "Bearer platform-token-synthetic", "PayPal-Request-Id": "clubcharge_abc" });
    expect(JSON.parse(Buffer.from(call.headers["PayPal-Auth-Assertion"]!.split(".")[1]!, "base64").toString())).toEqual({ iss: "AYnSyntheticClientId123", payer_id: "MERCHSYNTHA01" });
    const body = JSON.parse(call.body!);
    expect(body).toMatchObject({
      intent: "CAPTURE",
      purchase_units: [{ custom_id: "attempt-1", amount: { currency_code: "USD", value: "26.06" }, payee: { merchant_id: "MERCHSYNTHA01" } }],
    });
    const experience = body.payment_source.paypal.experience_context;
    expect(experience).toMatchObject({
      user_action: "PAY_NOW",
      return_url: "https://events.example.test/api/club-payments/paypal/return/attempt-1",
      cancel_url: "https://events.example.test/api/club-payments/paypal/return/attempt-1?canceled=1",
    });
    // The pay link never travels through PayPal, and no platform fee is part of the order.
    expect(call.body).not.toContain("PAYTOKEN");
    expect(call.body).not.toMatch(/platform_fees|payment_instruction|application_fee/);
    // The payer's address stays on our side. No card data is part of the request.
    expect(call.body).not.toContain("payer@example.test");
    expect(call.body).not.toMatch(/card"|number|cvc/i);
  });

  it("refuses to send the payer anywhere but PayPal's own website", async () => {
    const evil = order({ links: [{ rel: "payer-action", href: "https://evil.example.test/pay" }] });
    await expect(createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ body: evil }]).fetcher }).createPayment(request)).rejects.toMatchObject({ code: "SQUARE_INVALID_RESPONSE" });
    const live = order({ links: [{ rel: "approve", href: "https://www.paypal.com/checkoutnow?token=X" }] });
    await expect(createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ body: live }]).fetcher }).createPayment(request)).rejects.toMatchObject({ code: "SQUARE_INVALID_RESPONSE" });
  });

  it("tells a definite refusal from an uncertain one, and keeps only PayPal's short issue name", async () => {
    const refused = await createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ status: 422, body: { name: "UNPROCESSABLE_ENTITY", message: "payer@example.test", details: [{ issue: "AMOUNT_MISMATCH" }] } }]).fetcher }).createPayment(request).catch((error: SquareAdapterError) => error);
    expect(refused).toMatchObject({ retryable: false, code: "SQUARE_REQUEST_REJECTED", providerCode: "AMOUNT_MISMATCH" });
    expect((refused as Error).message).not.toContain("payer@example.test");
    for (const status of [409, 429, 500, 503]) {
      const failure = await createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ status, body: {} }]).fetcher }).createPayment(request).catch((error: SquareAdapterError) => error);
      expect(failure).toMatchObject({ retryable: true });
    }
    const network = await createPayPalClubCardProcessor({ configuration, fetcher: recorder(["network-error"]).fetcher }).createPayment(request).catch((error: SquareAdapterError) => error);
    expect(network).toMatchObject({ retryable: true });
  });

  it("will not run without the settings or the account", async () => {
    const off = createPayPalClubCardProcessor({ configuration: getPayPalPartnerConfiguration({}), fetcher: recorder([]).fetcher });
    await expect(off.createPayment(request)).rejects.toMatchObject({ code: "SQUARE_NOT_CONFIGURED" });
    await expect(off.capturePayment!({ paymentId: "O", accountId: "M", idempotencyKey: "k" })).rejects.toMatchObject({ code: "SQUARE_NOT_CONFIGURED" });
    const on = createPayPalClubCardProcessor({ configuration, fetcher: recorder([]).fetcher });
    await expect(on.createPayment({ ...request, accountId: undefined })).rejects.toMatchObject({ code: "SQUARE_NOT_CONFIGURED" });
  });

  it("looks an order up as the church and says whether it is open, approved, paid or closed", async () => {
    const lookup = async (body: unknown) => {
      const { apiCalls, fetcher } = recorder([{ body }]);
      const result = await createPayPalClubCardProcessor({ configuration, fetcher }).getPayment({ accessToken: "", paymentId: "ORDER1SYNTH01", accountId: "MERCHSYNTHA01" });
      return { result, call: apiCalls()[0]! };
    };
    const open = await lookup(order());
    expect(open.call).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER1SYNTH01", method: "GET" });
    expect(open.call.headers["PayPal-Auth-Assertion"]).toBeTruthy();
    expect(open.result).toMatchObject({ status: "OPEN", checkoutUrl: "https://www.sandbox.paypal.com/checkoutnow?token=ORDER1SYNTH01" });
    expect((await lookup(order({ status: "APPROVED" }))).result).toMatchObject({ status: "APPROVED", checkoutUrl: null });
    expect((await lookup(order({ status: "VOIDED" }))).result).toMatchObject({ status: "CANCELED", checkoutUrl: null });
    expect((await lookup(captured())).result).toMatchObject({ id: "ORDER1SYNTH01", status: "COMPLETED", paymentIntentId: "CAP1SYNTH0001", checkoutUrl: null, locationId: "MERCHSYNTHA01" });
  });

  it("reads a pending or declined capture as such, and a reply with no amount as incomplete", () => {
    const unit = (status: string) => ({ purchase_units: [{ amount: { currency_code: "USD", value: "26.06" }, payments: { captures: [{ id: "CAP2", status, amount: { currency_code: "USD", value: "26.06" } }] } }] });
    expect(payPalOrderResult({ id: "O", status: "COMPLETED", ...unit("PENDING") }, "M", configuration).status).toBe("PENDING");
    expect(payPalOrderResult({ id: "O", status: "COMPLETED", ...unit("DECLINED") }, "M", configuration).status).toBe("FAILED");
    expect(payPalOrderResult({ id: "O", status: "COMPLETED", ...unit("PARTIALLY_REFUNDED") }, "M", configuration).status).toBe("COMPLETED");
    expect(() => payPalOrderResult({ id: "O", status: "COMPLETED" }, "M", configuration)).toThrow(expect.objectContaining({ code: "SQUARE_INVALID_RESPONSE" }));
  });

  it("captures an order as the church with a request id so a repeat gives the same answer", async () => {
    const { apiCalls, fetcher } = recorder([{ status: 201, body: captured() }]);
    const result = await createPayPalClubCardProcessor({ configuration, fetcher }).capturePayment!({ paymentId: "ORDER1SYNTH01", accountId: "MERCHSYNTHA01", idempotencyKey: "clubcharge_abc:capture" });
    expect(result).toMatchObject({ status: "COMPLETED", paymentIntentId: "CAP1SYNTH0001" });
    expect(apiCalls()[0]).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v2/checkout/orders/ORDER1SYNTH01/capture", method: "POST" });
    expect(apiCalls()[0]!.headers).toMatchObject({ "PayPal-Request-Id": "clubcharge_abc:capture" });
    const refused = await createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ status: 422, body: { details: [{ issue: "ORDER_NOT_APPROVED" }] } }]).fetcher }).capturePayment!({ paymentId: "O", accountId: "M", idempotencyKey: "k" }).catch((error: SquareAdapterError) => error);
    expect(refused).toMatchObject({ retryable: false, providerCode: "ORDER_NOT_APPROVED" });
  });

  it("treats a platform sign-in PayPal refuses twice as uncertain for a lookup and a capture, and recovers after one refusal", async () => {
    const twice = () => createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ status: 401 }, { status: 401 }]).fetcher });
    await expect(twice().getPayment({ accessToken: "", paymentId: "ORDER1SYNTH01", accountId: "MERCHSYNTHA01" })).rejects.toMatchObject({ retryable: true });
    await expect(twice().capturePayment!({ paymentId: "ORDER1SYNTH01", accountId: "MERCHSYNTHA01", idempotencyKey: "k" })).rejects.toMatchObject({ retryable: true });
    const once = createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ status: 401 }, { status: 201, body: captured() }]).fetcher });
    expect(await once.capturePayment!({ paymentId: "ORDER1SYNTH01", accountId: "MERCHSYNTHA01", idempotencyKey: "k" })).toMatchObject({ status: "COMPLETED" });
  });

  it("looks a stored capture id up as a capture when it is not an order, so a pending capture can complete", async () => {
    const pending = { id: "CAP1SYNTH0001", status: "PENDING", amount: { currency_code: "USD", value: "26.06" }, custom_id: "attempt-1", payee: { merchant_id: "MERCHSYNTHA01" } };
    const done = { ...pending, status: "COMPLETED" };
    const { apiCalls, fetcher } = recorder([{ status: 404, body: { name: "RESOURCE_NOT_FOUND" } }, { body: pending }, { status: 404, body: {} }, { body: done }]);
    const processor = createPayPalClubCardProcessor({ configuration, fetcher });
    expect(await processor.getPayment({ accessToken: "", paymentId: "CAP1SYNTH0001", accountId: "MERCHSYNTHA01" })).toMatchObject({ id: "CAP1SYNTH0001", status: "PENDING", paymentIntentId: "CAP1SYNTH0001", referenceId: "attempt-1", amountCents: 2606 });
    expect(await processor.getPayment({ accessToken: "", paymentId: "CAP1SYNTH0001", accountId: "MERCHSYNTHA01" })).toMatchObject({ status: "COMPLETED", paymentIntentId: "CAP1SYNTH0001" });
    expect(apiCalls().map((call) => call.url)).toEqual([
      "https://api-m.sandbox.paypal.com/v2/checkout/orders/CAP1SYNTH0001",
      "https://api-m.sandbox.paypal.com/v2/payments/captures/CAP1SYNTH0001",
      "https://api-m.sandbox.paypal.com/v2/checkout/orders/CAP1SYNTH0001",
      "https://api-m.sandbox.paypal.com/v2/payments/captures/CAP1SYNTH0001",
    ]);
    // Neither an order nor a capture: a refusal, not a guess.
    await expect(createPayPalClubCardProcessor({ configuration, fetcher: recorder([{ status: 404 }, { status: 404 }]).fetcher }).getPayment({ accessToken: "", paymentId: "X", accountId: "MERCHSYNTHA01" })).rejects.toMatchObject({ retryable: false });
  });

  it("asks PayPal whether a capture belongs to a merchant, and answers null for one it does not know", async () => {
    const { apiCalls, fetcher } = recorder([{ body: { id: "CAP1SYNTH0001", payee: { merchant_id: "MERCHSYNTHA01" } } }, { status: 404, body: {} }, { body: { id: "CAP1" } }, "network-error"]);
    const processor = createPayPalClubCardProcessor({ configuration, fetcher });
    expect(await processor.confirmCaptureOwner!({ captureId: "CAP1SYNTH0001", accountId: "MERCHSYNTHA01" })).toBe("MERCHSYNTHA01");
    expect(apiCalls()[0]).toMatchObject({ url: "https://api-m.sandbox.paypal.com/v2/payments/captures/CAP1SYNTH0001", method: "GET" });
    expect(await processor.confirmCaptureOwner!({ captureId: "CAP1SYNTH0001", accountId: "MERCHSYNTHB02" })).toBeNull();
    // No payee in the answer: PayPal answered for the merchant we asked as, so the capture is theirs.
    expect(await processor.confirmCaptureOwner!({ captureId: "CAP1", accountId: "MERCHSYNTHA01" })).toBe("MERCHSYNTHA01");
    expect(await processor.confirmCaptureOwner!({ captureId: "CAP1", accountId: "MERCHSYNTHA01" })).toBeNull();
  });
});

describe("the PayPal webhook route", () => {
  const body = JSON.stringify(envelope("PAYMENT.CAPTURE.COMPLETED", capture()));
  const goodHeaders: Record<string, string> = {
    "paypal-auth-algo": "SHA256withRSA",
    "paypal-cert-url": "https://api.sandbox.paypal.com/v1/notifications/certs/CERT-SYNTH",
    "paypal-transmission-id": "tx-1",
    "paypal-transmission-sig": "c2lnbmF0dXJl",
    "paypal-transmission-time": "2026-12-10T15:00:01Z",
  };
  let verification: Reply | "network-error";
  const call = async (payload: string, headers: Record<string, string> = goodHeaders) => {
    const { POST } = await import("@/app/api/webhooks/paypal-club/route");
    return POST(new Request("https://events.example.test/api/webhooks/paypal-club", { method: "POST", body: payload, headers }));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    for (const [key, value] of Object.entries(ENV)) vi.stubEnv(key, value);
    verification = { body: { verification_status: "SUCCESS" } };
    vi.stubGlobal("fetch", (async (url: string) => {
      if (url.endsWith("/v1/oauth2/token")) return new Response(JSON.stringify({ access_token: "platform-token-synthetic", expires_in: 3600 }), { status: 200 });
      if (verification === "network-error") throw new Error("socket closed");
      return new Response(JSON.stringify(verification.body ?? {}), { status: verification.status ?? 200 });
    }) as unknown as typeof fetch);
    handled.process.mockResolvedValue({ outcome: "APPLIED", receiptMessageId: null, review: null });
    handled.alert.mockResolvedValue(undefined);
    handled.capture.mockResolvedValue("PAID");
    handled.resolve.mockResolvedValue(undefined);
  });

  it("applies an event PayPal vouches for, with the retry option for a refund that comes early", async () => {
    const response = await call(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, outcome: "APPLIED" });
    expect(handled.process).toHaveBeenCalledTimes(1);
    expect(handled.process.mock.calls[0]![0]).toMatchObject({ eventId: "WH-1", merchantId: "MERCHSYNTHA01", payment: { id: "CAP1SYNTH0001", status: "COMPLETED" } });
    expect(handled.process.mock.calls[0]![3]).toEqual({ retryRefundBeforePayment: "PAYPAL" });
    expect(handled.capture).not.toHaveBeenCalled();
  });

  it("refuses a bad signature and changes nothing, and tells staff", async () => {
    verification = { body: { verification_status: "FAILURE" } };
    const response = await call(body);
    expect(response.status).toBe(403);
    expect(handled.process).not.toHaveBeenCalled();
    expect(handled.alert).toHaveBeenCalledTimes(1);
    expect(handled.alert.mock.calls[0]![0][0]).toMatchObject({ key: "system.club-payments.paypal-webhook-rejected", group: "site-health" });
    expect(JSON.stringify(await response.json())).not.toContain("WEBHOOKSYNTH1");
  });

  it("refuses an event with no transmission headers, without asking PayPal", async () => {
    expect((await call(body, {})).status).toBe(403);
    expect(handled.process).not.toHaveBeenCalled();
  });

  it("answers 503 and does nothing when the webhook id is not set", async () => {
    vi.stubEnv("PAYPAL_PARTNER_WEBHOOK_ID", "");
    expect((await call(body)).status).toBe(503);
    expect(handled.process).not.toHaveBeenCalled();
  });

  it("raises an alert, and still asks PayPal to resend, when PayPal refuses the platform's own sign-in", async () => {
    // A different client id, so no token cached by an earlier test is used.
    vi.stubEnv("PAYPAL_PARTNER_CLIENT_ID", "AYnRefusedClientId999");
    vi.stubGlobal("fetch", (async (url: string) => (url.endsWith("/v1/oauth2/token") ? new Response("{}", { status: 401 }) : new Response("{}", { status: 200 }))) as unknown as typeof fetch);
    expect((await call(body)).status).toBe(503);
    expect(handled.process).not.toHaveBeenCalled();
    expect(handled.alert).toHaveBeenCalledTimes(1);
    expect(handled.alert.mock.calls[0]![0][0]).toMatchObject({ key: "system.club-payments.paypal-credentials-rejected", group: "site-health" });
  });

  it("forgets the platform token when PayPal answers 401, signs in again and repeats the call once", async () => {
    let signIns = 0;
    let first = true;
    const seen: string[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      if (url.endsWith("/v1/oauth2/token")) { signIns += 1; return new Response(JSON.stringify({ access_token: `token-${signIns}`, expires_in: 3600 }), { status: 200 }); }
      seen.push((init.headers as Record<string, string>).Authorization!);
      if (first) { first = false; return new Response("{}", { status: 401 }); }
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const client = createPayPalClient(fetcher, () => configuration);
    expect((await client.request({ path: "/x", method: "GET" })).status).toBe(200);
    expect(seen).toEqual(["Bearer token-1", "Bearer token-2"]);
    expect(signIns).toBe(2);
  });

  it("treats a 401 that survives a new sign-in as uncertain, never as an answer, and still verifies nothing", async () => {
    verification = { status: 401 };
    expect((await call(body)).status).toBe(503);
    expect(handled.process).not.toHaveBeenCalled();
    expect(handled.alert).not.toHaveBeenCalled();
  });

  it("asks PayPal to resend, without an alert, when PayPal cannot be asked to verify", async () => {
    verification = { status: 503 };
    expect((await call(body)).status).toBe(503);
    verification = "network-error";
    expect((await call(body)).status).toBe(503);
    expect(handled.process).not.toHaveBeenCalled();
    expect(handled.alert).not.toHaveBeenCalled();
  });

  it("ignores a live event while the site is in the sandbox, and the reverse", async () => {
    const live = JSON.stringify(envelope("PAYMENT.CAPTURE.COMPLETED", capture({ links: [{ rel: "up", href: "https://api.paypal.com/v2/payments/captures/CAP1SYNTH0001" }] })));
    const response = await call(live);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: true, outcome: "IGNORED" });
    expect(handled.process).not.toHaveBeenCalled();
    vi.stubEnv("PAYPAL_PARTNER_ENVIRONMENT", "live");
    vi.stubEnv("PAYPAL_PARTNER_ENABLE_PRODUCTION", "true");
    expect(await (await call(body)).json()).toEqual({ received: true, outcome: "IGNORED" });
    expect(handled.process).not.toHaveBeenCalled();
  });

  it("captures an order the payer approved, and only when the approval was applied as in progress", async () => {
    const approved = JSON.stringify(envelope("CHECKOUT.ORDER.APPROVED", { id: "ORDER1SYNTH01", status: "APPROVED", purchase_units: [{ custom_id: "attempt-1", amount: { currency_code: "USD", value: "26.06" }, payee: { merchant_id: "MERCHSYNTHA01" } }] }));
    handled.process.mockResolvedValueOnce({ outcome: "PROGRESS", receiptMessageId: null, review: null });
    expect((await call(approved)).status).toBe(200);
    expect(handled.capture).toHaveBeenCalledWith({ attemptId: "attempt-1", orderId: "ORDER1SYNTH01" });
    handled.capture.mockClear();
    handled.process.mockResolvedValueOnce({ outcome: "MERCHANT_MISMATCH", receiptMessageId: null, review: null });
    await call(approved);
    expect(handled.capture).not.toHaveBeenCalled();
    // A capture that fails is not the webhook's failure: the payer's return or a later visit settles it.
    handled.process.mockResolvedValueOnce({ outcome: "PROGRESS", receiptMessageId: null, review: null });
    handled.capture.mockRejectedValueOnce(new Error("network"));
    expect((await call(approved)).status).toBe(200);
  });

  it("asks PayPal to retry a refund that arrived before its payment, and raises it once it is an hour old", async () => {
    const { ClubRefundAwaitingPaymentError } = await import("@/modules/club-payments/charge-webhook");
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("RF1", true, new Date(Date.now() - 60_000)));
    expect((await call(body)).status).toBe(503);
    expect(handled.refundAlert).not.toHaveBeenCalled();
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("RF1", true, new Date(Date.now() - 2 * 3_600_000)));
    expect((await call(body)).status).toBe(503);
    expect(handled.refundAlert).toHaveBeenCalledWith("RF1");
    handled.refundAlert.mockClear();
    handled.process.mockRejectedValueOnce(new ClubRefundAwaitingPaymentError("RF2", false, new Date(Date.now() - 2 * 3_600_000)));
    expect((await call(body)).status).toBe(503);
    expect(handled.refundAlert).not.toHaveBeenCalled();
    // The hold-back ended: the event is accepted.
    handled.process.mockResolvedValueOnce({ outcome: "UNMATCHED", receiptMessageId: null, review: null });
    expect(await (await call(body)).json()).toEqual({ received: true, outcome: "UNMATCHED" });
  });

  it("answers 400 for a signed body that is not a valid payment event, and 500 (so PayPal retries) when processing fails", async () => {
    const bad = JSON.stringify(envelope("PAYMENT.CAPTURE.COMPLETED", { id: "CAP1" }));
    expect((await call(bad)).status).toBe(400);
    handled.process.mockRejectedValueOnce(new Error("database down"));
    expect((await call(body)).status).toBe(500);
  });

  it("raises the staff alert when an event needs a human look", async () => {
    handled.process.mockResolvedValueOnce({ outcome: "AMOUNT_MISMATCH", receiptMessageId: null, review: { attemptId: "attempt-1", reason: "AMOUNT_MISMATCH" } });
    await call(body);
    expect(handled.review).toHaveBeenCalledWith({ attemptId: "attempt-1", reason: "AMOUNT_MISMATCH" });
  });
});

describe("where the payer comes back to after PayPal", () => {
  const callReturn = async (attemptId: string, query = "") => {
    const { GET } = await import("@/app/api/club-payments/paypal/return/[attemptId]/route");
    return GET(new Request(`https://events.example.test/api/club-payments/paypal/return/${attemptId}${query}`), { params: Promise.resolve({ attemptId }) });
  };
  const where = (response: Response) => response.headers.get("location");

  beforeEach(() => {
    vi.clearAllMocks();
    handled.capture.mockResolvedValue("PAID");
    limited.check.mockResolvedValue({ allowed: true });
  });

  it("is rate limited on its own budget, and captures nothing for a payer over the limit", async () => {
    limited.check.mockResolvedValue({ allowed: false });
    expect(where(await callReturn("clxattempt0000000000001", "?token=ORDER1SYNTH01"))).toBe("/pay/club/paypal-return?outcome=confirming");
    expect(limited.check).toHaveBeenCalledWith(expect.any(Request), "clxattempt0000000000001", "paypal-return");
    expect(handled.capture).not.toHaveBeenCalled();
  });

  it("captures the attempt's own order and sends the payer to a short result page that names nothing", async () => {
    const response = await callReturn("clxattempt0000000000001", "?token=ORDER1SYNTH01&PayerID=PAYERSYNTH01");
    expect(response.status).toBe(303);
    expect(where(response)).toBe("/pay/club/paypal-return?outcome=paid");
    expect(handled.capture).toHaveBeenCalledWith({ attemptId: "clxattempt0000000000001", orderId: "ORDER1SYNTH01" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(where(response)).not.toMatch(/token|attempt|ORDER/);
  });

  it.each([
    ["CONFIRMING", "confirming"],
    ["NOT_APPROVED", "canceled"],
    ["FAILED", "failed"],
    ["UNAVAILABLE", "unavailable"],
    ["UNKNOWN", "unknown"],
  ])("says %s as %s", async (outcome, word) => {
    handled.capture.mockResolvedValue(outcome);
    expect(where(await callReturn("clxattempt0000000000001", "?token=ORDER1SYNTH01"))).toBe(`/pay/club/paypal-return?outcome=${word}`);
  });

  it("takes nothing when the payer cancelled, or the address is not a real attempt and order", async () => {
    expect(where(await callReturn("clxattempt0000000000001", "?canceled=1&token=ORDER1SYNTH01"))).toBe("/pay/club/paypal-return?outcome=canceled");
    expect(where(await callReturn("clxattempt0000000000001"))).toBe("/pay/club/paypal-return?outcome=unknown");
    expect(where(await callReturn("clxattempt0000000000001", "?token=%3Cscript%3E"))).toBe("/pay/club/paypal-return?outcome=unknown");
    expect(where(await callReturn("x", "?token=ORDER1SYNTH01"))).toBe("/pay/club/paypal-return?outcome=unknown");
    expect(handled.capture).not.toHaveBeenCalled();
  });

  it("tells the payer it is being confirmed when the capture could not be settled right now", async () => {
    handled.capture.mockRejectedValue(new Error("database down"));
    expect(where(await callReturn("clxattempt0000000000001", "?token=ORDER1SYNTH01"))).toBe("/pay/club/paypal-return?outcome=confirming");
  });
});

describe("where PayPal sends the church back to after the partner sign-up", () => {
  const callCallback = async (query: string) => {
    const { GET } = await import("@/app/api/club-payments/paypal/callback/route");
    return GET(new Request(`https://events.example.test/api/club-payments/paypal/callback${query}`));
  };

  beforeEach(() => {
    vi.clearAllMocks();
    callback.find.mockResolvedValue("club-a");
    callback.access.mockResolvedValue({ actor: { kind: "synthetic" } });
    callback.complete.mockResolvedValue({ outcome: "connected", organizationId: "club-a" });
    callback.spend.mockResolvedValue(undefined);
  });

  it("reads our state from the tracking id PayPal returns, and the merchant id only as a cross-check", async () => {
    const response = await callCallback("?merchantId=state-123&merchantIdInPayPal=MERCHSYNTHA01&permissionsGranted=true&consentStatus=true");
    expect(response.headers.get("location")).toBe("/account/clubs/club-a/card-payments?result=connected");
    expect(callback.find).toHaveBeenCalledWith("state-123");
    expect(callback.complete).toHaveBeenCalledWith(expect.objectContaining({ state: "state-123", code: "MERCHSYNTHA01", provider: "PAYPAL", organizationId: "club-a" }));
  });

  it("still completes when the address carries no merchant id, since the account is read from PayPal by the state", async () => {
    await callCallback("?merchantId=state-123");
    expect(callback.complete).toHaveBeenCalledWith(expect.objectContaining({ state: "state-123", code: "" }));
  });

  it("treats a church that did not grant the permission as having said no, and spends the state", async () => {
    const response = await callCallback("?merchantId=state-123&permissionsGranted=false");
    expect(response.headers.get("location")).toBe("/account/clubs/club-a/card-payments?result=denied");
    expect(callback.spend).toHaveBeenCalledWith("state-123");
    expect(callback.complete).not.toHaveBeenCalled();
  });

  it("changes nothing for a state this site did not issue", async () => {
    callback.find.mockResolvedValue(null);
    expect((await callCallback("?merchantId=made-up")).headers.get("location")).toBe("/account?paypal=expired");
    expect(callback.complete).not.toHaveBeenCalled();
  });

  it("says so on the account page when a decline comes back with no sign-up to match, or the email is not confirmed", async () => {
    callback.find.mockResolvedValue(null);
    expect((await callCallback("?permissionsGranted=false")).headers.get("location")).toBe("/account?paypal=declined");
    callback.find.mockResolvedValue("club-a");
    callback.complete.mockResolvedValue({ outcome: "email-unconfirmed", organizationId: "club-a" });
    expect((await callCallback("?merchantId=state-123")).headers.get("location")).toBe("/account/clubs/club-a/card-payments?result=email-unconfirmed");
    callback.complete.mockResolvedValue({ outcome: "permission-missing", organizationId: "club-a" });
    expect((await callCallback("?merchantId=state-123")).headers.get("location")).toBe("/account/clubs/club-a/card-payments?result=permission-missing");
    expect(isConnectResult("permission-missing")).toBe(true);
    expect(connectResultCopy["permission-missing"]).toEqual({ tone: "error", message: "PayPal did not give this site permission to take payments and refunds. Connect again and allow both." });
    expect(connectResultCopy.denied.message).toContain("cancelled");
  });
});
