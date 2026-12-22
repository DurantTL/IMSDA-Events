// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoomMarksKey } from "@/components/lodging-map-glance";
import { LodgingMapFind } from "@/components/lodging-map-find";
import type { OccupantCard, PersonCard, UnitCard } from "@/modules/lodging/assignment-view";
import { buildFindEntries, filterFindEntries, foundLine, glance, glanceText, roomMarks, stillThere } from "@/modules/lodging/map-find";

// Find a guest, room icons and the rooms-at-a-glance counts on the staff Map views (#779).

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const occupant = (extra: Partial<OccupantCard> = {}): OccupantCard => ({
  assignmentId: "a1", occupantKey: "p1", occupantId: "o1", kind: "ATTENDEE", name: "Pat Sample", registrationCode: "REG-1", firstNight: "2027-06-15", lastNight: "2027-06-16", people: 1, colorIndex: 0, ...extra,
}) as OccupantCard;
const unit = (id: string, name: string, extra: Partial<UnitCard> = {}): UnitCard => ({
  eventUnitId: id, key: id, name, status: "AVAILABLE", nightOccupied: [], occupants: [], specialUse: null, ...extra,
}) as UnitCard;
const person = (key: string, name: string, extra: Partial<PersonCard> = {}): PersonCard => ({
  occupantKey: key, name, registrationCode: `CODE-${key}`, active: true, asksForLodging: true, placements: [], ...extra,
}) as PersonCard;
const placement = (unitId: string | null, label: string) => ({ assignmentId: `a-${label}`, unitId, bucketId: null, label, firstNight: "2027-06-15", lastNight: "2027-06-16", people: 1 });

const groups = [{ key: "boys", name: "Boys Dorm", units: [unit("u1", "101", { occupants: [occupant()] }), unit("u2", "102", { occupants: [occupant({ assignmentId: "a9", occupantKey: "gone", name: "Gone Guest", registrationCode: "REG-9" })] })] }];

describe("buildFindEntries (#779)", () => {
  const entries = buildFindEntries(groups, [
    person("p1", "Pat Sample", { placements: [placement("u1", "101")] }),
    person("p2", "Alex Sample"),
    person("p3", "Off Site", { placements: [placement(null, "Off-site")] }),
    person("p4", "Day Visitor", { asksForLodging: false }),
  ]);
  it("lists guests by name with their room, leaves out people with nothing to house, and keeps anyone still in a room", () => {
    expect(entries.map((entry) => entry.name)).toEqual(["Alex Sample", "Gone Guest", "Off Site", "Pat Sample"]);
    expect(entries.find((entry) => entry.name === "Pat Sample")!.places).toEqual([{ unitId: "u1", buildingKey: "boys", label: "Boys Dorm, 101", firstNight: "2027-06-15", lastNight: "2027-06-16" }]);
    expect(entries.find((entry) => entry.name === "Alex Sample")).toMatchObject({ places: [], elsewhere: null });
    expect(entries.find((entry) => entry.name === "Off Site")).toMatchObject({ places: [], elsewhere: "Off-site" });
    expect(entries.find((entry) => entry.name === "Gone Guest")!.places[0]!.label).toBe("Boys Dorm, 102");
  });
  it("narrows by any words from the name, code or room, and keeps the whole list for an empty search", () => {
    const names = (term: string) => filterFindEntries(entries, term).map((entry) => entry.name);
    expect(names("  ")).toHaveLength(4);
    expect(names("sample pat")).toEqual(["Pat Sample"]);
    expect(names("reg-9")).toEqual(["Gone Guest"]);
    expect(names("dorm 101")).toEqual(["Pat Sample"]);
    expect(names("nobody")).toEqual([]);
  });
});

describe("room icons and the rooms at a glance (#779)", () => {
  it("marks people, holds and over capacity, and shows the ground-floor icon only when the flag reached this viewer", () => {
    expect(roomMarks(unit("u1", "101"))).toEqual({ people: 0, marks: [] });
    expect(roomMarks(unit("u1", "101", { status: "HELD", specialUse: "NURSE" as never }))).toEqual({ people: 0, marks: ["HELD", "SPECIAL"] });
    expect(roomMarks(unit("u1", "101", { status: "OVER", nightOccupied: [2, 3], occupants: [occupant({ groundFloorNeeded: true })] }))).toEqual({ people: 3, marks: ["PEOPLE", "GROUND", "OVER"] });
    expect(roomMarks(unit("u1", "101", { nightOccupied: [1], occupants: [occupant()] })).marks).toEqual(["PEOPLE"]);
  });
  it("counts rooms by state and leaves out rooms that never take guests", () => {
    const parts = glance([{ status: "AVAILABLE" }, { status: "AVAILABLE" }, { status: "OVER" }, { status: "HELD" }, { status: "NOT_ASSIGNABLE" }]);
    expect(glanceText(parts)).toBe("2 open, 1 over capacity, 1 held");
    expect(glanceText(glance([{ status: "NOT_ASSIGNABLE" }]))).toBe("No rooms take guests");
  });
});

describe("the found mark (#779)", () => {
  it("stays only while the guest is still in that room", () => {
    const sought = { occupantKey: "p1", unitId: "u1" };
    expect(stillThere(groups, sought)).toEqual(sought);
    expect(foundLine(groups, sought)).toBe("Pat Sample is in Boys Dorm, 101");
    const moved = [{ key: "boys", name: "Boys Dorm", units: [unit("u1", "101"), unit("u2", "102", { occupants: [occupant()] })] }];
    expect(stillThere(moved, sought)).toBeNull();
    expect(foundLine(moved, stillThere(moved, sought))).toBeNull();
  });
  it("leaves the ground-floor icon out of the key for staff who may not see the flag", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(createElement(RoomMarksKey, { ground: false })));
    expect(container.textContent).toContain("People placed");
    expect(container.textContent).not.toContain("ground floor");
    act(() => root.unmount());
  });
});

describe("LodgingMapFind (#779)", () => {
  let root: Root | null = null;
  afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ""; });

  const many = buildFindEntries(groups, [person("p1", "Pat Sample", { placements: [placement("u1", "101")] }), ...Array.from({ length: 12 }, (_, index) => person(`x${index}`, `Extra ${String(index).padStart(2, "0")}`))]);

  function mount(onFind = vi.fn()) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(createElement(LodgingMapFind, { entries: many, onFind })));
    return { container, onFind, input: container.querySelector("input")! };
  }

  it("shows the list on focus before anything is typed, pages it, and closes on Escape", () => {
    const { container, input } = mount();
    expect(container.querySelector("ul")).toBeNull();
    act(() => input.focus());
    expect(container.querySelectorAll("li")).toHaveLength(8);
    expect(container.textContent).toContain("14 guests");
    const more = [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show more"))!;
    act(() => more.click());
    expect(container.querySelectorAll("li")).toHaveLength(14);
    act(() => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(container.querySelector("ul")).toBeNull();
  });
  it("moves focus to the first new guest after Show more, and closes on a click elsewhere but not inside", () => {
    const { container, input } = mount();
    act(() => input.focus());
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show more"))!.click());
    expect(document.activeElement).toBe(container.querySelectorAll("li")[8]);
    act(() => (container.querySelector("li span") as HTMLElement).click());
    expect(container.querySelector("ul")).not.toBeNull();
    act(() => document.body.click());
    expect(container.querySelector("ul")).toBeNull();
  });
  it("says why the list is empty when nobody has asked for lodging", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(createElement(LodgingMapFind, { entries: [], onFind: vi.fn() })));
    act(() => container.querySelector("input")!.focus());
    expect(container.textContent).toContain("No one has asked for lodging yet");
  });
  it("returns focus to the box when Escape closes the list from a result", () => {
    const { container, input } = mount();
    act(() => input.focus());
    // The placed guests sort onto the second page.
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show more"))!.click());
    const row = container.querySelector<HTMLElement>("li button")!;
    act(() => row.focus());
    act(() => { row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(document.activeElement).toBe(input);
    expect(container.querySelector("ul")).toBeNull();
  });
  it("hands the chosen room to the map and closes the list", () => {
    const { container, input, onFind } = mount();
    act(() => input.focus());
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show more"))!.click());
    act(() => [...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show Boys Dorm, 101"))!.click());
    expect(onFind).toHaveBeenCalledWith(expect.objectContaining({ name: "Pat Sample" }), expect.objectContaining({ unitId: "u1", buildingKey: "boys" }));
    expect(container.querySelector("ul")).toBeNull();
    expect(container.textContent).not.toContain("Not placed yet");
  });
});
