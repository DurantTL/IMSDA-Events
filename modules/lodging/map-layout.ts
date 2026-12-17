/**
 * Where each building sits on a property's campus map image (#779). Code data, no migration: the positions are the
 * centre of each building as a percent of the image, worked out from pixel centres in the picture. The map is not to
 * scale. A building with `null` has no known spot yet; it is listed beside the map only.
 */
export type MapPoint = { x: number; y: number };

export type CampusMapLayout = {
  /** The LodgingProperty key this layout belongs to (see `templates/`). */
  propertyKey: string;
  image: { src: string; width: number; height: number; alt: string };
  /** One entry for every building in the property's template: a point, or null when its place is not known yet. */
  buildings: Readonly<Record<string, MapPoint | null>>;
};

const imageWidth = 2000;
const imageHeight = 1552;
const spot = (x: number, y: number): MapPoint => ({ x: Math.round((x / imageWidth) * 10000) / 100, y: Math.round((y / imageHeight) * 10000) / 100 });

export const campHeritageMapLayout: CampusMapLayout = {
  propertyKey: "camp-heritage",
  image: {
    src: "/lodging/camp-heritage-campus-map.webp",
    width: imageWidth,
    height: imageHeight,
    alt: "Illustrated map of the Camp Heritage campus, showing the lodging buildings, the RV sites along Camp Heritage Road, the trails and Heritage House. Not to scale.",
  },
  buildings: {
    "wildlife-inn": spot(1200, 640),
    "lakeview-lodge": spot(880, 540),
    "generals-quarters": spot(1340, 860),
    "four-seasons-cabins": spot(1090, 545),
    "medicine-lodge": spot(1250, 740),
    "forest-village": spot(1520, 690),
    "mountain-village": spot(1110, 1000),
    "shady-oak-campground": spot(1400, 1010),
    // Goldfinch and Whippoorwill are not on the illustrated map.
    "other-cabins": null,
  },
};

const layouts: Readonly<Record<string, CampusMapLayout>> = { [campHeritageMapLayout.propertyKey]: campHeritageMapLayout };

/** The campus map for a property, or null when it has none yet (Sunnydale Academy and others). */
export function campusMapLayoutFor(propertyKey: string): CampusMapLayout | null {
  return layouts[propertyKey] ?? null;
}
