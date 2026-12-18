import type { AssignmentWorkspaceView, PersonCard, UnitCard, UnitStatusWord } from "@/modules/lodging/assignment-view";
import type { CampusMapLayout, MapPoint } from "@/modules/lodging/map-layout";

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
  layout: CampusMapLayout;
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
export function buildCampusMapView(view: AssignmentWorkspaceView, layout: CampusMapLayout): CampusMapView {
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

export const unitStatusLabels: Record<UnitStatusWord, string> = {
  AVAILABLE: "Available",
  PARTIAL: "Partly filled",
  FULL: "Full",
  OVER: "Over capacity",
  HELD: "Held",
  UNAVAILABLE: "Unavailable",
  NOT_ASSIGNABLE: "Not assignable",
};
