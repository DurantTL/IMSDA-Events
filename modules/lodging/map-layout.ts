/**
 * How a property is drawn on the staff Map page (#779). Code data, no migration. Two kinds:
 * - `picture`: where each building sits on a campus map image (Camp Heritage). The positions are the centre of each
 *   building as a percent of the image, worked out from pixel centres in the picture. Not to scale. A building with
 *   `null` has no known spot yet; it is listed beside the map only.
 * - `floorPlan`: a schematic of each building, floor by floor, with the rooms either side of each hallway (Sunnydale
 *   Academy). It holds only unit keys from the property's template; a unit the layout does not name is still shown,
 *   under "Other places", so nothing is hidden. It may also carry a campus picture with one pin per building, RV area or
 *   tent area (`pins`, keyed by the building's key); choosing a pin opens that building's floor plan.
 */
export type MapPoint = { x: number; y: number };

export type PictureMapLayout = {
  kind: "picture";
  /** The LodgingProperty key this layout belongs to (see `templates/`). */
  propertyKey: string;
  image: { src: string; width: number; height: number; alt: string };
  /** One entry for every building in the property's template: a point, or null when its place is not known yet. */
  buildings: Readonly<Record<string, MapPoint | null>>;
};

const imageWidth = 2000;
const imageHeight = 1552;
const spot = (x: number, y: number): MapPoint => ({ x: Math.round((x / imageWidth) * 10000) / 100, y: Math.round((y / imageHeight) * 10000) / 100 });

export const campHeritageMapLayout: PictureMapLayout = {
  kind: "picture",
  propertyKey: "camp-heritage",
  image: {
    src: "/lodging/camp-heritage-campus-map.webp",
    width: imageWidth,
    height: imageHeight,
    alt: "Illustrated map of the Camp Heritage campus, showing the lodging buildings, the RV sites along Camp Heritage Road, the trails and Heritage House. Not to scale.",
  },
  buildings: {
    "wildlife-inn": spot(1230, 650),
    // The pads run along Camp Heritage Road beside the "RV Sites" label. Every pin below sits where its pill covers no label of the picture and no other pin (checked against the picture at desktop width), usually in the trees beside its buildings.
    "rv-sites": spot(1530, 1400),
    "lakeview-lodge": spot(740, 470),
    "generals-quarters": spot(1350, 1160),
    "four-seasons-cabins": spot(1060, 250),
    "medicine-lodge": spot(1180, 980),
    "forest-village": spot(1660, 540),
    "mountain-village": spot(970, 1160),
    "shady-oak-campground": spot(1430, 1280),
  },
};

/** One hallway: the rooms on its left and on its right, in order from the entrance end. */
export type FloorPlanHall = { label: string; left: readonly string[]; right: readonly string[] };
export type FloorPlanFloor = { floor: number; label: string; halls: readonly FloorPlanHall[] };
export type FloorPlanBuilding = { key: string; name: string; floors: readonly FloorPlanFloor[] };

export type FloorPlanLayout = {
  kind: "floorPlan";
  propertyKey: string;
  /** Where the arrangement comes from, for the page note and the docs. */
  source: string;
  buildings: readonly FloorPlanBuilding[];
  /** An optional campus picture. Its pins are keyed by building key, `rv.key` or `tents.key`; a null pin has no known spot. */
  picture?: { image: PictureMapLayout["image"]; pins: Readonly<Record<string, MapPoint | null>> };
  /** RV sites in a double L: `top` runs across the top as drawn (left to right), then the left and right sides. */
  rv: { key: string; name: string; top: readonly string[]; left: readonly string[]; right: readonly string[] };
  /** Tent areas have no spots, so they are a short list. */
  tents: { key: string; name: string; units: readonly string[] };
};

/** Every unit key a floor plan names, in drawing order. A key named twice shows twice (a test rejects that). */
export function floorPlanUnitKeys(layout: FloorPlanLayout): string[] {
  return [
    ...layout.buildings.flatMap((building) => building.floors.flatMap((floor) => floor.halls.flatMap((hall) => [...hall.left, ...hall.right]))),
    ...layout.rv.top, ...layout.rv.left, ...layout.rv.right,
    ...layout.tents.units,
  ];
}

const boys = (...numbers: number[]) => numbers.map((number) => `boys-${number}`);
const girls = (...numbers: number[]) => numbers.map((number) => `girls-${number}`);
const rvSite = (...numbers: number[]) => numbers.map((number) => `rv-${number}`);
const floor = (number: number, label: string, ...halls: FloorPlanHall[]): FloorPlanFloor => ({ floor: number, label, halls });

/**
 * Sunnydale Academy, from the hall layout in the Camp Meeting 2026 housing tool (Caleb approved it on December 19, 2026).
 * Only the arrangement is taken from it, not its data. Boys 301 and 305 are in the template but not in that tool's
 * hallway lists, and the two RV sites by the conference center and the cafeteria are not in its RV layout: they show under
 * "Other places". Rooms are listed from the front of each hall; which end is the entrance is not recorded.
 */
export const sunnydaleFloorPlanLayout: FloorPlanLayout = {
  kind: "floorPlan",
  propertyKey: "sunnydale-academy",
  source: "the Camp Meeting 2026 housing tool",
  buildings: [
    {
      key: "boys-dorm",
      name: "Boys Dorm",
      floors: [
        floor(1, "1st floor", { label: "Main hall", left: boys(101, 103, 105, 106, 120), right: boys(102, 104, 107, 121, 122, 123) }),
        floor(2, "2nd floor", { label: "Main hall", left: boys(201, 203, 205, 207, 209, 211, 213), right: boys(202, 204, 210, 212, 214, 215, 216) }),
        floor(3, "3rd floor", { label: "Main hall", left: boys(302, 307, 309, 311, 313, 315), right: boys(303, 308, 310, 312, 314, 316) }),
      ],
    },
    {
      key: "girls-dorm",
      name: "Girls Dorm",
      floors: [
        floor(1, "1st floor", { label: "Main hall", left: girls(101, 103, 105, 107), right: girls(102, 104, 106, 108) }),
        floor(2, "2nd floor",
          { label: "Hall A", left: girls(201, 203, 205, 211, 214), right: girls(202, 204, 207, 213, 215) },
          { label: "Hall B", left: girls(217, 219, 221, 223, 225, 227), right: girls(216, 218, 220, 222, 224, 226, 228) }),
        floor(3, "3rd floor",
          { label: "Hall A", left: girls(301, 303, 305, 307, 311), right: girls(302, 304, 312) },
          { label: "Hall B", left: girls(313, 315, 317), right: girls(314, 316, 318) }),
      ],
    },
    {
      key: "conference-center",
      name: "Conference center",
      floors: [floor(1, "Rooms", { label: "Conference center rooms", left: ["cc-01", "cc-1a"], right: ["cc-02", "cc-1b"] })],
    },
  ],
  // The campus picture is the map in the Camp Meeting 2026 book (page 2), cropped. Pins are percents of that picture, at the
  // building's number on it, so a pin covers only its own label. Three tent groups are drawn on it; the pin sits on the one
  // beside the courts. The RV pin sits under the RV lot's marker so it stays inside the picture. The conference center is building 19 on the picture ("ABC"); its pin sits on the open grass just below it.
  picture: {
    image: {
      src: "/lodging/sunnydale-campus-map.webp",
      width: 1556,
      height: 2232,
      alt: "Map of the Sunnydale Adventist Academy campus from the Camp Meeting 2026 book: the church, Boys Dorm, Girls Dorm, cafeteria, auditorium, camping tents and the RV parking lot. North is up. Not to scale.",
    },
    pins: { "boys-dorm": { x: 83.5, y: 73 }, "girls-dorm": { x: 12.5, y: 71.5 }, "conference-center": { x: 42.4, y: 46.1 }, "rv-sites": { x: 89.9, y: 88.7 }, "tent-areas": { x: 23.1, y: 59.6 } },
  },
  rv: { key: "rv-sites", name: "RV sites", top: rvSite(12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1), left: rvSite(13, 14), right: rvSite(15, 16) },
  tents: { key: "tent-areas", name: "Tent areas", units: ["tents-with-power", "tent-camping"] },
};

export type CampusMapLayout = PictureMapLayout | FloorPlanLayout;

const layouts: Readonly<Record<string, CampusMapLayout>> = {
  [campHeritageMapLayout.propertyKey]: campHeritageMapLayout,
  [sunnydaleFloorPlanLayout.propertyKey]: sunnydaleFloorPlanLayout,
};

/** How a property is drawn on the Map page, or null when it has no layout yet (it then gets a plain message). */
export function campusMapLayoutFor(propertyKey: string): CampusMapLayout | null {
  return layouts[propertyKey] ?? null;
}
