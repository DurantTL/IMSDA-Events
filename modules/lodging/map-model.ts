import type { AssignmentWorkspaceView, PersonCard, UnitCard, UnitStatusWord } from "@/modules/lodging/assignment-view";
import { floorPlanUnitKeys, type FloorPlanLayout, type PictureMapLayout, type MapPoint } from "@/modules/lodging/map-layout";

/** What one building looks like on the map, rolled up from the statuses of its rooms for the selected event (#779). */
export type BuildingMapStatus = "AVAILABLE" | "PARTLY_FULL" | "FULL" | "HELD" | "UNAVAILABLE";

export const buildingStatusLabels: Record<BuildingMapStatus, string> = {
  AVAILABLE: "Available",
  PARTLY_FULL: "Partly full",
  FULL: "Full",
  HELD: "Held",
  UNAVAILABLE: "Unavailable",
};

/** Short mark shown inside the pin, so status never relies on colour alone. */
export const buildingStatusMarks: Record<BuildingMapStatus, string> = { AVAILABLE: "Open", PARTLY_FULL: "Part", FULL: "Full", HELD: "Held", UNAVAILABLE: "Off" };

/**
 * Roll a building's rooms up to one status. Rooms that are not assignable (storage, retired) are left out. Nothing left:
 * unavailable. Every room held or unavailable: held when any is held, else unavailable. Otherwise, among the rooms
 * that can take people: all full (or over) is full, all untouched is available, anything else is partly full.
 * Held and unavailable rooms beside open ones do not make a building "partly full"; the panel lists them.
 */
export function rollUpBuildingStatus(units: ReadonlyArray<Pick<UnitCard, "status">>): BuildingMapStatus {
  const counted = units.filter((unit) => unit.status !== "NOT_ASSIGNABLE");
  if (counted.length === 0) return "UNAVAILABLE";
  const open = counted.filter((unit) => unit.status !== "HELD" && unit.status !== "UNAVAILABLE");
  if (open.length === 0) return counted.some((unit) => unit.status === "HELD") ? "HELD" : "UNAVAILABLE";
  if (open.every((unit) => unit.status === "FULL" || unit.status === "OVER")) return "FULL";
  if (open.every((unit) => unit.status === "AVAILABLE")) return "AVAILABLE";
  return "PARTLY_FULL";
}

export type MapBuilding = {
  key: string;
  name: string;
  status: BuildingMapStatus;
  /** Percent over the image, or null when the building has no known spot (listed beside the map only). */
  point: MapPoint | null;
  units: UnitCard[];
  counts: { rooms: number; available: number; placed: number };
};

export type CampusMapView = {
  propertyName: string;
  layout: PictureMapLayout;
  nights: string[];
  canSeeSensitive: boolean;
  buildings: MapBuilding[];
  /** The people list from the Assignments view, as it gives it (sensitive flags only when `canSeeSensitive`), for placing and moving from the panel. */
  people: PersonCard[];
  /** Rooms that are free on every night of the event, out of the rooms that take guests. */
  availableRooms: number;
  totalRooms: number;
};

/** Pure: lay a property's assignment view over its map. Every building in the view appears, placed or not. */
export function buildCampusMapView(view: AssignmentWorkspaceView, layout: PictureMapLayout): CampusMapView {
  const buildings: MapBuilding[] = view.buildings.map((building) => {
    const units = building.floors.flatMap((floor) => floor.units);
    const assignable = units.filter((unit) => unit.status !== "NOT_ASSIGNABLE");
    return {
      key: building.key,
      name: building.name,
      status: rollUpBuildingStatus(units),
      point: layout.buildings[building.key] ?? null,
      units,
      counts: {
        rooms: assignable.length,
        available: assignable.filter((unit) => unit.status === "AVAILABLE").length,
        placed: units.reduce((total, unit) => total + unit.occupants.length, 0),
      },
    };
  });
  return {
    propertyName: view.propertyName,
    layout,
    nights: view.nights,
    canSeeSensitive: view.canSeeSensitive,
    buildings,
    people: view.people,
    availableRooms: buildings.reduce((total, building) => total + building.counts.available, 0),
    totalRooms: buildings.reduce((total, building) => total + building.counts.rooms, 0),
  };
}

/** The rooms of one tab on a floor plan: where a hall's rooms sit either side of its corridor, an RV double L, or a plain list. */
export type FloorPlanBody =
  | { kind: "HALLS"; floors: Array<{ floor: number; label: string; halls: Array<{ label: string; left: UnitCard[]; right: UnitCard[] }> }> }
  | { kind: "RV"; top: UnitCard[]; left: UnitCard[]; right: UnitCard[] }
  | { kind: "AREAS"; units: UnitCard[] }
  | { kind: "OTHER"; groups: Array<{ name: string; units: UnitCard[] }> };

export type FloorPlanTab = {
  key: string;
  name: string;
  status: BuildingMapStatus;
  units: UnitCard[];
  counts: { rooms: number; available: number; placed: number };
  body: FloorPlanBody;
};

export type FloorPlanView = {
  propertyName: string;
  layout: FloorPlanLayout;
  nights: string[];
  canSeeSensitive: boolean;
  tabs: FloorPlanTab[];
  /** Every building of the assignment view, for the move list (the same rooms Assignments lists). */
  groups: Array<{ key: string; name: string; units: UnitCard[] }>;
  people: PersonCard[];
  availableRooms: number;
  totalRooms: number;
  /** How many rooms and areas are in each status word, for the key. */
  statusCounts: Record<UnitStatusWord, number>;
};

const unitCounts = (units: UnitCard[]) => {
  const assignable = units.filter((unit) => unit.status !== "NOT_ASSIGNABLE");
  return { rooms: assignable.length, available: assignable.filter((unit) => unit.status === "AVAILABLE").length, placed: units.reduce((total, unit) => total + unit.occupants.length, 0) };
};

/**
 * Pure: lay a property's assignment view over its floor plan. Every unit of the view appears exactly once: where the
 * layout names it, or else under an "Other places" tab. A key the layout names that the view does not have is skipped.
 */
export function buildFloorPlanView(view: AssignmentWorkspaceView, layout: FloorPlanLayout): FloorPlanView {
  const all = view.buildings.flatMap((building) => building.floors.flatMap((floor) => floor.units));
  const byKey = new Map(all.map((unit) => [unit.key, unit] as const));
  const pick = (keys: readonly string[]) => keys.flatMap((key) => { const unit = byKey.get(key); return unit ? [unit] : []; });
  const tab = (key: string, name: string, body: FloorPlanBody, units: UnitCard[]): FloorPlanTab => ({ key, name, status: rollUpBuildingStatus(units), units, counts: unitCounts(units), body });

  const tabs: FloorPlanTab[] = layout.buildings.map((building) => {
    const floors = building.floors.map((floor) => ({ floor: floor.floor, label: floor.label, halls: floor.halls.map((hall) => ({ label: hall.label, left: pick(hall.left), right: pick(hall.right) })) }));
    return tab(building.key, building.name, { kind: "HALLS", floors }, floors.flatMap((floor) => floor.halls.flatMap((hall) => [...hall.left, ...hall.right])));
  });
  const rv = { top: pick(layout.rv.top), left: pick(layout.rv.left), right: pick(layout.rv.right) };
  tabs.push(tab(layout.rv.key, layout.rv.name, { kind: "RV", ...rv }, [...rv.top, ...rv.left, ...rv.right]));
  const tents = pick(layout.tents.units);
  tabs.push(tab(layout.tents.key, layout.tents.name, { kind: "AREAS", units: tents }, tents));

  const named = new Set(floorPlanUnitKeys(layout));
  const groups = view.buildings
    .map((building) => ({ name: building.name, units: building.floors.flatMap((floor) => floor.units).filter((unit) => !named.has(unit.key)) }))
    .filter((group) => group.units.length > 0);
  if (groups.length > 0) tabs.push(tab("other-places", "Other places", { kind: "OTHER", groups }, groups.flatMap((group) => group.units)));

  const statusCounts = { AVAILABLE: 0, PARTIAL: 0, FULL: 0, OVER: 0, HELD: 0, UNAVAILABLE: 0, NOT_ASSIGNABLE: 0 } satisfies Record<UnitStatusWord, number>;
  for (const unit of all) statusCounts[unit.status] += 1;
  const totals = unitCounts(all);
  return {
    propertyName: view.propertyName,
    layout,
    nights: view.nights,
    canSeeSensitive: view.canSeeSensitive,
    tabs,
    groups: view.buildings.map((building) => ({ key: building.key, name: building.name, units: building.floors.flatMap((floor) => floor.units) })),
    people: view.people,
    availableRooms: totals.available,
    totalRooms: totals.rooms,
    statusCounts,
  };
}

export const unitStatusLabels: Record<UnitStatusWord, string> = {
  AVAILABLE: "Available",
  PARTIAL: "Partly filled",
  FULL: "Full",
  OVER: "Over capacity",
  HELD: "Held",
  UNAVAILABLE: "Unavailable",
  NOT_ASSIGNABLE: "Not assignable",
};
