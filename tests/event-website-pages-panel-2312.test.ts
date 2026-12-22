// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** #2312: keyboard focus in the staff list of extra pages. Synthetic data; the server is a stand-in. */

const server = vi.hoisted(() => ({ submit: vi.fn() }));
vi.mock("@/lib/submit-json", () => ({ submitJson: server.submit, unavailableMessage: () => "Unavailable." }));

import { EventWebsitePagesPanel } from "@/components/event-website-pages-panel";
import type { EventWebsitePageRecord } from "@/modules/events/website-pages";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const start: EventWebsitePageRecord[] = [
  { id: "a", title: "Alpha", slug: "alpha", isPublished: false },
  { id: "b", title: "Bravo", slug: "bravo", isPublished: false },
  { id: "c", title: "Charlie", slug: "charlie", isPublished: false },
];
let pages = start;
let root: Root;

function Harness() {
  const [list, setList] = useState(pages);
  return createElement(EventWebsitePagesPanel, {
    eventId: "event-1", eventSlug: "synthetic", pages: list, websiteEnabled: true, onPagesChange: setList, onDirtyChange: () => undefined,
  });
}

const button = (name: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${name}"]`)!;
const byText = (text: string) => [...document.querySelectorAll("button")].find((element) => element.textContent?.trim() === text)!;
const focused = () => document.activeElement as HTMLElement;
/** A keyboard press: the control has focus, then activates. */
async function press(element: HTMLElement) {
  await act(async () => { element.focus(); element.click(); });
}
function type(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(async () => {
  pages = start;
  server.submit.mockReset().mockImplementation(async (path: string, body: { pageIds?: string[]; title?: string; isPublished?: boolean }, options: { method: string }) => {
    const id = path.split("/pages/")[1]!;
    if (body.pageIds) pages = body.pageIds.map((pageId) => pages.find((page) => page.id === pageId)!);
    else if (options.method === "DELETE") pages = pages.filter((page) => page.id !== id);
    else pages = pages.map((page) => (page.id === id ? { ...page, ...body } : page));
    return { ok: true, unavailable: false, body: { pages } };
  });
  const host = document.createElement("div");
  document.body.replaceChildren(host);
  root = createRoot(host);
  await act(async () => { root.render(createElement(Harness)); });
});
afterEach(() => { act(() => root.unmount()); });

describe("extra pages panel: focus", () => {
  it("goes to the title field on Rename and back to Rename on cancel and save", async () => {
    await press(button("Rename Bravo"));
    expect(focused().id).toBe("website-page-edit-title");
    await press(byText("Cancel"));
    expect(focused()).toBe(button("Rename Bravo"));
    await press(button("Rename Bravo"));
    type(focused() as HTMLInputElement, "Beta");
    await press(byText("Save title and address"));
    expect(focused()).toBe(button("Rename Beta"));
  });

  it("keeps typed changes when Rename is pressed on another page", async () => {
    await press(button("Rename Bravo"));
    type(focused() as HTMLInputElement, "Beta");
    await press(button("Rename Alpha"));
    expect(document.querySelector<HTMLInputElement>("#website-page-edit-title")!.value).toBe("Beta");
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("Bravo");
    expect(focused().id).toBe("website-page-edit-title");
  });

  it("stays on the control through Publish, without disabling it while busy", async () => {
    let finish = () => undefined as void;
    server.submit.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, unavailable: false, body: { pages: pages.map((page) => ({ ...page, isPublished: page.id === "a" })) } });
    }));
    await press(button("Publish Alpha"));
    const busy = button("Publish Alpha");
    expect(busy.disabled).toBe(false);
    expect(busy.getAttribute("aria-disabled")).toBe("true");
    await press(busy);
    expect(server.submit).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(focused()).toBe(button("Unpublish Alpha"));
  });

  it("follows a moved page, using the other arrow when it becomes first or last", async () => {
    await press(button("Move Charlie up"));
    expect(focused()).toBe(button("Move Charlie up"));
    await press(button("Move Charlie up"));
    expect(focused()).toBe(button("Move Charlie down"));
    await press(button("Move Charlie down"));
    expect(focused()).toBe(button("Move Charlie down"));
    await press(button("Move Charlie down"));
    expect(focused()).toBe(button("Move Charlie up"));
  });

  /** Holds the next save open; call the result to let the server answer. */
  function hold() {
    const respond = server.submit.getMockImplementation()!;
    let release = () => undefined as void;
    server.submit.mockImplementationOnce((...args: unknown[]) => new Promise((resolve) => {
      release = () => resolve(respond(...args));
    }));
    return () => act(async () => release());
  }

  it("leaves focus alone when it has moved on during a move or a rename save", async () => {
    let finish = hold();
    await press(button("Move Charlie up"));
    button("Rename Alpha").focus();
    await finish();
    expect(focused()).toBe(button("Rename Alpha"));

    await press(button("Rename Bravo"));
    type(focused() as HTMLInputElement, "Beta");
    finish = hold();
    await press(byText("Save title and address"));
    button("Publish Alpha").focus();
    await finish();
    expect(focused()).toBe(button("Publish Alpha"));
  });

  it("returns to Rename when focus is still in the form or has fallen to the page", async () => {
    await press(button("Rename Bravo"));
    let finish = hold();
    await press(byText("Save title and address"));
    document.querySelector<HTMLInputElement>("#website-page-edit-slug")!.focus();
    await finish();
    expect(focused()).toBe(button("Rename Bravo"));

    await press(button("Rename Bravo"));
    finish = hold();
    await press(byText("Save title and address"));
    focused().blur();
    await finish();
    expect(focused()).toBe(button("Rename Bravo"));
  });

  it("holds the fields still while saving, and does not open Remove or call it removing", async () => {
    const title = document.querySelector<HTMLInputElement>("#website-page-add-title")!;
    type(title, "Delta");
    const finish = hold();
    await press(byText("Add page"));
    expect(title.readOnly).toBe(true);
    expect(document.querySelector<HTMLInputElement>("#website-page-add-slug")!.readOnly).toBe(true);
    expect(button("Remove Bravo").getAttribute("aria-disabled")).toBe("true");
    await press(button("Remove Bravo"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Removing…");
    await finish();
    expect(title.readOnly).toBe(false);
  });

  it("goes to the panel heading after a confirmed Remove", async () => {
    await press(button("Remove Bravo"));
    await press(byText("Remove page"));
    expect(button("Remove Bravo")).toBeNull();
    expect(focused().id).toBe("event-pages-title");
  });
});
