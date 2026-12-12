// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/account/clubs/club-1/ledger",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import { ClubLedger } from "@/components/club-ledger";
import type { ClubLedgerPageView } from "@/modules/club-ledger/repository";
import type { LedgerEntryView } from "@/modules/club-ledger/domain";
import { flush, mount, type Mounted } from "./helpers/dom-render";

/**
 * Receipt buttons on the club ledger (#1693): Replace is not offered on a voided line or on a line whose receipts are no
 * longer kept (Attach is not either); while a replacement uploads only Replace says "Replacing…" and Remove is off.
 * Synthetic data only; the clock is pinned.
 */

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentNode; } });
  HTMLElement.prototype.getClientRects = function getClientRects() { return [{}] as unknown as DOMRectList; };
});

const line = (over: Partial<LedgerEntryView> & { id: string; description: string }): LedgerEntryView => ({
  kind: "EXPENSE", amountCents: 2500, occurredOn: "2026-10-05", category: "Supplies", counterparty: null,
  voidedAt: null, voidReason: null, createdAt: new Date("2026-10-05T00:00:00Z"),
  signedCents: -2500, runningBalanceCents: 7500, isVoided: false,
  ...over,
});
const withReceipt = { receiptFileName: "r.png", receiptContentType: "image/png" };
const view = (entries: LedgerEntryView[]): ClubLedgerPageView => ({
  year: 2026, years: [2026], openingBalanceCents: 0, summary: { incomeCents: 0, expenseCents: 0, balanceCents: 0 },
  closingBalanceCents: 0, entries, today: "2026-11-12", receiptExpiry: true,
});
const buttonsOf = (description: string) => {
  const item = [...document.querySelectorAll("li")].find((li) => li.querySelector("h3")?.textContent === description)!;
  return [...item.querySelectorAll("button")] as HTMLButtonElement[];
};
const named = (description: string, label: string) => buttonsOf(description).find((button) => button.textContent?.trim().startsWith(label));

let mounted: Mounted | null = null;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T18:00:00Z"));
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("which receipt buttons are offered", () => {
  it("offers Replace and Remove on a live line, and only Remove on a voided one", async () => {
    mounted = await mount(createElement(ClubLedger, {
      organizationId: "club-1",
      view: view([
        line({ id: "l-1", description: "Live line", ...withReceipt }),
        line({ id: "l-2", description: "Voided line", isVoided: true, voidedAt: new Date("2026-10-07T00:00:00Z"), voidReason: "Duplicate", ...withReceipt }),
      ]),
    }));
    expect(named("Live line", "Replace receipt")).toBeTruthy();
    expect(named("Live line", "Remove receipt")).toBeTruthy();
    expect(named("Voided line", "Replace receipt")).toBeUndefined();
    expect(named("Voided line", "Remove receipt")).toBeTruthy();
  });

  it("offers no Attach or Replace once the line's year is past its keep time, but keeps Remove", async () => {
    mounted = await mount(createElement(ClubLedger, {
      organizationId: "club-1",
      view: view([
        line({ id: "l-1", description: "Old no receipt", occurredOn: "2025-03-01" }),
        line({ id: "l-2", description: "Old with receipt", occurredOn: "2025-03-02", ...withReceipt }),
        line({ id: "l-3", description: "Current no receipt" }),
      ]),
    }));
    expect(named("Old no receipt", "Attach receipt")).toBeUndefined();
    expect(named("Old with receipt", "Replace receipt")).toBeUndefined();
    expect(named("Old with receipt", "Remove receipt")).toBeTruthy();
    expect(named("Current no receipt", "Attach receipt")).toBeTruthy();
  });
});

describe("with automatic expiry off (the default)", () => {
  it("still offers Attach and Replace on an old line and shows no keep-time note", async () => {
    mounted = await mount(createElement(ClubLedger, {
      organizationId: "club-1",
      view: { ...view([
        line({ id: "l-1", description: "Old no receipt", occurredOn: "2025-03-01" }),
        line({ id: "l-2", description: "Old with receipt", occurredOn: "2025-03-02", ...withReceipt }),
      ]), receiptExpiry: false },
    }));
    expect(named("Old no receipt", "Attach receipt")).toBeTruthy();
    expect(named("Old with receipt", "Replace receipt")).toBeTruthy();
    expect(document.body.textContent).not.toContain("and then deleted");
  });
});

describe("while a replacement uploads", () => {
  it("labels only Replace as busy and turns Remove off", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));
    mounted = await mount(createElement(ClubLedger, { organizationId: "club-1", view: view([line({ id: "l-1", description: "Live line", ...withReceipt })]) }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new Uint8Array([1, 2, 3])], "new.png", { type: "image/png" });
    Object.defineProperty(input, "files", { configurable: true, value: [file] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
    await flush(20);
    expect(named("Live line", "Replacing…")).toBeTruthy();
    expect(named("Live line", "Replacing…")!.disabled).toBe(true);
    expect(named("Live line", "Remove receipt")!.disabled).toBe(true);
    expect(buttonsOf("Live line").some((button) => button.textContent?.includes("Removing"))).toBe(false);
  });
});
