// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EventWebsiteHeaderBar } from "@/components/event-website-header-bar";
import { click, mount, type Mounted } from "./helpers/dom-render";

/** The event website header's "More" menu in a DOM (#2322). jsdom has no layout, so widths are stood in. Synthetic data. */

const links = ["Schedule", "Lodging", "Meals"].map((label) => ({ label, href: `/${label.toLowerCase()}`, external: false }));
let mounted: Mounted;

/** Every menu item and the More button are 100px wide, in a menu of `room` pixels. */
async function render(room: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(room);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 100 } as DOMRect);
  mounted = await mount(createElement(EventWebsiteHeaderBar, {
    eventName: "Public Retreat", logo: undefined, links, register: null, help: null, account: null, homeHref: "#main-content",
  }));
}
const more = () => mounted.container.querySelector<HTMLButtonElement>("li[data-more] button")!;
const rowHidden = () => [...mounted.container.querySelectorAll<HTMLLIElement>("li[data-item]")].map((item) => item.hidden);
const menuLinks = () => [...mounted.container.querySelectorAll("li[data-more] ul a")].map((link) => link.textContent);

afterEach(async () => {
  await mounted?.unmount();
  vi.restoreAllMocks();
});

describe("event website header More menu", () => {
  it("shows every link and no More button when they fit", async () => {
    await render(400);
    expect(rowHidden()).toEqual([false, false, false]);
    expect(more().parentElement!.hidden).toBe(true);
  });

  it("moves the links that do not fit into More, which opens and closes with Escape", async () => {
    await render(250);
    expect(rowHidden()).toEqual([false, true, true]);
    expect(more().textContent).toContain("More");
    expect(menuLinks()).toEqual(["Lodging", "Meals"]);
    expect(more().getAttribute("aria-expanded")).toBe("false");
    await click(more());
    expect(more().getAttribute("aria-expanded")).toBe("true");
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(more().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(more());
  });

  it("calls the button Menu when no link fits, even with no room at all", async () => {
    await render(0);
    expect(rowHidden()).toEqual([true, true, true]);
    expect(more().textContent).toContain("Menu");
    expect(menuLinks()).toEqual(["Schedule", "Lodging", "Meals"]);
  });
});
