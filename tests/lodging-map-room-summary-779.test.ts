import { describe, expect, it } from "vitest";
import { guestTotals, roomFill, roomGuests, splitHouseholdKeys } from "@/modules/lodging/map-room-summary";

type Person = Parameters<typeof splitHouseholdKeys>[0][number] & Parameters<typeof guestTotals>[0][number];
const stay = (unitId: string, label: string) => ({ assignmentId: `${unitId}-a`, unitId, bucketId: null, label, firstNight: "2027-06-15", lastNight: "2027-06-17", people: 1 });
const person = (occupantKey: string, extra: Partial<Person> = {}): Person => ({ occupantKey, householdKeys: [], placements: [], active: true, asksForLodging: true, people: 1, uncoveredNights: 3, ...extra });

describe("what the lodging map says about rooms and guests", () => {
  it("names each person in a room once, and counts the busiest night", () => {
    const entry = (occupantKey: string) => ({ occupantKey, name: occupantKey, colorIndex: 1 }) as Parameters<typeof roomGuests>[0]["occupants"][number];
    expect(roomGuests({ occupants: [entry("a"), entry("a"), entry("b")] }).map((guest) => guest.name)).toEqual(["a", "b"]);
    expect(roomFill({ nightOccupied: [1, 2, 0], capacity: 4 }).text).toBe("2 of 4");
    expect(roomFill({ nightOccupied: [3], capacity: null }).text).toBe("3 placed");
  });

  it("calls a household split when members are in rooms with the same number in different buildings, or one has no room", () => {
    const apart = [person("a", { householdKeys: ["b"], placements: [stay("boys101", "101")] }), person("b", { householdKeys: ["a"], placements: [stay("girls101", "101")] })];
    expect([...splitHouseholdKeys(apart)].sort()).toEqual(["a", "b"]);
    const together = [person("a", { householdKeys: ["b"], placements: [stay("u1", "101")] }), person("b", { householdKeys: ["a"], placements: [stay("u1", "101")] })];
    expect(splitHouseholdKeys(together).size).toBe(0);
    const waiting = [person("a", { householdKeys: ["b", "c"], placements: [stay("u1", "101")] }), person("b"), person("c", { asksForLodging: false })];
    expect([...splitHouseholdKeys(waiting)]).toEqual(["a"]);
  });

  it("totals people, counting an expected group by its size and leaving out the inactive and those not staying", () => {
    expect(guestTotals([
      person("placed", { placements: [stay("u1", "101")], uncoveredNights: 0 }),
      person("group", { people: 5 }),
      person("cancelled", { active: false }),
      person("commuter", { asksForLodging: false, uncoveredNights: 0 }),
    ])).toEqual({ guests: 6, placed: 1, waiting: 5 });
  });
});
