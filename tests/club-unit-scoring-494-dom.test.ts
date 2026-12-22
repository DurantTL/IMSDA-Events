// @vitest-environment jsdom
import { createElement } from "react";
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

describe("items: messages and focus", () => {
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
