import { apartWithinBooking, placeKey } from "@/modules/lodging/assignment-domain";
import type { PersonCard, UnitCard } from "@/modules/lodging/assignment-view";

/** What a room card on the staff Map says about who is in it (#779). Pure, so the picture map and the floor plan agree. */
export type RoomGuest = { occupantKey: string; name: string; colorIndex: number };

export function roomGuests(unit: Pick<UnitCard, "occupants">): RoomGuest[] {
  // A split stay gives one person two occupant rows in the room.
  return [...new Map(unit.occupants.map((entry) => [entry.occupantKey, { occupantKey: entry.occupantKey, name: entry.name, colorIndex: entry.colorIndex }])).values()];
}

/**
 * The most people in the room on any one night, against what it takes: "2 of 4". Where there is no limit, or the room is
 * out of service (it takes 0), "2 placed"; an out-of-service empty room has no fill text.
 */
export function roomFill(unit: Pick<UnitCard, "nightOccupied" | "capacity">) {
  const people = Math.max(0, ...unit.nightOccupied);
  return { people, text: unit.capacity ? `${people} of ${unit.capacity}` : unit.capacity === null || people > 0 ? `${people} placed` : "" };
}

/**
 * People whose keep-together household is not all in one place: on some night they and a member are in different places
 * (told apart by the room, not its number, which repeats between buildings), unless the family booked that many rooms, or
 * a member who asks for lodging has none at all. Compared night by night, so a swap is caught and an early departure is
 * not. Only placed people are named.
 */
export function splitHouseholdKeys(people: ReadonlyArray<Pick<PersonCard, "occupantKey" | "householdKeys" | "placements" | "active" | "asksForLodging" | "registrationId" | "roomCount">>): Set<string> {
  const byKey = new Map(people.map((person) => [person.occupantKey, person]));
  return new Set(people.filter((person) => {
    if (person.placements.length === 0) return false;
    const household = [person, ...person.householdKeys.flatMap((key) => byKey.get(key) ?? []).filter((member) => member.active)];
    if (household.some((member) => member.placements.length === 0 && member.asksForLodging)) return true;
    // Who is where only changes for the worse on a night someone's stay starts, so those are the nights to look at.
    return household.flatMap((member) => member.placements.map((stay) => stay.firstNight)).some((night) => {
      const covers = (stay: PersonCard["placements"][number]) => stay.firstNight <= night && night <= stay.lastNight;
      if (!person.placements.some(covers)) return false;
      const places = household.flatMap((member) => member.placements.filter(covers).map(placeKey));
      return new Set(places).size > 1 && !apartWithinBooking(places, household);
    });
  }).map((person) => person.occupantKey));
}

/** The totals above the map, counted in people (an expected guest can stand for several). */
export function guestTotals(people: ReadonlyArray<Pick<PersonCard, "active" | "people" | "placements" | "uncoveredNights">>) {
  let placed = 0;
  let waiting = 0;
  for (const person of people) {
    if (!person.active) continue;
    if (person.uncoveredNights > 0) waiting += person.people;
    else if (person.placements.length > 0) placed += person.people;
  }
  return { guests: placed + waiting, placed, waiting };
}
