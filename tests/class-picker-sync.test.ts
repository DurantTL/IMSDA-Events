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
vi.mock("@/components/class-waitlist-panel", () => ({ ClassWaitlistPanel: () => null }));

const offering = (id: string, honorName: string) => ({ id, honorName, honorCode: id, span: "SINGLE_SESSION", sessionId: "s1", sessionOrder: 0, capacity: 5, minimumAge: null, perClubLimit: null, teacherName: "", location: "", isActive: true, seatsTaken: 0, clubSeatsTaken: 0 });
const person = (id: string, firstName: string) => ({ id, firstName, lastName: "Sample", attendeeType: "YOUTH", consumesSeat: true, ageOnEventDate: 12 });
const workspace = (people: ReturnType<typeof person>[], selections: Record<string, string[]>) => ({
  open: true, registrationClosesOn: null, locationRequired: false, location: null,
  sessions: [{ id: "s1", name: "Sabbath Morning", sortOrder: 1 }], attendees: people, selections,
  offerings: [offering("o1", "Basketry"), offering("o2", "Knots")],
}) as unknown as ClassSelectionWorkspace;

let mounted: Mounted;
afterEach(async () => { await mounted?.unmount(); vi.unstubAllGlobals(); refresh.mockClear(); });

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
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ workspace: workspace([person("a", "Alex")], {}) })));
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(Page, { first: workspace([person("a", "Alex")], {}) }));
    await act(async () => { replace(workspace([person("a", "Alex"), person("b", "Bo")], { b: ["o1"] })); });
    expect(mounted.container.textContent).toContain("Sample, Bo");
    await save();
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).toEqual({ selections: {}, startedFrom: {} });
  });

  it("re-reads the page when the saved picks changed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "SELECTIONS_CHANGED", message: "Changed." }), { status: 409 })));
    mounted = await mount(createElement(Page, { first: workspace([person("a", "Alex")], {}) }));
    await save();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mounted.container.textContent).toContain("Changed.");
  });
});
