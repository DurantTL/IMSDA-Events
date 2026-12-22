import type { PersonCard, UnitCard } from "@/modules/lodging/assignment-view";

/**
 * Pure helpers for the staff Map views (#779): finding a guest, the icons a room shows, and a building's rooms at a
 * glance. They only rearrange what the Assignments view already gave this viewer, so a sensitive flag appears here only
 * when the server put it there.
 */

type Group = { key: string; name: string; units: UnitCard[] };

export type FindPlace = { unitId: string; buildingKey: string; label: string; firstNight: string; lastNight: string };

export type FindEntry = {
  occupantKey: string;
  name: string;
  registrationCode: string | null;
  /** Rooms on this map the guest is placed in; empty when they are not in a room yet. */
  places: FindPlace[];
  /** Where else they are (a housing bucket such as off-site), or null. */
  elsewhere: string | null;
};

/** Everyone the view knows about, by name, each with the rooms they are in. */
export function buildFindEntries(groups: readonly Group[], people: readonly PersonCard[]): FindEntry[] {
  const rooms = new Map(groups.flatMap((group) => group.units.map((unit) => [unit.eventUnitId, { group, unit }] as const)));
  const entries = new Map<string, FindEntry>();
  for (const person of people) {
    const places: FindPlace[] = [];
    const elsewhere: string[] = [];
    for (const placement of person.placements) {
      const room = placement.unitId ? rooms.get(placement.unitId) : undefined;
      if (room) places.push({ unitId: room.unit.eventUnitId, buildingKey: room.group.key, label: `${room.group.name}, ${room.unit.name}`, firstNight: placement.firstNight, lastNight: placement.lastNight });
      else elsewhere.push(placement.label);
    }
    // Someone with nothing to house is not on the map unless they are placed.
    if (places.length === 0 && elsewhere.length === 0 && !(person.asksForLodging && person.active)) continue;
    entries.set(person.occupantKey, { occupantKey: person.occupantKey, name: person.name, registrationCode: person.registrationCode, places, elsewhere: elsewhere.join(", ") || null });
  }
  // A placement left on a registration that is no longer active may not be in the people list; it is still in a room.
  for (const { group, unit } of rooms.values()) {
    for (const occupant of unit.occupants) {
      const entry = entries.get(occupant.occupantKey) ?? { occupantKey: occupant.occupantKey, name: occupant.name, registrationCode: occupant.registrationCode, places: [], elsewhere: null };
      if (!entry.places.some((place) => place.unitId === unit.eventUnitId && place.firstNight === occupant.firstNight)) {
        entry.places.push({ unitId: unit.eventUnitId, buildingKey: group.key, label: `${group.name}, ${unit.name}`, firstNight: occupant.firstNight, lastNight: occupant.lastNight });
      }
      entries.set(occupant.occupantKey, entry);
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Every typed word is in the guest's name, confirmation code or room. An empty search keeps the whole list. */
export function filterFindEntries(entries: readonly FindEntry[], term: string): FindEntry[] {
  const words = term.toLocaleLowerCase("en-US").split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  return entries.filter((entry) => {
    const text = [entry.name, entry.registrationCode ?? "", ...entry.places.map((place) => place.label), entry.elsewhere ?? ""].join(" ").toLocaleLowerCase("en-US");
    return words.every((word) => text.includes(word));
  });
}

type Sought = { occupantKey: string; unitId: string };

/** The searched-for guest, only while the current view still has them in that room. */
export function stillThere(groups: readonly Group[], sought: Sought | null): Sought | null {
  if (!sought) return null;
  const unit = groups.flatMap((group) => group.units).find((candidate) => candidate.eventUnitId === sought.unitId);
  return unit?.occupants.some((occupant) => occupant.occupantKey === sought.occupantKey) ? sought : null;
}

/** "Pat Sample is in Boys Dorm, 101", or null. */
export function foundLine(groups: readonly Group[], found: Sought | null): string | null {
  for (const group of found ? groups : []) {
    const unit = group.units.find((candidate) => candidate.eventUnitId === found!.unitId);
    const occupant = unit?.occupants.find((candidate) => candidate.occupantKey === found!.occupantKey);
    if (unit && occupant) return `${occupant.name} is in ${group.name}, ${unit.name}`;
  }
  return null;
}

export type RoomMarkKind = "PEOPLE" | "GROUND" | "HELD" | "UNAVAILABLE" | "OVER" | "SPECIAL";

export const roomMarkLabels: Record<RoomMarkKind, string> = {
  PEOPLE: "People placed",
  GROUND: "Needs ground floor",
  HELD: "Held",
  UNAVAILABLE: "Unavailable",
  OVER: "Over capacity",
  SPECIAL: "Special use",
};

/** The icons a room shows. `people` is the largest number in the room on any one night. */
export function roomMarks(unit: UnitCard): { people: number; marks: RoomMarkKind[] } {
  const people = Math.max(0, ...unit.nightOccupied);
  const marks: RoomMarkKind[] = [];
  if (people > 0) marks.push("PEOPLE");
  // The flags are only on the view for staff who may see them.
  if (unit.occupants.some((occupant) => occupant.groundFloorNeeded || occupant.accessibleRoomNeeded)) marks.push("GROUND");
  if (unit.status === "HELD") marks.push("HELD");
  if (unit.status === "UNAVAILABLE") marks.push("UNAVAILABLE");
  if (unit.status === "OVER") marks.push("OVER");
  if (unit.specialUse) marks.push("SPECIAL");
  return { people, marks };
}

export type GlanceKind = "open" | "partly" | "full" | "over" | "held" | "off";

export const glanceLabels: Record<GlanceKind, string> = { open: "open", partly: "partly filled", full: "full", over: "over capacity", held: "held", off: "unavailable" };

/** How many of a building's rooms are in each state, leaving out rooms that never take guests. */
export function glance(units: ReadonlyArray<Pick<UnitCard, "status">>): Array<{ kind: GlanceKind; count: number }> {
  const counts: Record<GlanceKind, number> = { open: 0, partly: 0, full: 0, over: 0, held: 0, off: 0 };
  for (const unit of units) {
    if (unit.status === "AVAILABLE") counts.open += 1;
    else if (unit.status === "PARTIAL") counts.partly += 1;
    else if (unit.status === "FULL") counts.full += 1;
    else if (unit.status === "OVER") counts.over += 1;
    else if (unit.status === "HELD") counts.held += 1;
    else if (unit.status === "UNAVAILABLE") counts.off += 1;
  }
  return (Object.keys(counts) as GlanceKind[]).map((kind) => ({ kind, count: counts[kind] })).filter((entry) => entry.count > 0);
}

export const glanceText = (parts: ReturnType<typeof glance>) => parts.map((part) => `${part.count} ${glanceLabels[part.kind]}`).join(", ") || "No rooms take guests";
