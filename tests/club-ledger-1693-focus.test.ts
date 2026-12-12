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
import { click, flush, mount, submitForm, typeInto, buttonByText, type Mounted } from "./helpers/dom-render";

/**
 * Focus and announcements on the club ledger (#1693): after a void the line's heading has focus and a live region says so
 * (a second void is announced too); after saving an edit focus is back on that line's Edit button. Synthetic data only.
 */

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get() { return this.parentNode; } });
  HTMLElement.prototype.getClientRects = function getClientRects() { return [{}] as unknown as DOMRectList; };
});

const line = (id: string, description: string, voided = false): LedgerEntryView => ({
  id, kind: "EXPENSE", amountCents: 2500, occurredOn: "2026-10-05", category: "Supplies", description, counterparty: null,
  voidedAt: voided ? new Date("2026-10-07T00:00:00Z") : null, voidReason: voided ? "Duplicate" : null, createdAt: new Date("2026-10-05T00:00:00Z"),
  signedCents: voided ? 0 : -2500, runningBalanceCents: voided ? null : 7500, isVoided: voided,
});

const view = (entries: LedgerEntryView[]): ClubLedgerPageView => ({
  year: 2026, years: [2026], openingBalanceCents: 0, summary: { incomeCents: 10_000, expenseCents: 2_500, balanceCents: 7_500 },
  closingBalanceCents: 7_500, entries, today: "2026-11-12", receiptExpiry: true,
});

const element = (entries: LedgerEntryView[]) => createElement(ClubLedger, { organizationId: "club-1", view: view(entries) });
const status = () => document.querySelector('[role="status"]')!.textContent;
const rowButton = (description: string, label: string) => {
  const item = [...document.querySelectorAll("li")].find((li) => li.querySelector("h3")?.textContent === description)!;
  return [...item.querySelectorAll("button")].find((button) => button.textContent?.trim().startsWith(label)) as HTMLButtonElement;
};
const heading = (description: string) => [...document.querySelectorAll("h3")].find((h) => h.textContent === description) as HTMLElement;

let mounted: Mounted | null = null;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } })));
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  vi.unstubAllGlobals();
});

describe("after voiding a line", () => {
  it("moves focus to that line's heading and announces it politely", async () => {
    mounted = await mount(element([line("l-2", "Craft supplies"), line("l-1", "Fall dues")]));
    await click(rowButton("Craft supplies", "Void"));
    const reason = document.querySelector("textarea") as HTMLTextAreaElement;
    await typeInto(reason, "Entered twice");
    await click(buttonByText(document.body, "Void line"));
    // The list comes back from the server with the line voided.
    await act(async () => { mounted!.root.render(element([line("l-2", "Craft supplies", true), line("l-1", "Fall dues")])); });
    await flush(80);
    expect(document.activeElement).toBe(heading("Craft supplies"));
    expect(heading("Craft supplies").getAttribute("tabindex")).toBe("-1");
    expect(status()).toBe("Line voided: Craft supplies.");
    expect(document.querySelector('[role="status"]')!.getAttribute("aria-live")).toBe("polite");
    expect(fetch).toHaveBeenCalledWith("/api/attendee/clubs/club-1/ledger/l-2/void", expect.objectContaining({ method: "POST", body: JSON.stringify({ reason: "Entered twice" }) }));
  });

  it("announces a second void, clearing the region first", async () => {
    mounted = await mount(element([line("l-2", "Craft supplies"), line("l-1", "Fall dues")]));
    const voidOne = async (description: string, entries: LedgerEntryView[]) => {
      await click(rowButton(description, "Void"));
      await typeInto(document.querySelector("textarea") as HTMLTextAreaElement, "Entered twice");
      await click(buttonByText(document.body, "Void line"));
      await act(async () => { mounted!.root.render(element(entries)); });
      await flush(80);
    };
    await voidOne("Craft supplies", [line("l-2", "Craft supplies", true), line("l-1", "Fall dues")]);
    expect(status()).toBe("Line voided: Craft supplies.");
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(status() ?? ""));
    observer.observe(document.querySelector('[role="status"]')!, { childList: true, characterData: true, subtree: true });
    await voidOne("Fall dues", [line("l-2", "Craft supplies", true), line("l-1", "Fall dues", true)]);
    observer.disconnect();
    expect(seen).toContain("");
    expect(status()).toBe("Line voided: Fall dues.");
    expect(document.activeElement).toBe(heading("Fall dues"));
  });
});

describe("after saving an edit", () => {
  it("puts focus back on that line's Edit button", async () => {
    mounted = await mount(element([line("l-2", "Craft supplies")]));
    const edit = rowButton("Craft supplies", "Edit");
    await click(edit);
    const form = document.querySelector("li form") as HTMLFormElement;
    await submitForm(form);
    await flush(80);
    expect(document.querySelector("li form")).toBeNull(); // the editor closed
    expect(document.activeElement).toBe(rowButton("Craft supplies", "Edit"));
    expect(fetch).toHaveBeenCalledWith("/api/attendee/clubs/club-1/ledger/l-2", expect.objectContaining({ method: "PATCH" }));
  });
});

describe("the year filter", () => {
  it("keeps the form mounted when the year changes, so focus is not lost", async () => {
    mounted = await mount(element([]));
    const form = document.querySelector("form[action]") as HTMLFormElement;
    const select = document.getElementById("club-ledger-year") as HTMLSelectElement;
    select.focus();
    await act(async () => { mounted!.root.render(createElement(ClubLedger, { organizationId: "club-1", view: { ...view([]), year: 2025, years: [2026, 2025] } })); });
    expect(document.querySelector("form[action]")).toBe(form);
  });
});
