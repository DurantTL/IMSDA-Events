// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: () => {}, push: () => {} }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/finance",
}));

import { SplitPayments, type SplitPaymentCandidate } from "@/components/split-payments";
import { buttonByText, click, flush, mount, submitForm, typeInto, type Mounted } from "./helpers/dom-render";

/** The shared payment dialog (#118). Synthetic values only. */

const candidates: SplitPaymentCandidate[] = [
  { registrationId: "reg_1", confirmationCode: "SYN-1", name: "Sample One", balanceCents: 1_000 },
  { registrationId: "reg_2", confirmationCode: "SYN-2", name: "Sample Two", balanceCents: 2_000 },
];
const view = (rows = candidates) => createElement(SplitPayments, { eventId: "evt_1", enabled: true, candidates: rows, initialSplits: [] });

let mounted: Mounted;
const sent: Array<{ idempotencyKey: string }> = [];
const answers: Array<() => Promise<Response>> = [];
const lost = () => Promise.reject(new TypeError("synthetic network failure"));
const saved = () => Promise.resolve(new Response(JSON.stringify({ splitPayments: [] }), { status: 201 }));

beforeEach(() => {
  sent.length = 0; answers.length = 0; router.refresh.mockClear();
  vi.stubGlobal("fetch", vi.fn((_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return answers.shift()!(); }));
});
afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); });

const dialog = () => mounted.container.querySelector<HTMLElement>('[aria-labelledby="split-payment-title"]')!;
const box = (id: string) => dialog().querySelector<HTMLInputElement>(`#${id}`)!;
const picks = () => [...dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
const review = () => submitForm(dialog().querySelector("form")!);
const press = async (name: string) => { await click(buttonByText(mounted.container, name)); await flush(); };

async function fill(amount = "30.00") {
  await press("Record a shared payment");
  for (const pick of picks()) await click(pick);
  await typeInto(box("split-amount"), amount);
  await typeInto(dialog().querySelector("textarea")!, "Synthetic check");
}

describe("shared payment dialog (#118)", () => {
  it("lists every problem in one summary and marks the fields", async () => {
    mounted = await mount(view());
    await press("Record a shared payment");
    await review();
    const summary = dialog().querySelector('.form-error-summary[role="alert"]')!;
    expect(summary.querySelectorAll("li")).toHaveLength(3);
    for (const id of ["split-amount", "split-reason", "split-search"]) expect(box(id).getAttribute("aria-invalid"), id).toBe("true");
    for (const pick of picks()) await click(pick);
    await typeInto(box("split-amount"), "5.00");
    await typeInto(box("split-share-reg_1"), "11.00");
    await review();
    expect(box("split-share-reg_1").getAttribute("aria-invalid")).toBe("true");
    expect(box("split-amount").getAttribute("aria-invalid")).toBe("true");
    expect(dialog().querySelector("p.form-error")?.textContent).toContain("more than the amount received");
  });

  it("keeps the key after a lost response, through Cancel and Review again, and renews it on an edit or a success", async () => {
    mounted = await mount(view());
    await fill();
    answers.push(lost, lost, lost, saved, saved);
    await review();
    await press("Record this payment");
    expect(mounted.container.textContent).toContain("may or may not have been saved");
    expect(router.refresh).toHaveBeenCalled();
    await click(mounted.container.querySelector('.confirm-dialog button[aria-label="Cancel"]')!);
    await review();
    await press("Record this payment");
    expect(sent[1]!.idempotencyKey).toBe(sent[0]!.idempotencyKey);
    // Closing the whole dialog and typing the same payment again is still the same payment.
    await click(mounted.container.querySelector('.confirm-dialog button[aria-label="Cancel"]')!);
    await click(dialog().querySelector('button[aria-label="Close dialog"]')!);
    await fill();
    await review();
    await press("Record this payment");
    expect(sent[2]!.idempotencyKey).toBe(sent[0]!.idempotencyKey);
    await click(mounted.container.querySelector('.confirm-dialog button[aria-label="Cancel"]')!);
    await typeInto(box("split-amount"), "31.00");
    await review();
    await press("Record this payment");
    expect(sent[3]!.idempotencyKey).not.toBe(sent[0]!.idempotencyKey);
    await fill("31.00");
    await review();
    await press("Record this payment");
    expect(sent[4]!.idempotencyKey).not.toBe(sent[3]!.idempotencyKey);
  });

  it("says a replay recorded nothing new, then uses a new key for a second payment", async () => {
    mounted = await mount(view());
    await fill();
    answers.push(() => Promise.resolve(new Response(JSON.stringify({ splitPayments: [], replayedAt: "2027-01-01T12:00:00.000Z" }), { status: 200 })), saved);
    await review();
    await press("Record this payment");
    expect(mounted.container.textContent).toContain("Nothing new was recorded");
    expect(mounted.container.textContent).not.toContain("Payment of $30.00 recorded.");
    await fill();
    await review();
    await press("Record this payment");
    expect(sent[1]!.idempotencyKey).not.toBe(sent[0]!.idempotencyKey);
  });

  it("treats a server error and a success without the list as unknown, keeping the key", async () => {
    mounted = await mount(view());
    await fill();
    answers.push(
      () => Promise.resolve(new Response(JSON.stringify({ message: "Unable to record the payment." }), { status: 500 })),
      () => Promise.resolve(new Response(JSON.stringify({ splitPayments: null, replayedAt: null }), { status: 201 })),
    );
    await review();
    await press("Record this payment");
    expect(mounted.container.textContent).toContain("may or may not have been saved");
    await press("Record this payment");
    expect(mounted.container.textContent).toContain("may or may not have been saved");
    expect(sent[1]!.idempotencyKey).toBe(sent[0]!.idempotencyKey);
  });

  it("refuses part of a cent instead of rounding it", async () => {
    mounted = await mount(view());
    await fill("10.555");
    await review();
    expect(box("split-amount").getAttribute("aria-invalid")).toBe("true");
    expect(dialog().textContent).toContain("Use dollars and cents");
    expect(sent).toHaveLength(0);
  });

  it("keeps a chosen share when the page refreshes under the dialog, and says the balance changed", async () => {
    mounted = await mount(view());
    await fill();
    await mounted.root.render(view([candidates[1]!]));
    await flush();
    expect(picks()).toHaveLength(2);
    expect(box("split-share-reg_1").value).toBe("10.00");
    expect(dialog().textContent).toContain("balance has changed to");
    expect(dialog().textContent).toContain("Unallocated: $0.00");
  });
});
