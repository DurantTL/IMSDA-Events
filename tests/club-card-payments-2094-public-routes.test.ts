import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club card payments, part 2 (#2094): the signed webhook route and the public pay link route. Synthetic data only. */

const mocks = vi.hoisted(() => ({
  processClubCardWebhook: vi.fn(),
  startClubCardPayment: vi.fn(),
  readPublicClubChargeStatus: vi.fn(),
  loadClubChargeProvider: vi.fn(),
  dispatchAlerts: vi.fn(async () => ({})),
  processAccountEmailQueue: vi.fn(async () => ({})),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => { void fn(); } }));
vi.mock("@/modules/club-payments/charge-webhook", () => ({ processClubCardWebhook: mocks.processClubCardWebhook }));
vi.mock("@/modules/club-payments/charge-checkout", () => ({ startClubCardPayment: mocks.startClubCardPayment, readPublicClubChargeStatus: mocks.readPublicClubChargeStatus, loadClubChargeProvider: mocks.loadClubChargeProvider }));
vi.mock("@/modules/operations/alerting", () => ({ dispatchAlerts: mocks.dispatchAlerts }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processAccountEmailQueue }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChargePayRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));

import { POST as webhookRoute } from "@/app/api/webhooks/square-club/route";
import { GET as statusRoute, POST as payRoute } from "@/app/api/public/club-charges/[token]/route";
import { ClubChargeError } from "@/modules/club-payments/charge-repository";

const KEY = "synthetic-club-webhook-key";
const URL_ = "https://events.example.test/api/webhooks/square-club";
const KEY_1 = "11111111-1111-4111-8111-111111111111";

const body = JSON.stringify({
  event_id: "evt-1",
  type: "payment.updated",
  merchant_id: "MERCHANT-A",
  data: { object: { payment: { id: "pay-1", status: "COMPLETED", amount_money: { amount: 2606, currency: "USD" }, reference_id: "attempt-1" } } },
});
const sign = (raw: string, key = KEY) => createHmac("sha256", key).update(URL_).update(raw).digest("base64");
const hook = (raw = body, signature = sign(raw)) => new Request(URL_, { method: "POST", headers: { "x-square-hmacsha256-signature": signature, "content-type": "application/json" }, body: raw });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY = KEY;
  process.env.SQUARE_OAUTH_WEBHOOK_NOTIFICATION_URL = URL_;
  mocks.processClubCardWebhook.mockResolvedValue({ outcome: "APPLIED", receiptMessageId: "msg-1", review: null });
});

describe("the club webhook route", () => {
  it("processes a correctly signed event and delivers the receipt after the response", async () => {
    const response = await webhookRoute(hook());
    expect(response.status).toBe(200);
    expect(mocks.processClubCardWebhook).toHaveBeenCalledTimes(1);
    expect(mocks.processAccountEmailQueue).toHaveBeenCalledWith({ messageIds: ["msg-1"], limit: 1 });
  });

  it("rejects a wrong signature, a signature made with the conference's own key, and a missing one, and pages staff", async () => {
    for (const signature of [sign(body, "another-key"), "", "not base64!"]) {
      expect((await webhookRoute(hook(body, signature))).status).toBe(403);
    }
    expect(mocks.processClubCardWebhook).not.toHaveBeenCalled();
    expect(mocks.dispatchAlerts).toHaveBeenCalledWith([
      expect.objectContaining({ key: "system.club-payments.webhook-rejected", group: "site-health" }),
    ]);
  });

  it("rejects a body changed after signing", async () => {
    const signature = sign(body);
    expect((await webhookRoute(hook(body.replace("2606", "1"), signature))).status).toBe(403);
    expect(mocks.processClubCardWebhook).not.toHaveBeenCalled();
  });

  it("answers 503 until the key is set, and 400 for a signed body that is not a webhook", async () => {
    delete process.env.SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY;
    expect((await webhookRoute(hook())).status).toBe(503);
    process.env.SQUARE_OAUTH_WEBHOOK_SIGNATURE_KEY = KEY;
    expect((await webhookRoute(hook("{}"))).status).toBe(400);
    expect((await webhookRoute(hook("not json"))).status).toBe(400);
  });

  it("pages staff about a payment that could not be applied, with ids only", async () => {
    mocks.processClubCardWebhook.mockResolvedValue({ outcome: "DUPLICATE_PAYMENT", receiptMessageId: null, review: { attemptId: "attempt-1", reason: "DUPLICATE_PAYMENT" } });
    expect((await webhookRoute(hook())).status).toBe(200);
    const alert = (mocks.dispatchAlerts.mock.calls[0] as unknown as [Array<{ key: string; detail: string }>])[0][0]!;
    expect(alert.key).toBe("system.club-payments.needs-review");
    expect(alert.detail).not.toContain("attempt-1");
    expect(alert.detail).not.toMatch(/MERCHANT|payer|\$/);
  });
});

describe("the pay link route", () => {
  const context = (token: string) => ({ params: Promise.resolve({ token }) });
  const post = (payload: unknown) => new Request("https://events.example.test/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  const valid = { sourceId: "cnon:synthetic", requestKey: KEY_1, payerEmail: "payer@example.test" };

  it("sends Square's token, the request key and the receipt address, and answers 202", async () => {
    mocks.startClubCardPayment.mockResolvedValue({ outcome: "CONFIRMING", attemptId: "attempt-1" });
    const response = await payRoute(post(valid), context("A".repeat(43)));
    expect(response.status).toBe(202);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.startClubCardPayment).toHaveBeenCalledWith("A".repeat(43), valid);
  });

  it("keeps Square's 400 for a missing card token, but lets a Stripe club pay without one", async () => {
    const { sourceId: _omitted, ...withoutToken } = valid;
    void _omitted;
    for (const provider of ["SQUARE", null]) {
      mocks.loadClubChargeProvider.mockResolvedValueOnce(provider);
      const response = await payRoute(post(withoutToken), context("A".repeat(43)));
      expect(response.status).toBe(400);
    }
    expect(mocks.startClubCardPayment).not.toHaveBeenCalled();
    mocks.loadClubChargeProvider.mockResolvedValueOnce("STRIPE");
    mocks.startClubCardPayment.mockResolvedValue({ outcome: "CONFIRMING", attemptId: "attempt-1", redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const stripe = await payRoute(post(withoutToken), context("A".repeat(43)));
    expect(stripe.status).toBe(202);
    expect(await stripe.json()).toMatchObject({ redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_1" });
  });

  it("refuses an amount from the browser instead of ignoring it", async () => {
    expect((await payRoute(post({ ...valid, amountCents: 1 }), context("A".repeat(43)))).status).toBe(400);
    expect(mocks.startClubCardPayment).not.toHaveBeenCalled();
  });

  it("maps outcomes to plain statuses: not found 404, declined 402, uncertain 503, unavailable 409", async () => {
    const cases: [ConstructorParameters<typeof ClubChargeError>[0], number][] = [["NOT_FOUND", 404], ["PAYMENT_FAILED", 402], ["PAYMENT_UNCERTAIN", 503], ["PAYMENT_UNAVAILABLE", 409], ["PAYMENT_IN_PROGRESS", 409]];
    for (const [code, status] of cases) {
      mocks.startClubCardPayment.mockRejectedValueOnce(new ClubChargeError(code, "A plain sentence."));
      const response = await payRoute(post(valid), context("A".repeat(43)));
      expect(response.status, code).toBe(status);
      expect(await response.json()).toMatchObject({ message: "A plain sentence." });
    }
  });

  it("answers the status poll, and 404 for an unknown link", async () => {
    mocks.readPublicClubChargeStatus.mockResolvedValueOnce({ status: "OPEN", confirming: true, failed: false });
    expect((await statusRoute(new Request("https://events.example.test/x"), context("A".repeat(43)))).status).toBe(200);
    mocks.readPublicClubChargeStatus.mockResolvedValueOnce(null);
    expect((await statusRoute(new Request("https://events.example.test/x"), context("Z".repeat(43)))).status).toBe(404);
  });
});
