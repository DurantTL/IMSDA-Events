import "server-only";

import type { PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { getAssignmentWorkspace } from "@/modules/lodging/assignment-view";
import { LodgingError } from "@/modules/lodging/errors";
import { campusMapLayoutFor } from "@/modules/lodging/map-layout";
import { buildCampusMapView, type CampusMapView } from "@/modules/lodging/map-model";

export type CampusMapResult =
  | { kind: "NO_PROPERTY" }
  | { kind: "NO_MAP"; propertyName: string }
  | { kind: "MAP"; map: CampusMapView };

/**
 * The staff campus map (#779), read only. It is the Assignments workspace view for the event laid over the property's map,
 * so who is placed, and what the viewer may see about them (`canSeeSensitive`), is exactly what Assignments shows.
 * The caller decides MANAGE_REGISTRATION. A property with no map never loads the assignment facts.
 */
export async function getCampusMap(eventId: string, options: { canSeeSensitive: boolean }, client: PrismaClient = getPrisma()): Promise<CampusMapResult> {
  const lodging = await client.eventLodging.findUnique({ where: { eventId }, select: { property: { select: { key: true, name: true } } } });
  if (!lodging) return { kind: "NO_PROPERTY" };
  const layout = campusMapLayoutFor(lodging.property.key);
  if (!layout) return { kind: "NO_MAP", propertyName: lodging.property.name };
  try {
    const view = await getAssignmentWorkspace(eventId, options, client);
    return { kind: "MAP", map: buildCampusMapView(view, layout) };
  } catch (error) {
    if (error instanceof LodgingError && error.code === "NO_PROPERTY") return { kind: "NO_PROPERTY" };
    throw error;
  }
}
