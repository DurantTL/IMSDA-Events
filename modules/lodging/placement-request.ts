import type { PersonCard } from "@/modules/lodging/assignment-view";

/**
 * The request the staff screens send to `/api/events/{eventId}/lodging/assignments` to place or move one person. It is
 * shared by the Assignments workspace and the campus map (#779) so both send the same payload; the server decides
 * capacity, holds, closures and conflicts. Nothing here checks a rule.
 */
export const defaultAssignReason = "Assigned by staff";
export const defaultMoveReason = "Moved by staff";
export const householdMoveReason = "Household moved together by staff";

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

type Mover = Pick<PersonCard, "occupantKey" | "name" | "kind" | "occupantId" | "wantedFirstNight" | "wantedLastNight" | "uncoveredNights" | "active" | "asksForLodging" | "placements">;
type Stay = Mover["placements"][number];

/**
 * Bringing a whole keep-together group into one room. Members with no room are assigned for the nights they asked for.
 * Members placed somewhere else (whether or not their registration asked for lodging) keep the nights they already have
 * and are moved, one placement for each stretch. Members and stretches already in the room are left alone.
 *
 * `moving` and `arriving` are what staff are told before anything happens; `partlyPlaced` names moved members who will
 * still have nights without a room. `placeName` must tell rooms with the same number in two buildings apart.
 */
export function householdPlacements(members: readonly Mover[], nights: readonly string[], eventUnitId: string, confirmSpecialUse: boolean, placeName: (stay: Stay) => string = (stay) => stay.label) {
  const place: PlacePlace = { kind: "UNIT", eventUnitId };
  const people: Mover[] = [];
  const arriving: string[] = [];
  const moving: Array<{ name: string; from: Array<{ place: string; first: string; last: string }> }> = [];
  const partlyPlaced: string[] = [];
  const placements: Array<ReturnType<typeof placementFor>> = [];
  for (const member of members) {
    if (!member.active) continue;
    if (member.placements.length === 0) {
      if (!member.asksForLodging) continue;
      people.push(member);
      arriving.push(member.name);
      placements.push(placementFor(member, nights, place, "ASSIGN", confirmSpecialUse));
      continue;
    }
    const elsewhere = member.placements.filter((entry) => entry.unitId !== eventUnitId);
    if (elsewhere.length === 0) continue;
    people.push(member);
    moving.push({ name: member.name, from: elsewhere.map((entry) => ({ place: placeName(entry), first: entry.firstNight, last: entry.lastNight })) });
    if (member.uncoveredNights > 0) partlyPlaced.push(member.name);
    for (const entry of elsewhere) {
      placements.push(placementFor(member, nights, place, "MOVE", confirmSpecialUse, { first: entry.firstNight, last: entry.lastNight }));
    }
  }
  return { people, arriving, moving, partlyPlaced, placements };
}

/**
 * The household button is left out when it would do nothing, or only what the selected person's own button already does:
 * assign them when they have no room, or move the one stay picked with "Move to another room".
 */
export function offersHousehold(draft: ReturnType<typeof householdPlacements>, selected: Pick<PersonCard, "occupantKey" | "placements" | "householdKeys">, moveAssignmentId: string | undefined, eventUnitId: string) {
  if (selected.householdKeys.length === 0 || draft.people.length === 0) return false;
  if (draft.people.length > 1 || draft.people[0]!.occupantKey !== selected.occupantKey) return true;
  if (selected.placements.length === 0) return false;
  const elsewhere = selected.placements.filter((entry) => entry.unitId !== eventUnitId);
  return !(moveAssignmentId && elsewhere.length === 1 && elsewhere[0]!.assignmentId === moveAssignmentId);
}
