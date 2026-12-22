// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push, refresh: nav.refresh, replace: vi.fn() }) }));

import { ClubUnitScoring } from "@/components/club-unit-scoring";
import type { ClubUnitScoringPage } from "@/modules/club-unit-scoring/repository";
import { choose, click, flush, mount, typeInto, type Mounted } from "./helpers/dom-render";

/** The unit scoring screen in a DOM (#494): the rankings table cards, the meeting picker's unsaved-changes guard, changed cells only, messages and focus, and the Units link. Synthetic data. */

const page: ClubUnitScoringPage = {
  clubYear: "2026-27",
  items: [{ id: "i1", name: "Attendance", points: 5 }, { id: "i2", name: "Brought Bible", points: 5 }],
  units: [{ id: "u1", name: "Alpha Eagles" }, { id: "u2", name: "Blue Hawks" }],
  meetings: [{ id: "n2", meetingDate: "2026-11-05", scored: true }, { id: "n1", meetingDate: "2026-10-29", scored: false }],
  selectedMeetingId: "n2",
  unitsOn: true,
  scores: { "u1:i1": 4 },
  maxPerMeeting: 10,
  rankings: [{ unitId: "u1", name: "Alpha Eagles", total: 4, meetings: 1, rank: 1 }, { unitId: "u2", name: "Blue Hawks", total: 0, meetings: 0, rank: 2 }],
};

let mounted: Mounted;
const render = async (value: ClubUnitScoringPage = page) => { mounted = await mount(createElement(ClubUnitScoring, { organizationId: "club-1", page: value })); };
const field = (id: string) => mounted.container.querySelector<HTMLInputElement>(`[id="${id}"]`)!;

beforeEach(() => {
  nav.push.mockReset();
  nav.refresh.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({}), { status: 200 })));
});
afterEach(async () => {
  await mounted?.unmount();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the rankings", () => {
  it("are a shared table-cards table whose cells carry their labels, with the unit as the card title", async () => {
    await render();
    const table = mounted.container.querySelector("table")!;
    expect(table.className).toContain("table-cards");
    const row = table.querySelector("tbody tr")!;
    expect(row.querySelector("th")?.textContent).toBe("Alpha Eagles");
    expect([...row.querySelectorAll("td")].map((cell) => cell.getAttribute("data-label"))).toEqual(["Rank", "Points", "Meetings scored"]);
    expect([...table.querySelectorAll("thead th")].map((cell) => cell.textContent)).toEqual(["Unit", "Rank", "Points", "Meetings scored"]);
  });

  it("say they count this club year only", async () => {
    await render();
    expect(mounted.container.textContent).toContain("only meetings in the 2026-27 club year");
  });
});

describe("the meeting picker", () => {
  const picker = () => field("scoring-meeting") as unknown as HTMLSelectElement;

  it("goes straight to the other meeting, without jumping to the top, when nothing is unsaved", async () => {
    await render();
    await choose(picker(), "n1");
    expect(nav.push).toHaveBeenCalledWith("/account/clubs/club-1/unit-scoring?meeting=n1", { scroll: false });
  });

  it("asks before dropping unsaved scores, and on cancel stays put on the same meeting with the typed score", async () => {
    await render();
    await typeInto(field("score-u2:i1"), "3");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await choose(picker(), "n1");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(nav.push).not.toHaveBeenCalled();
    expect(picker().value).toBe("n2");
    expect(field("score-u2:i1").value).toBe("3");
  });

  it("moves on once the person agrees to discard", async () => {
    await render();
    await typeInto(field("score-u2:i1"), "3");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await choose(picker(), "n1");
    await flush();
    expect(nav.push).toHaveBeenCalledWith("/account/clubs/club-1/unit-scoring?meeting=n1", { scroll: false });
  });
});

describe("saving scores", () => {
  it("sends only the cells that changed, a cleared cell as null", async () => {
    await render();
    await typeInto(field("score-u2:i2"), "2");
    await typeInto(field("score-u1:i1"), "");
    await click(mounted.container.querySelector("button[type=submit]")!);
    await flush();
    const call = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes("/meetings/n2"))!;
    expect(call[1]?.method).toBe("PUT");
    expect(JSON.parse(String(call[1]?.body))).toEqual({ scores: [{ unitId: "u1", itemId: "i1", points: null }, { unitId: "u2", itemId: "i2", points: 2 }] });
  });

  it("sends nothing when nothing changed", async () => {
    await render();
    await click(mounted.container.querySelector("button[type=submit]")!);
    await flush();
    expect(fetch).not.toHaveBeenCalled();
    expect(mounted.container.textContent).toContain("No changes to save.");
  });
});

describe("a refresh while the grid is open", () => {
  const rerender = async (value: ClubUnitScoringPage) => { await act(async () => { mounted.root.render(createElement(ClubUnitScoring, { organizationId: "club-1", page: value })); }); };

  it("keeps a score typed but not saved, and takes the new value for a box that was not touched", async () => {
    await render();
    await typeInto(field("score-u2:i1"), "3");
    // Someone else scored Alpha Eagles' Bible box, and an item was added elsewhere on the page: new props, no remount.
    await rerender({ ...page, scores: { "u1:i1": 4, "u1:i2": 5 }, items: [...page.items, { id: "i3", name: "Punctuality", points: 5 }] });
    expect(field("score-u2:i1").value).toBe("3");
    expect(field("score-u1:i2").value).toBe("5");
    expect(field("score-u1:i3")).not.toBeNull();
    // Still dirty: leaving the meeting still asks.
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await choose(field("scoring-meeting") as unknown as HTMLSelectElement, "n1");
    await flush();
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it("keeps the Saved message after the save's own refresh, and sends only the new cell on the next save", async () => {
    await render();
    await typeInto(field("score-u2:i2"), "2");
    await click(mounted.container.querySelector("button[type=submit]")!);
    await flush();
    expect(mounted.container.textContent).toContain("Saved");
    await rerender({ ...page, scores: { "u1:i1": 4, "u2:i2": 2 } });
    expect(mounted.container.textContent).toContain("Saved");
    expect(field("score-u2:i2").value).toBe("2");
    await typeInto(field("score-u1:i2"), "1");
    await click(mounted.container.querySelector("button[type=submit]")!);
    await flush();
    const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/meetings/n2"));
    expect(JSON.parse(String(calls[1]![1]?.body))).toEqual({ scores: [{ unitId: "u1", itemId: "i2", points: 1 }] });
  });

  it("puts focus back on the Save scores button after a save", async () => {
    await render();
    await typeInto(field("score-u2:i2"), "2");
    await click(mounted.container.querySelector("button[type=submit]")!);
    await flush(30);
    expect(document.activeElement?.id).toBe("score-save-button");
  });
});

describe("items: messages and focus", () => {
  it("clears an old Added message when the next item is added, and puts focus back on that form's button", async () => {
    await render({ ...page, items: [] });
    const add = [...mounted.container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add Attendance"))!;
    await click(add);
    await flush(80);
    expect(mounted.container.textContent).toContain("Added Attendance.");
    await typeInto(field("scoring-new-name"), "Neatness");
    const save = field("scoring-new-save") as unknown as HTMLElement;
    save.focus(); // a real click focuses the button, which is then disabled while saving
    await click(save);
    await flush(30);
    expect(mounted.container.textContent).not.toContain("Added Attendance.");
    expect(document.activeElement?.id).toBe("scoring-new-save");
  });

  it("says what was added after a suggestion, and moves focus to that message", async () => {
    vi.useFakeTimers();
    try {
      await render({ ...page, items: [] });
      const add = [...mounted.container.querySelectorAll("button")].find((button) => button.textContent?.includes("Add Attendance"))!;
      await click(add);
      await flush();
      vi.advanceTimersByTime(60);
      expect(mounted.container.textContent).toContain("Added Attendance.");
      expect(document.activeElement?.textContent).toContain("Added Attendance.");
      expect(nav.refresh).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("when there are no units", () => {
  const empty = { ...page, units: [], rankings: [], scores: {} };

  it("links to the Units page while Units is on", async () => {
    await render(empty);
    const links = [...mounted.container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links.filter((href) => href === "/account/clubs/club-1/units")).toHaveLength(2);
    expect(links).not.toContain("/account/clubs/club-1/club-info#club-optional-features");
  });

  it("links to the switch in Club settings, never the Units page that would 404, while Units is off", async () => {
    await render({ ...empty, unitsOn: false });
    const links = [...mounted.container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
    expect(links).not.toContain("/account/clubs/club-1/units");
    expect(links.filter((href) => href === "/account/clubs/club-1/club-info#club-optional-features")).toHaveLength(2);
  });
});
