// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HonorCombobox, type HonorComboboxOption } from "@/components/honor-combobox";
import { HonorMultiSelect } from "@/components/honor-multi-select";
import { mount, typeInto, flush, type Mounted } from "./helpers/dom-render";

// #2112: the honor picker's name ranking and its "Requirements mention" group. Synthetic honors only.
const OPTIONS: HonorComboboxOption[] = [
  { id: "knots", name: "Knots" },
  { id: "birds", name: "Birds" },
  { id: "stars", name: "Stars" },
];

function Harness({ noun }: { noun?: string }) {
  const [value, setValue] = useState("");
  return createElement(HonorCombobox, { label: "Honor", noun, onChange: setValue, options: OPTIONS, value });
}

let mounted: Mounted;
let fetchMock: ReturnType<typeof vi.fn>;
const input = () => mounted.container.querySelector<HTMLInputElement>("input[role=combobox]")!;
const items = () => [...mounted.container.querySelectorAll<HTMLElement>("li[role=option]")];
const texts = () => items().map((item) => item.textContent);
const status = () => mounted.container.querySelector("[role=status]")!.textContent;
const reply = (matches: unknown[], init: { ok?: boolean; status?: number } = {}) =>
  fetchMock.mockResolvedValue({ ok: init.ok ?? true, status: init.status ?? 200, json: async () => ({ matches }) });
async function typeAndSettle(text: string) {
  await act(async () => { input().focus(); });
  await typeInto(input(), text);
  await flush(450);
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  await mounted?.unmount();
  vi.unstubAllGlobals();
});

describe("honor picker requirement matches (#2112)", () => {
  it("labels a similar name", async () => {
    reply([]);
    mounted = await mount(createElement(Harness));
    await typeAndSettle("knott");
    expect(texts()).toEqual(["Knots, similar name Similar name"]);
  });

  it("lists honors whose requirements match after the name matches, only those the picker offers, without duplicates", async () => {
    reply([
      { honorId: "knots", snippet: "Tie a bird knot." },
      { honorId: "birds", snippet: "Watch a bird feeder." },
      { honorId: "birds", snippet: "Duplicate line." },
      { honorId: "not-offered", snippet: "Must never show." },
    ]);
    mounted = await mount(createElement(Harness));
    await typeAndSettle("bird");
    expect(fetchMock).toHaveBeenCalledWith("/api/honors/requirement-search?q=bird", expect.anything());
    // "Birds" is a name match, so it is not repeated; "Knots" is added with its snippet.
    expect(texts()).toEqual(["Birds", "Knots, requirements: Tie a bird knot."]);
    expect(mounted.container.textContent).toContain("Requirements mention “bird”");
    // The group sits inside the listbox and is named by its heading.
    const group = mounted.container.querySelector("[role=listbox] [role=group]")!;
    expect(group.querySelectorAll("[role=option]")).toHaveLength(1);
    expect(document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent).toBe("Requirements mention “bird”");
    expect(texts().join()).not.toContain("Must never show");
    expect(status()).toBe("2 honors match");
  });

  it("shows at most 8 requirement matches", async () => {
    const many = Array.from({ length: 12 }, (_, index) => ({ id: `h${index}`, name: `Zed ${index}` }));
    reply(many.map((honor) => ({ honorId: honor.id, snippet: "A bird line." })));
    const Big = () => createElement(HonorCombobox, { label: "Honor", onChange: vi.fn(), options: many, value: "" });
    mounted = await mount(createElement(Big));
    await typeAndSettle("bird");
    expect(items()).toHaveLength(8);
  });

  it("moves through the group with the arrow keys and chooses from it", async () => {
    reply([{ honorId: "stars", snippet: "Draw a bird in the stars." }]);
    mounted = await mount(createElement(Harness));
    await typeAndSettle("bird");
    expect(texts()).toEqual(["Birds", "Stars, requirements: Draw a bird in the stars."]);
    const key = (name: string) => act(async () => { input().dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
    await key("ArrowDown");
    expect(items()[1]!.getAttribute("aria-selected")).toBe("true");
    await key("Enter");
    expect(input().value).toBe("Stars");
  });

  it("keeps the name matches when the request fails or is refused", async () => {
    fetchMock.mockRejectedValue(new Error("offline"));
    mounted = await mount(createElement(Harness));
    await typeAndSettle("bird");
    expect(texts()).toEqual(["Birds"]);
    fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({}) });
    await typeAndSettle("knot");
    expect(texts()).toEqual(["Knots"]);
    const calls = fetchMock.mock.calls.length;
    await typeAndSettle("star");
    // After a refusal the picker stops asking.
    expect(fetchMock.mock.calls.length).toBe(calls);
    expect(texts()).toEqual(["Stars"]);
  });

  it("does not ask for anything that is not an honor, or for a too-short search", async () => {
    reply([{ honorId: "knots", snippet: "x" }]);
    mounted = await mount(createElement(Harness, { noun: "member" }));
    await typeAndSettle("bird");
    expect(fetchMock).not.toHaveBeenCalled();
    await mounted.unmount();
    mounted = await mount(createElement(Harness));
    await typeAndSettle("bi");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("ranks the multi-select by name and marks similar names", async () => {
    mounted = await mount(createElement(HonorMultiSelect, { onChange: vi.fn(), options: [{ id: "k", name: "Knots", code: "SAMPLE-K" }, { id: "b", name: "Birds", code: "SAMPLE-B" }], value: [] }));
    await typeInto(mounted.container.querySelector<HTMLInputElement>("input[type=search]")!, "knott");
    const rows = [...mounted.container.querySelectorAll("[data-testid=honor-multi-options] li")].map((row) => row.textContent);
    expect(rows).toEqual(["KnotsSAMPLE-KSimilar name"]);
  });
});
