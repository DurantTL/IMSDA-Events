// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HonorCombobox, type HonorComboboxOption } from "@/components/honor-combobox";
import { HonorMultiSelect } from "@/components/honor-multi-select";
import { HonorLabels } from "@/components/honor-labels";
import { sortRows } from "@/lib/list-sort";
import {
  approvalGroup,
  approvalLabel,
  filterByApproval,
  filterByPatch,
  hasPatch,
  parseAuthorityWords,
  stockedFirst,
} from "@/modules/honors/honor-labels";
import { searchHonors } from "@/modules/honors/honor-search";
import { flush, mount, typeInto, type Mounted } from "./helpers/dom-render";

// #2134: approval labels, the stocked-first order, and the GC/NAD filters. Synthetic honors only.
const HONORS = [
  { id: "1", name: "Alpha Camping", approvalAuthority: "North American Division", catalogNumber: null },
  { id: "2", name: "Beta Camping", approvalAuthority: "General Conference", catalogNumber: "SYN-002" },
  { id: "3", name: "Camping Gamma", approvalAuthority: "South Pacific Division", catalogNumber: "SYN-003" },
  { id: "4", name: "Delta Birds", approvalAuthority: null, catalogNumber: "" },
  { id: "5", name: "Epsilon Birds", approvalAuthority: "North American Division", catalogNumber: "SYN-005" },
  { id: "6", name: "Zeta Camp", approvalAuthority: "General Conference", catalogNumber: null },
];
const ids = (list: ReadonlyArray<{ id: string }>) => list.map((honor) => honor.id);

describe("approval labels (#2134)", () => {
  it("maps the authority to a short label and a spoken name", () => {
    expect(approvalLabel("General Conference")).toEqual({ short: "GC", spoken: "Approved by the General Conference" });
    expect(approvalLabel("North American Division")).toEqual({ short: "NAD", spoken: "Approved by the North American Division" });
    expect(approvalLabel("South Pacific Division")).toEqual({ short: "SPD", spoken: "Approved by the South Pacific Division" });
    expect(approvalLabel("  general conference ")?.short).toBe("GC");
    expect(approvalLabel("NAD")?.short).toBe("NAD");
  });

  it("gives nothing when unset", () => {
    expect(approvalLabel(null)).toBeNull();
    expect(approvalLabel(undefined)).toBeNull();
    expect(approvalLabel("   ")).toBeNull();
  });

  it("groups authorities", () => {
    expect(["General Conference", "North American Division", "South Pacific Division", null, ""].map(approvalGroup)).toEqual(["GC", "NAD", "OTHER", "NONE", "NONE"]);
  });

  it("reads an empty catalog number as no patch and a missing one as unknown", () => {
    expect([hasPatch("SYN-1"), hasPatch(""), hasPatch("  "), hasPatch(null), hasPatch(undefined)]).toEqual([true, false, false, false, null]);
  });

  it("renders the label with a spelled-out name, and the optional note", async () => {
    const mounted = await mount(createElement(HonorLabels, { approvalAuthority: "General Conference", catalogNumber: "" }));
    expect(mounted.container.querySelector("[data-honor-approval=GC]")?.textContent).toBe("GC, approved by the General Conference");
    expect(mounted.container.querySelector("[aria-hidden=true]")?.textContent).toBe("GC");
    expect(mounted.container.textContent).toContain("Optional, no AdventSource patch");
    await mounted.unmount();
    const quiet = await mount(createElement(HonorLabels, { approvalAuthority: null, catalogNumber: "SYN-1" }));
    expect(quiet.container.innerHTML).toBe("");
    await quiet.unmount();
  });
});

describe("catalog filters (#2134)", () => {
  it("keeps everything on All and never mutates the input", () => {
    const copy = [...HONORS];
    expect(ids(filterByApproval(HONORS, "all"))).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(ids(filterByPatch(HONORS, "all"))).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(HONORS).toEqual(copy);
  });

  it("filters by approving authority", () => {
    expect(ids(filterByApproval(HONORS, "NAD"))).toEqual(["1", "5"]);
    expect(ids(filterByApproval(HONORS, "GC"))).toEqual(["2", "6"]);
    expect(ids(filterByApproval(HONORS, "OTHER"))).toEqual(["3"]);
    expect(ids(filterByApproval(HONORS, "NONE"))).toEqual(["4"]);
  });

  it("filters by AdventSource patch", () => {
    expect(ids(filterByPatch(HONORS, "has"))).toEqual(["2", "3", "5"]);
    expect(ids(filterByPatch(HONORS, "none"))).toEqual(["1", "4", "6"]);
  });

  it("combines with each other and with the search", () => {
    const both = filterByPatch(filterByApproval(HONORS, "GC"), "has");
    expect(ids(both)).toEqual(["2"]);
    expect(searchHonors(HONORS, "camp", { authorityWords: false }).map((match) => match.option.id)).toEqual(["3", "2", "1", "6"]);
    expect(searchHonors(filterByApproval(HONORS, "GC"), "camp", { authorityWords: false }).map((match) => match.option.id)).toEqual(["2", "6"]);
  });
});

describe("stocked-first order (#2134)", () => {
  it("puts stocked honors first and optional ones after, each group in its given order", () => {
    expect(ids(stockedFirst(HONORS))).toEqual(["2", "3", "5", "1", "4", "6"]);
  });

  it("keeps the order of a list that does not carry catalog numbers", () => {
    const plain: Array<{ name: string; catalogNumber?: string | null }> = [{ name: "B" }, { name: "A" }, { name: "C" }];
    expect(stockedFirst(plain)).toEqual(plain);
  });

  it("is the picker's full list for an empty search", () => {
    expect(searchHonors(HONORS, "").map((match) => match.option.id)).toEqual(["2", "3", "5", "1", "4", "6"]);
    expect(searchHonors(HONORS, "   ").every((match) => match.kind === "all")).toBe(true);
  });

  it("breaks ties inside a tier, and never lifts a worse tier over a better one", () => {
    // "camp" starts two names ("Camping Gamma" starts with it; "Zeta Camp" has it as a later word):
    // tiers first (starts: Camping Gamma, words: Alpha/Beta Camping, Zeta Camp), then stock inside each tier.
    const result = searchHonors(HONORS, "camp").map((match) => `${match.option.id}:${match.kind}`);
    expect(result).toEqual(["3:starts", "2:words", "1:words", "6:words"]);
    // The optional exact name stays above a stocked word match.
    const exact = [
      { name: "Camping", catalogNumber: null },
      { name: "Beta Camping", catalogNumber: "SYN-1" },
    ];
    expect(searchHonors(exact, "camping").map((match) => match.option.name)).toEqual(["Camping", "Beta Camping"]);
  });

  it("breaks ties between similar names by stock before name", () => {
    // "knotts" is one edit from "knots" (a similar name), and sorts by name inside that tier.
    const found = searchHonors(
      [{ name: "Zeta Knots", catalogNumber: null }, { name: "Alpha Knots", catalogNumber: null }, { name: "Mid Knots", catalogNumber: "SYN-1" }],
      "knotts",
    );
    expect(found.map((match) => `${match.option.name}:${match.kind}`)).toEqual(["Mid Knots:similar", "Alpha Knots:similar", "Zeta Knots:similar"]);
  });

  it("lets a column sort the user picks win", () => {
    const stocked = stockedFirst(HONORS);
    const byName = sortRows(stocked, "name", "asc", { name: (honor: (typeof HONORS)[number]) => honor.name });
    expect(ids(byName)).toEqual(["1", "2", "3", "4", "5", "6"]);
    const descending = sortRows(stocked, "name", "desc", { name: (honor: (typeof HONORS)[number]) => honor.name });
    expect(ids(descending)).toEqual(["6", "5", "4", "3", "2", "1"]);
  });
});

describe("picker word filter (#2134)", () => {
  it("reads GC and NAD as whole words, in any case", () => {
    expect(parseAuthorityWords("nad camping")).toEqual({ groups: new Set(["NAD"]), text: "camping" });
    expect(parseAuthorityWords("GC")).toEqual({ groups: new Set(["GC"]), text: "" });
    expect(parseAuthorityWords("Nadine gcc").groups.size).toBe(0);
  });

  it("narrows to the authority and is not matched against names", () => {
    expect(searchHonors(HONORS, "nad").map((match) => match.option.id)).toEqual(["5", "1"]);
    expect(searchHonors(HONORS, "GC").map((match) => match.option.id)).toEqual(["2", "6"]);
    expect(searchHonors(HONORS, "gc camp").map((match) => `${match.option.id}:${match.kind}`)).toEqual(["2:words", "6:words"]);
    expect(searchHonors(HONORS, "camp nad").map((match) => match.option.id)).toEqual(["1"]);
  });

  it("leaves lists without an authority alone, so a name that starts with those letters still matches", () => {
    const plain = [{ name: "Gc Study" }, { name: "Birds" }];
    expect(searchHonors(plain, "gc").map((match) => match.option.name)).toEqual(["Gc Study"]);
  });
});

describe("picker tags (#2134)", () => {
  let mounted: Mounted;
  beforeEach(() => { vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ matches: [] }) })); });
  afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); });
  const input = () => mounted.container.querySelector<HTMLInputElement>("input[role=combobox]")!;
  const items = () => [...mounted.container.querySelectorAll<HTMLElement>("li[role=option]")].map((item) => item.textContent);

  function Harness() {
    const [value, setValue] = useState("");
    const options: HonorComboboxOption[] = HONORS.map(({ id, name, approvalAuthority, catalogNumber }) => ({ id, name, approvalAuthority, catalogNumber }));
    return createElement(HonorCombobox, { label: "Honor", onChange: setValue, options, value });
  }

  it("lists stocked honors first, tags each, and notes the optional ones", async () => {
    mounted = await mount(createElement(Harness));
    await act(async () => { input().focus(); });
    const list = items();
    expect(list.map((text) => text?.slice(0, 5))).toEqual(["Beta ", "Campi", "Epsil", "Alpha", "Delta", "Zeta "]);
    expect(list[0]).toContain("approved by the General Conference");
    expect(list[3]).toContain("Optional, no AdventSource patch");
    expect(list[4]).toBe("Delta Birds , Optional, no AdventSource patch");
  });

  it("filters by a typed GC", async () => {
    mounted = await mount(createElement(Harness));
    await act(async () => { input().focus(); });
    await typeInto(input(), "gc");
    await flush(450);
    expect(items().map((text) => text?.slice(0, 4))).toEqual(["Beta", "Zeta"]);
  });

  it("shows labels in the multi-select", async () => {
    mounted = await mount(createElement(HonorMultiSelect, { onChange: vi.fn(), options: HONORS.map((honor) => ({ ...honor, code: `S-${honor.id}` })), value: [] }));
    const rows = [...mounted.container.querySelectorAll("[data-testid=honor-multi-options] li")].map((row) => row.textContent ?? "");
    expect(rows[0]).toContain("Beta Camping");
    expect(rows[0]).toContain("approved by the General Conference");
    expect(rows[3]).toContain("Optional, no AdventSource patch");
  });
});
