// @vitest-environment jsdom
import { unitLabel } from "@/components/lodging-map-room-panel";
import { readFileSync } from "node:fs";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { choose, click, flush, mount, submitForm, type Mounted } from "./helpers/dom-render";

// #779 slice 3: the Sunnydale Academy floor plan. The layout names only template keys and leaves nothing out; the view
// rebuilds from the Assignments view; each room is a real button with a status word; the panel has the same place and
// move controls as the picture map.
vi.mock("next/navigation", () => ({ usePathname: () => "/more/lodging/map", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams() }));

import { LodgingFloorPlan } from "@/components/lodging-floor-plan";
import type { AssignmentWorkspaceView, OccupantCard, PersonCard, UnitCard, UnitStatusWord } from "@/modules/lodging/assignment-view";
import { floorPlanUnitKeys, sunnydaleFloorPlanLayout } from "@/modules/lodging/map-layout";
import { buildFloorPlanView } from "@/modules/lodging/map-model";
import { sunnydaleTemplate } from "@/modules/lodging/templates/sunnydale";

const nights = ["2027-06-15", "2027-06-16"];
const templateUnits = sunnydaleTemplate.buildings.flatMap((building) => building.units.map((unitSeed) => ({ building, unitSeed })));

const card = (key: string, name: string, status: UnitStatusWord = "AVAILABLE", extra: Partial<UnitCard> = {}): UnitCard => ({
  eventUnitId: `id-${key}`, key, name, kind: "ROOM", isArea: false, floor: 1, groundLevel: true, bathroom: "SHARED", specialUse: false, category: null,
  beds: "2 twin", status, capacity: 2, nightStatuses: [], nightCapacities: [], nightOccupied: [], holdReasons: [], unavailableReason: null, extraBedding: false, occupants: [], ...extra,
}) as UnitCard;

const occupant = (extra: Partial<OccupantCard> = {}): OccupantCard => ({
  assignmentId: "a1", occupantKey: "p1", occupantId: "att1", kind: "ATTENDEE", name: "Pat Sample", registrationCode: "REG-1", firstNight: nights[0]!, lastNight: nights[1]!, people: 1, colorIndex: 0, inactive: false, ...extra,
});

const person = (key: string, name: string, extra: Partial<PersonCard> = {}): PersonCard => ({
  occupantKey: key, occupantId: `id-${key}`, kind: "ATTENDEE", name, registrationId: `r-${key}`, registrationCode: `CODE-${key}`, registrationStatus: "CONFIRMED", active: true, colorIndex: 1, people: 1,
  category: null, roomCount: 1, bringsExtraBedding: false, asksForLodging: true, wantedFirstNight: nights[0]!, wantedLastNight: nights[1]!, wantedNights: 2, placements: [], uncoveredNights: 2, waitlistStatus: null, householdKeys: [], ...extra,
}) as PersonCard;

/** The whole Sunnydale template as an Assignments view, with a few rooms changed. */
function templateView(statuses: Record<string, UnitStatusWord> = {}, people: PersonCard[] = [], occupants: Record<string, OccupantCard[]> = {}): AssignmentWorkspaceView {
  const buildings = sunnydaleTemplate.buildings.map((building) => ({
    key: building.key,
    name: building.name,
    floors: [{ floor: null, label: "All", units: building.units.map((seed) => card(seed.key, seed.name, statuses[seed.key] ?? (seed.assignable === false ? "NOT_ASSIGNABLE" : "AVAILABLE"), { occupants: occupants[seed.key] ?? [] })) }],
  }));
  return { eventId: "evt_1", propertyName: "Sunnydale Academy", nights, canSeeSensitive: false, buildings, people } as unknown as AssignmentWorkspaceView;
}

describe("the Sunnydale floor plan layout (#779)", () => {
  const keys = floorPlanUnitKeys(sunnydaleFloorPlanLayout);
  const templateKeys = templateUnits.map(({ unitSeed }) => unitSeed.key);

  it("belongs to the Sunnydale template and names buildings and tabs the template has", () => {
    expect(sunnydaleFloorPlanLayout.propertyKey).toBe(sunnydaleTemplate.key);
    const buildingKeys = sunnydaleTemplate.buildings.map((building) => building.key);
    for (const building of sunnydaleFloorPlanLayout.buildings) expect(buildingKeys).toContain(building.key);
    expect(buildingKeys).toContain(sunnydaleFloorPlanLayout.rv.key);
    expect(buildingKeys).toContain(sunnydaleFloorPlanLayout.tents.key);
  });
  it("carries the campus picture from the Camp Meeting 2026 book, with pins only for buildings and areas the plan has", () => {
    const picture = sunnydaleFloorPlanLayout.picture!;
    expect(() => readFileSync(`public${picture.image.src}`)).not.toThrow();
    const tabKeys = [...sunnydaleFloorPlanLayout.buildings.map((building) => building.key), sunnydaleFloorPlanLayout.rv.key, sunnydaleFloorPlanLayout.tents.key];
    for (const key of Object.keys(picture.pins)) expect(tabKeys).toContain(key);
    for (const point of Object.values(picture.pins)) {
      if (point) { expect(point.x).toBeGreaterThan(10); expect(point.x).toBeLessThan(90); expect(point.y).toBeGreaterThan(0); expect(point.y).toBeLessThan(100); }
    }
    // The conference center is building 19 on the picture (Caleb, December 21, 2026).
    expect(picture.pins["conference-center"]).not.toBeNull();
    expect(Object.entries(picture.pins).filter(([, point]) => point).map(([key]) => key).sort()).toEqual(["boys-dorm", "conference-center", "girls-dorm", "rv-sites", "tent-areas"]);
  });
  it("names only keys that are in the template, each at most once", () => {
    for (const key of keys) expect(templateKeys, key).toContain(key);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("puts every template unit in the plan exactly once, with the rest under Other places", () => {
    const plan = buildFloorPlanView(templateView(), sunnydaleFloorPlanLayout);
    const shown = plan.tabs.flatMap((tab) => {
      if (tab.body.kind === "HALLS") return tab.body.floors.flatMap((floor) => floor.halls.flatMap((hall) => [...hall.left, ...hall.right]));
      if (tab.body.kind === "RV") return [...tab.body.top, ...tab.body.left, ...tab.body.right];
      if (tab.body.kind === "AREAS") return tab.body.units;
      return tab.body.groups.flatMap((group) => group.units);
    }).map((unit) => unit.key);
    expect([...shown].sort()).toEqual([...templateKeys].sort());
    const other = plan.tabs.find((tab) => tab.key === "other-places");
    expect(other?.body.kind === "OTHER" ? other.body.groups.flatMap((group) => group.units.map((unit) => unit.key)).sort() : []).toEqual(["boys-301", "boys-305", "rv-cafeteria", "rv-conference-center"]);
  });
  it("draws the RV sites in the double L: 12 down to 1 across the top, 13 and 14 left, 15 and 16 right", () => {
    expect(sunnydaleFloorPlanLayout.rv.top).toEqual(Array.from({ length: 12 }, (_, index) => `rv-${12 - index}`));
    expect(sunnydaleFloorPlanLayout.rv.left).toEqual(["rv-13", "rv-14"]);
    expect(sunnydaleFloorPlanLayout.rv.right).toEqual(["rv-15", "rv-16"]);
  });
  it("gives the Girls Dorm two halls on floors 2 and 3 and the others one", () => {
    const halls = (building: string) => sunnydaleFloorPlanLayout.buildings.find((entry) => entry.key === building)!.floors.map((floor) => floor.halls.map((hall) => hall.label));
    expect(halls("girls-dorm")).toEqual([["Main hall"], ["Hall A", "Hall B"], ["Hall A", "Hall B"]]);
    expect(halls("boys-dorm")).toEqual([["Main hall"], ["Main hall"], ["Main hall"]]);
  });
  it("shows a room that is in the view but not the layout under Other places, and skips a layout key the view lacks", () => {
    const view = templateView();
    view.buildings[0]!.floors[0]!.units.push(card("boys-999", "999"));
    view.buildings[0]!.floors[0]!.units = view.buildings[0]!.floors[0]!.units.filter((unit) => unit.key !== "boys-101");
    const plan = buildFloorPlanView(view, sunnydaleFloorPlanLayout);
    const other = plan.tabs.find((tab) => tab.key === "other-places")!;
    expect(other.units.map((unit) => unit.key)).toContain("boys-999");
    expect(plan.tabs[0]!.units.map((unit) => unit.key)).not.toContain("boys-101");
  });
});

describe("the floor plan view (#779)", () => {
  it("counts available rooms and status words across every unit, with the storage rooms counted as rooms", () => {
    const plan = buildFloorPlanView(templateView({ "boys-102": "FULL", "boys-103": "HELD" }), sunnydaleFloorPlanLayout);
    expect(plan.statusCounts.FULL).toBe(1);
    expect(plan.statusCounts.HELD).toBe(1);
    expect(plan.statusCounts.NOT_ASSIGNABLE).toBe(0);
    expect(plan.totalRooms).toBe(templateUnits.length);
    expect(plan.availableRooms).toBe(templateUnits.length - 2);
  });
});

describe("LodgingFloorPlan (#779)", () => {
  let mounted: Mounted | null = null;
  afterEach(async () => { await mounted?.unmount(); mounted = null; vi.unstubAllGlobals(); });

  const placedPat = person("p1", "Pat Sample", { placements: [{ assignmentId: "a1", unitId: "id-boys-101", bucketId: null, label: "101", firstNight: nights[0]!, lastNight: nights[1]!, people: 1 }], uncoveredNights: 0 });
  const view = () => templateView({ "boys-101": "PARTIAL", "boys-102": "HELD" }, [placedPat, person("p2", "Sam Sample")], { "boys-101": [occupant()] });
  const open = async (fetchMock = vi.fn()) => {
    vi.stubGlobal("fetch", fetchMock);
    mounted = await mount(createElement(LodgingFloorPlan, { plan: buildFloorPlanView(view(), sunnydaleFloorPlanLayout), eventId: "evt_1" }));
    return mounted.container;
  };
  const room = (container: HTMLElement, unit: string) => container.querySelector<HTMLButtonElement>(`button[data-unit="id-${unit}"]`)!;
  const byText = (container: HTMLElement, text: string) => [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text) as HTMLButtonElement;

  it("starts on the Boys Dorm 1st floor with a button per room, each with its name and a status word, on both sides of the hallway", async () => {
    const container = await open();
    const left = container.querySelector('ul[aria-label="Main hall, left side"]')!;
    const right = container.querySelector('ul[aria-label="Main hall, right side"]')!;
    expect([...left.querySelectorAll("button")].map((button) => button.querySelector("span")!.textContent)).toEqual(["101", "103", "105", "106", "120"]);
    expect([...right.querySelectorAll("button")].map((button) => button.querySelector("span")!.textContent)).toEqual(["102", "104", "107", "121", "122", "123"]);
    const cell101 = left.querySelector("button")!;
    expect(cell101.textContent).toMatch(/^101Partly filled/);
    // The card names who is in the room and how full it is.
    expect(cell101.textContent).toContain("Pat Sample");
    expect(cell101.getAttribute("data-status")).toBe("PARTIAL");
    expect(right.querySelector("button")!.textContent).toMatch(/^102Held/);
    expect(container.textContent).toContain("Hallway");
    expect(container.querySelector("strong")!.textContent).toMatch(/^\d+ available$/);
    expect(container.querySelector('ul[aria-label="Room status key"]')!.textContent).toContain("Not assignable: 0");
  });

  it("draws a pin on the campus picture for each pinned building, and choosing a pin opens that building", async () => {
    const container = await open();
    const pins = [...container.querySelectorAll("button[data-status][aria-label]")].filter((button) => button.closest("figure"));
    expect(pins.map((pin) => pin.querySelector("span")!.textContent)).toEqual(["Boys Dorm", "Girls Dorm", "Conference center", "RV sites", "Tent areas"]);
    expect(pins[0]!.getAttribute("aria-label")).toMatch(/^Boys Dorm .*: .*available$/);
    expect(pins[0]!.getAttribute("aria-pressed")).toBe("true");
    expect(pins[1]!.getAttribute("aria-pressed")).toBe("false");
    expect(container.querySelector("figure img")!.getAttribute("alt")).toContain("Sunnydale");
    await click(pins[1] as HTMLElement);
    expect(container.querySelector("h2")!.textContent).toBe("Girls Dorm, 1st floor");
    expect(pins[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(pins[0]!.getAttribute("aria-pressed")).toBe("false");
    // Choosing a building in the list marks its pin too, and the status word is in every pin as text.
    await click([...container.querySelectorAll("button")].find((button) => !button.closest("figure") && button.textContent?.startsWith("RV sites"))!);
    expect(pins[3]!.getAttribute("aria-pressed")).toBe("true");
    for (const pin of pins) expect(pin.textContent).toMatch(/(Open|Part|Full|Over|Held|Off|None)/);
  });

  it("switches building and floor, and shows the two Girls Dorm halls", async () => {
    const container = await open();
    await click([...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Girls Dorm"))!);
    await click(byText(container, "2nd floor"));
    expect(container.querySelector("h2")!.textContent).toBe("Girls Dorm, 2nd floor");
    expect(container.querySelector('ul[aria-label="Hall A, left side"]')).not.toBeNull();
    expect(container.querySelector('ul[aria-label="Hall B, right side"]')!.querySelectorAll("button").length).toBe(7);
  });

  it("shows the RV sites across the top with 12 first, and the other places", async () => {
    const container = await open();
    await click([...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("RV sites"))!);
    const top = [...container.querySelector('ul[aria-label="RV sites across the top"]')!.querySelectorAll("button")].map((button) => button.querySelector("span")!.textContent);
    expect(top[0]).toBe("RV site 12");
    expect(top[11]).toBe("RV site 1");
    await click([...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Other places"))!);
    expect(container.textContent).toContain("RV site by the cafeteria");
    expect(container.textContent).toContain("Boys Dorm");
  });

  it("opens a room in the panel with place and move controls, and none to place in a held room", async () => {
    const container = await open();
    await click(room(container, "boys-101"));
    const panel = container.querySelector('section[aria-label="Selected room"]')!;
    expect(panel.querySelector("h3")!.textContent).toBe("Boys Dorm 101");
    expect(byText(container, "Place a guest in Boys Dorm 101")).toBeTruthy();
    expect(byText(container, "Move Pat Sample to another room")).toBeTruthy();
    await click(room(container, "boys-102"));
    expect(byText(container, "Place a guest in Boys Dorm 102")).toBeUndefined();
    expect(panel.textContent).toContain("Held");
  });

  it("finds a guest from any building or floor, opens their room and marks it", async () => {
    const container = await open();
    await click([...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("RV sites"))!);
    const box = container.querySelector<HTMLInputElement>('[role="search"] input')!;
    await act(async () => { box.focus(); });
    await click([...container.querySelectorAll("button")].find((button) => button.textContent?.startsWith("Show Boys Dorm, 101"))!);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    expect(container.querySelector("h2")!.textContent).toBe("Boys Dorm, 1st floor");
    const cell = container.querySelector<HTMLButtonElement>('button[data-unit="id-boys-101"]')!;
    expect(cell.getAttribute("data-found")).toBe("true");
    expect(cell.getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(cell);
    expect(container.querySelector('section[aria-label="Selected room"]')!.textContent).toContain("Found: Pat Sample");
    expect(container.querySelector('figure button[data-found="true"]')!.textContent).toContain("Boys Dorm");
    expect(container.querySelector('[role="search"]')!.textContent).toContain("Pat Sample is in Boys Dorm, 101");
    expect(cell.textContent).toContain("the guest you searched for is here");
    // Choosing another room by hand drops the mark.
    await click(room(container, "boys-102"));
    expect(container.querySelector("[data-found]")).toBeNull();
  });

  it("previews a building from its pin on focus and closes the preview on Escape", async () => {
    const container = await open();
    const pin = [...container.querySelectorAll<HTMLButtonElement>("figure button")].find((button) => button.textContent?.startsWith("Boys Dorm"))!;
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => { pin.focus(); });
    const tip = container.querySelector('[role="tooltip"]')!;
    expect(tip.textContent).toContain("1 partly filled");
    expect(tip.textContent).toContain("1 held");
    expect(pin.getAttribute("aria-describedby")).toBe(tip.id);
    // Escape works wherever focus is, as when the card was opened by hovering.
    await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(container.querySelector('[role="tooltip"]')).toBeNull();
  });

  it("sends the Assignments place request and rebuilds the plan from the reply", async () => {
    const after = templateView({ "boys-101": "PARTIAL", "boys-102": "HELD", "boys-103": "FULL" }, [placedPat], {});
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ result: {}, workspace: after }) }));
    const container = await open(fetchMock);
    await click(room(container, "boys-103"));
    await click(byText(container, "Place a guest in Boys Dorm 103"));
    const select = container.querySelector<HTMLSelectElement>("#place-id-boys-103")!;
    await choose(select, "p2");
    await submitForm(select.closest("form")!);
    await flush();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, { method: string; body: string }];
    expect(url).toBe("/api/events/evt_1/lodging/assignments");
    expect(JSON.parse(init.body).placements[0]).toMatchObject({ occupant: { kind: "ATTENDEE", id: "id-p2" }, place: { kind: "UNIT", eventUnitId: "id-boys-103" }, mode: "ASSIGN" });
    expect(container.querySelector('section [role="status"]')!.textContent).toBe("Sam Sample placed in Boys Dorm 103.");
    expect(room(container, "boys-103").textContent).toMatch(/^103Full/);
  });
});

describe("floor plan guards (#779)", () => {
  it("keeps styles in a CSS module with 44px cells and no visually hidden class", () => {
    const css = readFileSync("components/lodging-floor-plan.module.css", "utf8");
    expect(css).not.toMatch(/clip:\s*rect|visually-?hidden/i);
    expect(css).toContain("min-height: 44px");
    expect(css).not.toMatch(/:hover/);
  });
  it("uses the shared room panel and writes nothing itself", () => {
    const source = readFileSync("components/lodging-floor-plan.tsx", "utf8");
    expect(source).toContain('from "@/components/lodging-map-room-panel"');
    expect(source).not.toMatch(/\bfetch\(|callLodging\(/);
  });
});

describe("unitLabel", () => {
  const unit = (id: string, name: string) => ({ eventUnitId: id, name }) as never;
  const groups = [
    { key: "boys", name: "Boys Dorm", units: [unit("b103", "103"), unit("b301", "301")] },
    { key: "girls", name: "Girls Dorm", units: [unit("g103", "103"), unit("g301", "301")] },
    { key: "heritage", name: "Wildlife Inn", units: [unit("w1", "Moose")] },
  ];
  it("adds the building only when another building has a room of the same name", () => {
    expect(unitLabel(groups, groups[0]!.units[0]!)).toBe("Boys Dorm 103");
    expect(unitLabel(groups, groups[1]!.units[1]!)).toBe("Girls Dorm 301");
    expect(unitLabel(groups, groups[2]!.units[0]!)).toBe("Moose");
  });
});
