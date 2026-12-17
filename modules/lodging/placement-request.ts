import type { PersonCard } from "@/modules/lodging/assignment-view";

/**
 * The request the staff screens send to `/api/events/{eventId}/lodging/assignments` to place or move one person. It is
 * shared by the Assignments workspace and the campus map (#779) so both send the same payload; the server decides
 * capacity, holds, closures and conflicts. Nothing here checks a rule.
 */
export const defaultAssignReason = "Assigned by staff";
export const defaultMoveReason = "Moved by staff";

export type PlacePlace = { kind: "UNIT"; eventUnitId: string } | { kind: "BUCKET"; bucketId: string };

/** The nights a person asked for, or the whole event when they did not say. */
export function wantedRange(person: Pick<PersonCard, "wantedFirstNight" | "wantedLastNight">, nights: readonly string[]) {
  return { first: person.wantedFirstNight ?? nights[0]!, last: person.wantedLastNight ?? nights[nights.length - 1]! };
}

/** Someone who still needs a room: active, asking for lodging, with nights uncovered and no placement yet. */
export function isUnplacedActive(person: Pick<PersonCard, "active" | "asksForLodging" | "uncoveredNights" | "placements">) {
  return person.active && person.asksForLodging && person.uncoveredNights > 0 && person.placements.length === 0;
}

export function placementFor(
  person: Pick<PersonCard, "kind" | "occupantId" | "wantedFirstNight" | "wantedLastNight">,
  nights: readonly string[],
  place: PlacePlace,
  mode: "ASSIGN" | "MOVE",
  confirmSpecialUse: boolean,
  override?: { first: string; last: string },
) {
  const wanted = override ?? wantedRange(person, nights);
  return { occupant: { kind: person.kind, id: person.occupantId }, place, firstNight: wanted.first, lastNight: wanted.last, mode, confirmSpecialUse };
}

/** The body of a single-room place or move: `action: "place"` with one placement. */
export function singlePlaceBody(placement: ReturnType<typeof placementFor>, reason: string) {
  return { action: "place" as const, reason, placements: [placement] };
}
