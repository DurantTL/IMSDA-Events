// @vitest-environment jsdom
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {}, refresh: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/more/camp-store",
}));

import { CampStoreWorkspace } from "@/components/camp-store-workspace";
import { buttonByText, choose, click, flush, mount, submitForm, typeInto, type Mounted } from "./helpers/dom-render";

/** Rule B7 for the camp store forms (#94): a linked summary at the top and each problem on its field. Synthetic values only. */

let mounted: Mounted | null = null;
afterEach(async () => { await mounted?.unmount(); mounted = null; vi.unstubAllGlobals(); });

const item = { id: "item-1", name: "Synthetic mug", category: "Souvenirs", priceCents: 850, taxable: false, sku: null, lowStockLevel: null, isArchived: false, onHand: 2, fromMerchandise: false };

async function open(button: string) {
  mounted = await mount(createElement(CampStoreWorkspace, { eventId: "event-1", initial: { items: [item], choices: [] } }));
  await click(buttonByText(mounted.container, button));
  await flush(50);
  return document.querySelector("form")!;
}

const links = () => [...document.querySelectorAll<HTMLAnchorElement>(".form-error-summary li a")].map((link) => link.getAttribute("href"));
const field = (id: string) => document.querySelector<HTMLInputElement>(`#${id}`)!;

describe("camp store form errors", () => {
  it("lists each item problem at the top and on its field, and sends nothing", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const form = await open("Add item");
    await typeInto(field("camp-item-price"), "abc");
    await typeInto(field("camp-item-low"), "-1");
    await submitForm(form);
    expect(links()).toEqual(["#camp-item-name", "#camp-item-category", "#camp-item-price", "#camp-item-low"]);
    expect(document.activeElement).toBe(document.querySelector(".form-error-summary"));
    for (const id of ["camp-item-name", "camp-item-category", "camp-item-price", "camp-item-low"]) {
      expect(field(id).getAttribute("aria-invalid")).toBe("true");
      expect(document.getElementById(`${id}-error`)!.textContent).not.toBe("");
    }
    expect(fetchMock).not.toHaveBeenCalled();
    await typeInto(field("camp-item-name"), "Synthetic cup");
    expect(links()).toHaveLength(3);
    expect(field("camp-item-name").getAttribute("aria-invalid")).toBeNull();
  });

  it("asks for the quantity and the adjustment reason, and puts the server's count refusal on the quantity", async () => {
    const refusal = "Only 2 on hand, so that cannot be taken off.";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "NOT_ENOUGH_STOCK", message: refusal }), { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const form = await open("Record stock");
    const select = form.querySelector("select")!;
    await choose(select, "ADJUSTMENT");
    await submitForm(form);
    expect(links()).toEqual(["#camp-stock-quantity", "#camp-stock-reason"]);
    expect(fetchMock).not.toHaveBeenCalled();
    await typeInto(field("camp-stock-quantity"), "-5");
    await typeInto(field("camp-stock-reason"), "Miscount");
    await submitForm(form);
    await flush(0);
    expect(links()).toEqual(["#camp-stock-quantity"]);
    expect(field("camp-stock-quantity").getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById("camp-stock-quantity-error")!.textContent).toBe(refusal);
  });
});
