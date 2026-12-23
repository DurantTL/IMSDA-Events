// @vitest-environment jsdom
import { act, createElement, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }) }));

/**
 * The real loader tells only one of two forms that the same script arrived. This stand-in is the worst case: it tells
 * the first script tag only, and `window.Square` appears when the test says the script arrived.
 */
const scripts = vi.hoisted(() => ({ first: null as null | (() => void) }));
vi.mock("next/script", () => ({
  default: function Script({ onReady }: { onReady?: () => void }) {
    useEffect(() => { scripts.first ??= onReady ?? null; }, [onReady]);
    return null;
  },
}));

import { MerchandiseCardPurchase } from "@/components/merchandise-card-purchase";
import { PublicSquarePayment } from "@/components/public-square-payment";
import { buttonByText, choose, click, mount, type Mounted } from "./helpers/dom-render";

/** Card payment for merchandise in the browser (#147). Synthetic data only; the Square SDK is a stand-in. */
const scriptUrl = "https://sandbox.web.squarecdn.com/v1/square.js";
const square = { environment: "sandbox", applicationId: "sandbox-sq0idb-synthetic", locationId: "L_SYNTHETIC", scriptUrl };
const billingContact = { givenName: "Avery", familyName: "Guest", email: "guest@example.test", phone: "(515) 555-0100" };
const checkout = {
  state: "READY", message: "", amountCents: 12_500, balanceCents: 12_500, surchargeCents: 0, currency: "USD",
  cardSelected: true, paymentKind: "BALANCE", deposit: null, depositRecorded: false, hostedLink: false, paymentChoice: null,
  square, billingContact,
};
const view = {
  available: true,
  offer: { products: [{ id: "p1", name: "Camp Shirt", description: null, image: { url: "/api/public/events/synthetic/assets/a1?w=320", altText: "Synthetic camp shirt" }, variants: [{ id: "v1", label: "Large", priceCents: 3000, minQuantity: 1, maxQuantity: 5, soldOut: false, salesEndsAt: "2027-06-02T04:59:00.000Z" }] }] },
  orders: [],
  square,
  billingContact,
};

const tokenize = vi.fn(async () => ({ status: "OK", token: "cnon:synthetic-token" }));
function squareArrives() {
  (window as unknown as { Square: unknown }).Square = {
    payments: async () => ({
      paymentRequest: () => ({}),
      card: async () => ({ attach: async () => undefined, tokenize, destroy: async () => undefined }),
      applePay: async () => { throw new Error("no apple pay"); },
      googlePay: async () => { throw new Error("no google pay"); },
    }),
  };
}

type Pay = Record<string, unknown>;
let answer: () => Response;
let quotes = 0;
let pays: Pay[] = [];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let mounted: Mounted[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  scripts.first = null;
  quotes = 0;
  pays = [];
  answer = () => json({ payment: { status: "SUCCEEDED", message: "Paid." } });
  tokenize.mockClear();
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") return json(url.includes("merchandise") ? view : { checkout });
    const body = JSON.parse(String(init!.body)) as Pay;
    if (body.action === "quote") { quotes += 1; return json({ quote: { totalCents: 3000 * (body.lines as Array<{ quantity: number }>)[0]!.quantity, feeCents: 0 } }); }
    pays.push(body);
    return answer();
  }));
});
afterEach(async () => {
  for (const item of mounted) await item.unmount();
  mounted = [];
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as unknown as { Square?: unknown }).Square;
});

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
async function open(element: Parameters<typeof mount>[0]) {
  const item = await mount(element);
  mounted.push(item);
  await tick(10);
  return item.container;
}
const merchandise = () => createElement(MerchandiseCardPurchase, { endpoint: "/api/public/manage/synthetic/merchandise" });
const select = (container: HTMLElement) => container.querySelector("select")!;
const panelButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(".public-square-pay-button")!;

describe("two card forms on one page", () => {
  it("readies both when the script arrives, though the loader tells only one", async () => {
    const container = await open(createElement("div", null,
      createElement(PublicSquarePayment, { token: "synthetic-token" }),
      merchandise(),
    ));
    await choose(select(container), "1");
    await tick(1_000);
    squareArrives();
    await act(async () => { scripts.first?.(); });
    await tick(500);
    const buttons = [...container.querySelectorAll<HTMLButtonElement>(".public-square-pay-button")];
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    expect(buttons.filter((button) => button.disabled)).toEqual([]);
  });

  it("says the card form could not load when the script never arrives", async () => {
    const container = await open(merchandise());
    await choose(select(container), "1");
    await tick(1_000);
    expect(container.textContent).not.toContain("could not load");
    await tick(21_000);
    expect(container.textContent).toContain("The secure card form could not load.");
  });
});

describe("choosing and paying", () => {
  it("asks for one price after the choosing stops, and shows the artwork and the cutoff in Central time", async () => {
    squareArrives();
    const container = await open(merchandise());
    await choose(select(container), "1");
    await tick(100);
    await choose(select(container), "2");
    await tick(100);
    await choose(select(container), "3");
    await tick(1_000);
    expect(quotes).toBe(1);
    expect(container.querySelector("img")!.getAttribute("alt")).toBe("Synthetic camp shirt");
    expect(container.textContent).toContain("Order by Jun 1, 2027, 11:59 PM CDT");
  });

  it.each([
    ["an uncertain answer", () => json({ error: "PAYMENT_RESULT_UNCERTAIN", message: "Not confirmed.", retryable: true }, 503)],
    ["a rate limit", () => json({ error: "RATE_LIMITED", message: "Too many payment attempts." }, 429)],
  ])("keeps the amount, the key and the card token after %s", async (_name, failure) => {
    squareArrives();
    const container = await open(merchandise());
    await choose(select(container), "2");
    await tick(1_000);
    answer = failure;
    await click(panelButton(container));
    await tick(5_000);
    expect(panelButton(container).textContent!.trim()).toBe("Try again $60.00");
    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelectorAll('[role="status"], [role="alert"]')).toHaveLength(1);
    answer = () => json({ payment: { status: "SUCCEEDED", message: "Paid." } });
    await click(buttonByText(container, "Try again $60.00"));
    await tick(100);
    expect(pays).toHaveLength(2);
    expect(pays[1]).toEqual(pays[0]);
    expect(tokenize).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Paid.");
  });
});

describe("what happened to the money stays on screen", () => {
  const notConfirmed = "We could not confirm the first payment. Check your card statement or contact the office before paying again.";
  let refresh: () => Response;

  /** Opens, pays once with an uncertain answer, then retries with `second` while the refresh answers `refresh`. */
  async function retry(second: () => Response, panel = view as unknown) {
    squareArrives();
    let opened = false;
    const base = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if ((init?.method ?? "GET") !== "GET") return base(url, init);
      if (!opened) { opened = true; return json(panel); }
      return refresh();
    });
    const container = await open(merchandise());
    await choose(select(container), "2");
    await tick(1_000);
    answer = () => json({ error: "PAYMENT_RESULT_UNCERTAIN", message: "Not confirmed." }, 503);
    await click(panelButton(container));
    await tick(100);
    answer = second;
    await click(buttonByText(container, "Try again $60.00"));
    await tick(100);
    return container;
  }

  it("says no new charge was sent after card payment has been turned off", async () => {
    refresh = () => json({ available: false });
    const container = await retry(() => json({ payment: { status: "PENDING", message: "No new charge was sent." } }, 202));
    expect(container.textContent).toBe("No new charge was sent.");
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it("keeps the success message and the panel when the refresh fails", async () => {
    refresh = () => json({ error: "MERCHANDISE_PAYMENT_FAILED" }, 500);
    const container = await retry(() => json({ payment: { status: "SUCCEEDED", message: "Paid." } }));
    expect(container.textContent).toContain("Paid.");
    expect(container.querySelector("select")).not.toBeNull();
  });

  it("shows an unconfirmed first payment without offering to pay again", async () => {
    refresh = () => json(view);
    const container = await retry(() => json({ error: "PAYMENT_NOT_CONFIRMED", message: notConfirmed }, 409));
    expect(container.querySelector('[role="alert"]')!.textContent).toBe(notConfirmed);
    expect(container.querySelector(".public-square-pay-button")).toBeNull();
  });
});
