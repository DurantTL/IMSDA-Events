// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));
const scripts = vi.hoisted(() => [] as Array<{ src: string; onError?: () => void }>);
vi.mock("next/script", () => ({
  default: function Script({ src, onReady, onError }: { src: string; onReady?: () => void; onError?: () => void }) {
    useEffect(() => { if ((window as unknown as { Square?: unknown }).Square) onReady?.(); }, [onReady]);
    useEffect(() => { scripts.push({ src, onError }); });
    return null;
  },
}));

import { ClubChargePayment } from "@/components/club-charge-payment";
import { MerchandiseCardPurchase } from "@/components/merchandise-card-purchase";
import { PublicSquarePayment } from "@/components/public-square-payment";
import { SQUARE_LOAD_TIMEOUT_MS } from "@/components/square-script";
import type { PublicChargeView } from "@/modules/club-payments/charge-checkout";
import { buttonByText, choose, click, mount, type Mounted } from "./helpers/dom-render";

/** A Square call that never answers is a failure, not a wait. Synthetic data only; the Square SDK is a stand-in. */
const square = { environment: "sandbox", applicationId: "sandbox-sq0idb-synthetic", locationId: "L_SYNTHETIC", scriptUrl: "https://sandbox.web.squarecdn.com/v1/square.js" };
const billingContact = { givenName: "Avery", familyName: "Guest", email: "guest@example.test", phone: "(515) 555-0100" };
const checkout = {
  state: "READY", message: "", amountCents: 12_500, balanceCents: 12_500, surchargeCents: 0, currency: "USD",
  cardSelected: true, paymentKind: "BALANCE", deposit: null, depositRecorded: false, hostedLink: false, paymentChoice: null,
  square, billingContact,
};
const merchandiseView = {
  available: true,
  offer: { products: [{ id: "p1", name: "Camp Shirt", description: null, image: null, variants: [{ id: "v1", label: "Large", priceCents: 3000, minQuantity: 1, maxQuantity: 5, soldOut: false, salesEndsAt: null }] }] },
  orders: [], square, billingContact,
};
const chargeView = {
  clubName: "Synthetic Club", description: "Synthetic dues", plan: null, status: "OPEN", confirming: false, autopay: null,
  quote: { amountCents: 2500, surchargeCents: 0, totalCents: 2500 }, refund: { state: "NONE" },
  state: { available: true, provider: "SQUARE", square },
} as unknown as PublicChargeView;

const never = () => new Promise<never>(() => undefined);
const destroyed = vi.fn(async () => undefined);
const method = () => ({ attach: async () => undefined, tokenize: async () => ({ status: "OK", token: "cnon:synthetic" }), destroy: destroyed });
const unavailable = async () => { throw new Error("not offered"); };
type Calls = Partial<Record<"payments" | "card" | "applePay" | "googlePay", () => Promise<unknown>>>;
let calls: Calls = {};
function installSquare() {
  const sdk = {
    paymentRequest: () => ({}),
    card: () => (calls.card ?? (async () => method()))(),
    applePay: () => (calls.applePay ?? unavailable)(),
    googlePay: () => (calls.googlePay ?? unavailable)(),
  };
  (window as unknown as { Square: unknown }).Square = { payments: () => (calls.payments ? calls.payments() : Promise.resolve(sdk)) };
}

let mounted: Mounted | null = null;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  calls = {};
  scripts.length = 0;
  destroyed.mockClear();
  installSquare();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") !== "GET") return new Response(JSON.stringify({ quote: { totalCents: 3000, feeCents: 0 } }));
    return new Response(JSON.stringify(url.includes("merchandise") ? merchandiseView : { checkout }));
  }));
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as unknown as { Square?: unknown }).Square;
});

const cardFrame = () => document.activeElement as HTMLElement;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function open(element: Parameters<typeof mount>[0]) {
  mounted = await mount(element);
  await tick(10);
  return mounted.container;
}
const payButton = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find((button) => /^Pay\s+\$/.test(button.textContent!.trim()))!;
const LOADING = "Loading secure card form…";

const forms: Array<[string, () => Promise<HTMLElement>]> = [
  ["the registration payment form", () => open(createElement(PublicSquarePayment, { token: "synthetic-token" }))],
  ["the merchandise form", async () => {
    const container = await open(createElement(MerchandiseCardPurchase, { endpoint: "/api/public/manage/synthetic/merchandise" }));
    await choose(container.querySelector("select")!, "1");
    await tick(1_000);
    return container;
  }],
  ["the club charge form", () => open(createElement(ClubChargePayment, { token: "synthetic-token", view: chargeView }))],
];

describe.each(forms)("%s", (_name, openForm) => {
  it.each(["payments", "card"] as const)("says so and offers Try again when %s() never answers", async (call) => {
    calls[call] = never;
    const container = await openForm();
    expect(container.textContent).toContain(LOADING);
    await tick(SQUARE_LOAD_TIMEOUT_MS);
    expect(container.textContent).not.toContain(LOADING);
    expect(container.textContent).toContain("card form could not load");
    delete calls[call];
    await click(buttonByText(container, "Try again"));
    expect(cardFrame().getAttribute("role")).toBe("group");
    await tick(500);
    expect(container.textContent).not.toContain("could not load");
    expect(payButton(container).disabled).toBe(false);
  });

  it("gives up when attach() never answers, and destroys that card", async () => {
    calls.card = async () => ({ ...method(), attach: never });
    const container = await openForm();
    await tick(SQUARE_LOAD_TIMEOUT_MS);
    expect(container.textContent).toContain("card form could not load");
    expect(destroyed).toHaveBeenCalled();
  });

  it("destroys a card that arrives after the limit", async () => {
    let arrive!: (value: unknown) => void;
    calls.card = () => new Promise((resolve) => { arrive = resolve; });
    const container = await openForm();
    await tick(SQUARE_LOAD_TIMEOUT_MS);
    expect(destroyed).not.toHaveBeenCalled();
    await act(async () => { arrive(method()); });
    expect(destroyed).toHaveBeenCalledTimes(1);
    expect(payButton(container).disabled).toBe(true);
  });
});

describe("wallets never hold up the card", () => {
  it.each(["applePay", "googlePay"] as const)("enables Pay at once when %s() never answers", async (call) => {
    calls[call] = never;
    const container = await open(createElement(PublicSquarePayment, { token: "synthetic-token" }));
    expect(payButton(container).disabled).toBe(false);
    expect(container.textContent).not.toContain(LOADING);
    await tick(SQUARE_LOAD_TIMEOUT_MS);
    expect(container.textContent).not.toContain("could not load");
  });

  it("adds a wallet when it arrives, and keeps it when the card fails", async () => {
    let arrive!: (value: unknown) => void;
    calls.applePay = () => new Promise((resolve) => { arrive = resolve; });
    calls.card = never;
    const container = await open(createElement(PublicSquarePayment, { token: "synthetic-token" }));
    const apple = () => container.querySelector<HTMLButtonElement>(".public-square-apple-pay")!;
    expect(apple().disabled).toBe(true);
    await act(async () => { arrive(method()); });
    expect(apple().disabled).toBe(false);
    await tick(SQUARE_LOAD_TIMEOUT_MS);
    expect(container.textContent).toContain("You can still use the wallet button below.");
  });
});

describe("wallet space", () => {
  const show = () => open(createElement(PublicSquarePayment, { token: "synthetic-token" }));
  /** Everything between the heading and the card field, which is what can move the Pay button. */
  const aboveCard = (container: HTMLElement) => {
    const parts: string[] = [];
    for (let node = container.querySelector(".public-square-card-frame")!.previousElementSibling; node; node = node.previousElementSibling) {
      parts.unshift(node.outerHTML);
    }
    return parts.join("");
  };

  it.each(["rejects", "times out"])("does not change above a ready card when a wallet later %s", async (ending) => {
    let fail!: (error: Error) => void;
    const late = () => new Promise<never>((_resolve, reject) => { fail = reject; });
    calls.applePay = ending === "rejects" ? late : never;
    const container = await show();
    expect(payButton(container).disabled).toBe(false);
    const before = aboveCard(container);
    const apple = container.querySelector(".public-square-apple-pay")!;
    expect(apple.getAttribute("aria-hidden")).toBe("true");
    expect(apple.hasAttribute("inert")).toBe(true);
    if (ending === "rejects") await act(async () => { fail(new Error("not offered")); });
    else await tick(SQUARE_LOAD_TIMEOUT_MS);
    expect(aboveCard(container)).toBe(before);
    expect(before).toContain("public-square-divider");
  });

  it("is given up by a wallet that fails before the card is ready", async () => {
    let arrive!: (value: unknown) => void;
    calls.card = () => new Promise((resolve) => { arrive = resolve; });
    const container = await show();
    expect(container.querySelector(".public-square-apple-pay")!.className).toContain("is-unavailable");
    expect(container.querySelector(".public-square-divider")).toBeNull();
    await act(async () => { arrive(method()); });
    expect(payButton(container).disabled).toBe(false);
  });
});

describe.each(forms)("%s when the script fails", (_name, openForm) => {
  it("asks for a new address on every Try again, without a fragment, and recovers", async () => {
    delete (window as unknown as { Square?: unknown }).Square;
    const container = await openForm();
    expect(scripts.at(-1)!.src).toBe(square.scriptUrl);
    const asked = new Set<string>();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await act(async () => { scripts.at(-1)!.onError!(); });
      expect(container.textContent).toContain("card form could not load");
      await click(buttonByText(container, "Try again"));
      const { src } = scripts.at(-1)!;
      expect(src).toMatch(/\?retry=\d+$/);
      expect(src).not.toContain("#");
      asked.add(src);
    }
    expect(asked.size).toBe(2);
    const late = scripts.at(-1)!;
    installSquare();
    await tick(500);
    // A late error from a request that was given up on changes nothing once Square is here.
    await act(async () => { late.onError!(); });
    expect(container.textContent).not.toContain("could not load");
    expect(payButton(container).disabled).toBe(false);
  });
});
