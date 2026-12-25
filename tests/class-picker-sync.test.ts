// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClubClassPicker } from "@/components/club-class-picker";
import type { ClassSelectionWorkspace } from "@/modules/honors/enrollment-repository";
import { mergeClassPicks } from "@/modules/honors/class-picker-view";
import { mount, type Mounted } from "./helpers/dom-render";

/** The class picker takes in what the page reads again, and sends only what changed. Synthetic data only. */
const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
const panel = vi.hoisted(() => ({ onWorkspace: null as null | ((next: unknown) => void) }));
vi.mock("@/components/class-waitlist-panel", () => ({ ClassWaitlistPanel: (props: { onWorkspace: (next: unknown) => void }) => { panel.onWorkspace ??= props.onWorkspace; return null; } }));

const offering = (id: string, honorName: string) => ({ id, honorName, honorCode: id, span: "SINGLE_SESSION", sessionId: "s1", sessionOrder: 0, capacity: 5, minimumAge: null, perClubLimit: null, teacherName: "", location: "", isActive: true, seatsTaken: 0, clubSeatsTaken: 0 });
const person = (id: string, firstName: string) => ({ id, firstName, lastName: "Sample", attendeeType: "YOUTH", consumesSeat: true, ageOnEventDate: 12 });
const workspace = (people: ReturnType<typeof person>[], selections: Record<string, string[]>) => ({
  open: true, registrationClosesOn: null, locationRequired: false, location: null,
  sessions: [{ id: "s1", name: "Sabbath Morning", sortOrder: 1 }], attendees: people, selections,
  offerings: [offering("o1", "Basketry"), offering("o2", "Knots")],
}) as unknown as ClassSelectionWorkspace;

let mounted: Mounted;
afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); refresh.mockClear(); panel.onWorkspace = null; });

const open = () => mounted.container.querySelectorAll<HTMLInputElement>("input[role=combobox]");
/** Picks a class by name in the nth search box. */
async function pick(box: number, name: string) {
  await act(async () => { open()[box]!.focus(); });
  const list = mounted.container.querySelector(`[id="${open()[box]!.getAttribute("aria-controls")}"]`)!;
  const option = [...list.querySelectorAll<HTMLElement>("li[role=option]")].find((item) => item.textContent?.startsWith(name))!;
  await act(async () => { option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })); });
  await act(async () => { open()[box]!.blur(); });
}

describe("mergeClassPicks", () => {
  const next = (selections: Record<string, string[]>) => ({ attendees: [{ id: "a" }, { id: "b" }], offerings: [{ id: "o1" }, { id: "o2" }], selections });

  it("keeps an unsaved pick, takes saved picks for others and drops people who left", () => {
    const result = mergeClassPicks({}, { a: ["o1"], gone: ["o2"] }, next({ b: ["o2"] }));
    expect(result).toEqual({ selections: { a: ["o1"], b: ["o2"] }, replaced: [] });
  });

  it("shows the saved picks, and says who to choose again for, when they changed under an unsaved pick", () => {
    const result = mergeClassPicks({}, { a: ["o1"] }, next({ a: ["o2"] }));
    expect(result.selections.a).toEqual(["o2"]);
    expect(result.replaced).toEqual([{ attendeeId: "a", offeringIds: ["o1"] }]);
  });
});

describe("class picker", () => {
  let replace: (value: ClassSelectionWorkspace) => void;
  function Page({ first }: { first: ClassSelectionWorkspace }) {
    const [value, setValue] = useState(first);
    replace = setValue;
    return createElement(ClubClassPicker, { endpoint: "/classes", initialWorkspace: value });
  }
  const save = () => act(async () => { [...mounted.container.querySelectorAll("button")].find((item) => item.textContent?.includes("Save classes"))!.click(); });

  it("shows people added after it opened, and sends only the people whose picks changed", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ workspace: workspace([person("a", "Alex")], {}) })));
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(Page, { first: workspace([person("a", "Alex")], {}) }));
    await act(async () => { replace(workspace([person("a", "Alex"), person("b", "Bo")], { b: ["o1"] })); });
    expect(mounted.container.textContent).toContain("Sample, Bo");
    await save();
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({ selections: {}, startedFrom: {} });
  });

  it("re-reads the page when the saved picks changed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "SELECTIONS_CHANGED", message: "Changed." }), { status: 409 })));
    mounted = await mount(createElement(Page, { first: workspace([person("a", "Alex")], {}) }));
    await save();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).toContain("Changed.");
  });

  it("shows one message, with who to choose again for, after a refused save", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "SELECTIONS_CHANGED", message: "Changed." }), { status: 409 })));
    mounted = await mount(createElement(Page, { first: workspace([person("a", "Alex")], {}) }));
    await pick(0, "Knots");
    await save();
    await act(async () => { replace(workspace([person("a", "Alex")], { a: ["o1"] })); });
    const alerts = [...mounted.container.querySelectorAll("[role=alert]")].map((item) => item.textContent);
    expect(alerts).toEqual([expect.stringMatching(/^Nothing was saved\. .*Choose again for: Alex Sample \(Knots\)\.$/)]);
  });

  it("sends the changed person with what they started from, and nobody else", async () => {
    const people = [person("a", "Alex"), person("b", "Bo"), person("c", "Cam")];
    const saved = workspace(people, { a: ["o1"], b: ["o1"], c: ["o2"] });
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ workspace: saved })));
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(Page, { first: saved }));
    await pick(0, "Knots");
    await pick(2, "No class");
    await save();
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual({
      selections: { a: ["o2"], c: [] },
      startedFrom: { a: ["o1"], c: ["o2"] },
    });
  });

  it("keeps a pick made while a waitlist request was running", async () => {
    const people = [person("a", "Alex")];
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ workspace: workspace(people, { a: ["o2"] }) })));
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(Page, { first: workspace(people, {}) }));
    const started = panel.onWorkspace!;
    await pick(0, "Knots");
    await act(async () => { started(workspace(people, {})); });
    await save();
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string).selections).toEqual({ a: ["o2"] });
  });
});
