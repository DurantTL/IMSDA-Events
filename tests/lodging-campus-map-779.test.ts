import { readFileSync } from "node:fs";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #779: the staff campus map for lodging (slice 1, read only). Status roll-up, the layout covering every template building,
// the permission gate, a property with no map, and the rule that the map shows nothing the Assignments page does not.
const mocks = vi.hoisted(() => ({ permissions: [] as string[], result: { kind: "NO_MAP", propertyName: "Sunnydale Academy" } as unknown, calls: [] as unknown[] }));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ usePathname: () => "/more/lodging/map", useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/modules/events/selection", () => ({ resolveEventContext: async () => ({ event: { id: "evt_1", name: "Synthetic Event" }, permissions: mocks.permissions }) }));
vi.mock("@/modules/lodging/map-view", () => ({ getCampusMap: async (...args: unknown[]) => { mocks.calls.push(args); return mocks.result; } }));

import LodgingMapPage from "@/app/(workspace)/more/lodging/map/page";
import { LodgingCampusMap } from "@/components/lodging-campus-map";
import type { AssignmentWorkspaceView, OccupantCard, UnitCard, UnitStatusWord } from "@/modules/lodging/assignment-view";
import { campHeritageMapLayout, campusMapLayoutFor, sunnydaleFloorPlanLayout } from "@/modules/lodging/map-layout";
import { buildCampusMapView, rollUpBuildingStatus } from "@/modules/lodging/map-model";
import { campHeritageTemplate } from "@/modules/lodging/templates/camp-heritage";
import { sunnydaleTemplate } from "@/modules/lodging/templates/sunnydale";

const unit = (status: UnitStatusWord, extra: Partial<UnitCard> = {}): UnitCard => ({
  eventUnitId: `u_${Math.random()}`, key: "k", name: "Room", kind: "ROOM", isArea: false, floor: 1, groundLevel: true, bathroom: "SHARED", specialUse: false, category: null,
  beds: "1 queen", status, capacity: 2, nightStatuses: [], nightCapacities: [], nightOccupied: [], holdReasons: [], unavailableReason: null, extraBedding: false, occupants: [], ...extra,
}) as UnitCard;

const occupant = (extra: Partial<OccupantCard> = {}): OccupantCard => ({
  assignmentId: "a1", occupantKey: "o1", occupantId: "o1", kind: "ATTENDEE", name: "Pat Sample", registrationCode: "REG-1", firstNight: "2027-06-15", lastNight: "2027-06-16", people: 2, colorIndex: 0, inactive: false, ...extra,
});

const statuses = (...words: UnitStatusWord[]) => words.map((word) => ({ status: word }));

describe("rollUpBuildingStatus (#779)", () => {
  it("is available only when every room that takes guests is untouched", () => {
    expect(rollUpBuildingStatus(statuses("AVAILABLE", "AVAILABLE"))).toBe("AVAILABLE");
    expect(rollUpBuildingStatus(statuses("AVAILABLE", "HELD", "NOT_ASSIGNABLE"))).toBe("AVAILABLE");
  });
  it("is partly full when some are filled and some are not", () => {
    expect(rollUpBuildingStatus(statuses("AVAILABLE", "FULL"))).toBe("PARTLY_FULL");
    expect(rollUpBuildingStatus(statuses("PARTIAL", "AVAILABLE"))).toBe("PARTLY_FULL");
    expect(rollUpBuildingStatus(statuses("PARTIAL"))).toBe("PARTLY_FULL");
  });
  it("is full when every open room is full or over, whatever is held beside them", () => {
    expect(rollUpBuildingStatus(statuses("FULL", "OVER"))).toBe("FULL");
    expect(rollUpBuildingStatus(statuses("FULL", "HELD", "UNAVAILABLE"))).toBe("FULL");
  });
  it("is held when every room is held or unavailable and one is held, otherwise unavailable", () => {
    expect(rollUpBuildingStatus(statuses("HELD", "HELD"))).toBe("HELD");
    expect(rollUpBuildingStatus(statuses("HELD", "UNAVAILABLE"))).toBe("HELD");
    expect(rollUpBuildingStatus(statuses("UNAVAILABLE", "UNAVAILABLE"))).toBe("UNAVAILABLE");
    expect(rollUpBuildingStatus(statuses("NOT_ASSIGNABLE"))).toBe("UNAVAILABLE");
    expect(rollUpBuildingStatus([])).toBe("UNAVAILABLE");
  });
});

describe("campus map layout (#779)", () => {
  it("has a spot, or an explicit null, for every Camp Heritage template building and nothing else", () => {
    const templateKeys = campHeritageTemplate.buildings.map((building) => building.key).sort();
    expect(Object.keys(campHeritageMapLayout.buildings).sort()).toEqual(templateKeys);
    for (const point of Object.values(campHeritageMapLayout.buildings)) {
      if (point) { expect(point.x).toBeGreaterThan(0); expect(point.x).toBeLessThan(100); expect(point.y).toBeGreaterThan(0); expect(point.y).toBeLessThan(100); }
    }
    // Goldfinch and Whippoorwill sit inside Mountain Village (the Girls' Village), so there is no pin of their own.
    expect(Object.keys(campHeritageMapLayout.buildings)).not.toContain("other-cabins");
    expect(campHeritageTemplate.buildings.find((building) => building.key === "mountain-village")!.units.map((unit) => unit.key)).toEqual(expect.arrayContaining(["goldfinch", "whippoorwill"]));
  });
  it("serves an image that is committed to public/", () => {
    expect(campHeritageMapLayout.image.src).toBe("/lodging/camp-heritage-campus-map.webp");
    expect(() => readFileSync(`public${campHeritageMapLayout.image.src}`)).not.toThrow();
    expect(campHeritageMapLayout.image.alt.length).toBeGreaterThan(40);
  });
  it("finds Camp Heritage (a picture) and Sunnydale Academy (a floor plan), and no other property yet", () => {
    expect(campusMapLayoutFor("camp-heritage")).toBe(campHeritageMapLayout);
    expect(campHeritageMapLayout.kind).toBe("picture");
    expect(campusMapLayoutFor(sunnydaleTemplate.key)).toBe(sunnydaleFloorPlanLayout);
    expect(sunnydaleFloorPlanLayout.kind).toBe("floorPlan");
    expect(campusMapLayoutFor("not-a-property")).toBeNull();
  });
});

function view(buildings: AssignmentWorkspaceView["buildings"], canSeeSensitive = false): AssignmentWorkspaceView {
  return { eventId: "evt_1", propertyName: "Camp Heritage", nights: ["2027-06-15", "2027-06-16"], canSeeSensitive, buildings, people: [] } as unknown as AssignmentWorkspaceView;
}
const building = (key: string, name: string, units: UnitCard[]) => ({ key, name, floors: [{ floor: 1, label: "1st floor", units }] });

describe("buildCampusMapView (#779)", () => {
  it("keeps every building, places the ones the layout knows and leaves the rest unplaced, and counts available rooms", () => {
    const map = buildCampusMapView(view([
      building("wildlife-inn", "Wildlife Inn", [unit("AVAILABLE"), unit("FULL", { occupants: [occupant()] })]),
      building("mountain-village", "Mountain Village", [unit("AVAILABLE")]),
      building("not-in-layout", "Somewhere new", [unit("HELD")]),
    ]), campHeritageMapLayout);
    expect(map.buildings.map((entry) => [entry.key, entry.status, entry.point !== null])).toEqual([
      ["wildlife-inn", "PARTLY_FULL", true], ["mountain-village", "AVAILABLE", true], ["not-in-layout", "HELD", false],
    ]);
    expect(map.availableRooms).toBe(2);
    expect(map.totalRooms).toBe(4);
    expect(map.buildings[0]!.counts.placed).toBe(1);
  });
});

describe("LodgingCampusMap markup (#779)", () => {
  const map = buildCampusMapView(view([
    building("wildlife-inn", "Wildlife Inn", [unit("FULL", { name: "Moose", capacity: 4, holdReasons: ["Held for the nurse"], occupants: [occupant({ groundFloorNeeded: true })] })]),
    building("somewhere-new", "Somewhere new", [unit("AVAILABLE", { name: "Goldfinch" })]),
  ], true), campHeritageMapLayout);
  const markup = renderToStaticMarkup(createElement(LodgingCampusMap, { map, eventId: "evt 1" }));

  it("draws a real button per placed building with name and status in its label, and lists every building without the image", () => {
    expect(markup).toContain('aria-label="Wildlife Inn Full: Full, 0 of 1 room available"');
    expect(markup).toContain("<strong>1 available</strong>");
    expect((markup.match(/<button/g) ?? []).length).toBe(3);
    expect(markup).toContain("Somewhere new");
    expect(markup).toContain("Not shown on the picture");
    expect(markup).toContain('alt="Illustrated map of the Camp Heritage campus');
  });
  it("shows the status as a word in the pin and the list as well as a colour", () => {
    expect(markup).toContain(">Full</span>");
    expect(markup).toContain('data-status="FULL"');
  });
  it("starts with no building chosen and a polite live region for results", () => {
    expect(markup).toContain("Choose a building to see its rooms");
    expect(markup).not.toContain("looking only");
    expect(markup).toContain('role="status" aria-live="polite"');
  });
});

describe("the page (#779)", () => {
  beforeEach(() => { mocks.permissions = []; mocks.calls = []; mocks.result = { kind: "NO_MAP", propertyName: "Sunnydale Academy" }; });
  const search = { searchParams: Promise.resolve({ event: "evt_1" }) };
  const text = (node: ReactNode): string => {
    if (node === null || node === undefined || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(text).join("");
    return text((node as ReactElement<{ children?: ReactNode }>).props?.children);
  };

  it("is closed to staff without MANAGE_REGISTRATION and never loads the map for them", async () => {
    mocks.permissions = ["CONFIGURE_EVENT", "VIEW_SENSITIVE_DATA"];
    const page = await LodgingMapPage(search);
    expect(mocks.calls).toEqual([]);
    expect(JSON.stringify(page)).toContain("The lodging map is restricted");
  });
  it("says no map exists for a property with no layout", async () => {
    mocks.permissions = ["MANAGE_REGISTRATION"];
    const page = await LodgingMapPage(search);
    expect(text(page)).toContain("No map exists for Sunnydale Academy yet.");
  });
  it("asks for sensitive details only when the viewer holds VIEW_SENSITIVE_DATA, as Assignments does", async () => {
    mocks.permissions = ["MANAGE_REGISTRATION"];
    await LodgingMapPage(search);
    mocks.permissions = ["MANAGE_REGISTRATION", "VIEW_SENSITIVE_DATA"];
    await LodgingMapPage(search);
    expect(mocks.calls).toEqual([["evt_1", { canSeeSensitive: false }], ["evt_1", { canSeeSensitive: true }]]);
  });
});

describe("guards (#779)", () => {
  it("keeps styles in the CSS module and uses no visually hidden class", () => {
    const css = readFileSync("components/lodging-campus-map.module.css", "utf8");
    expect(css).not.toMatch(/clip:\s*rect|visually-?hidden/i);
    expect(css).toContain("min-height: 44px");
  });
  it("writes only through the Assignments endpoint, with the shared request builder", () => {
    const source = readFileSync("components/lodging-map-room-panel.tsx", "utf8");
    for (const file of ["components/lodging-campus-map.tsx", "components/lodging-floor-plan.tsx"]) {
      const view = readFileSync(file, "utf8");
      expect(view).not.toMatch(/\bfetch\(|callLodging\(/);
      expect(view).toContain("useRoomTools(");
    }
    expect(source).not.toMatch(/\bfetch\(/);
    expect([...source.matchAll(/callLodging\(([^,]+),/g)].map((match) => match[1])).toEqual(["`${base}/assignments`"]);
    expect(source).toContain("const base = `/api/events/${eventId}/lodging`");
    expect(source).toContain("placementFor(");
  });
});
