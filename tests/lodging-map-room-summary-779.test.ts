import { describe, expect, it } from "vitest";
import { guestTotals, roomFill, roomGuests, splitHouseholdKeys } from "@/modules/lodging/map-room-summary";

type Person = Parameters<typeof splitHouseholdKeys>[0][number] & Parameters<typeof guestTotals>[0][number];
const stay = (unitId: string, label: string) => ({ assignmentId: `${unitId}-a`, unitId, bucketId: null, label, firstNight: "2027-06-15", lastNight: "2027-06-17", people: 1 });
const person = (occupantKey: string, extra: Partial<Person> = {}): Person => ({ occupantKey, registrationId: "r1", roomCount: 1, householdKeys: [], placements: [], active: true, asksForLodging: true, people: 1, uncoveredNights: 3, ...extra });

describe("what the lodging map says about rooms and guests", () => {
  it("names each person in a room once, and counts the busiest night", () => {
    const entry = (occupantKey: string) => ({ occupantKey, name: occupantKey, colorIndex: 1 }) as Parameters<typeof roomGuests>[0]["occupants"][number];
    expect(roomGuests({ occupants: [entry("a"), entry("a"), entry("b")] }).map((guest) => guest.name)).toEqual(["a", "b"]);
    expect(roomFill({ nightOccupied: [1, 2, 0], capacity: 4 }).text).toBe("2 of 4");
    expect(roomFill({ nightOccupied: [3], capacity: null }).text).toBe("3 placed");
    // Held or out of service: it takes nobody, so there is no "of 0".
    expect(roomFill({ nightOccupied: [2], capacity: 0 }).text).toBe("2 placed");
    expect(roomFill({ nightOccupied: [0], capacity: 0 }).text).toBe("");
  });

  it("calls a household split when members are in rooms with the same number in different buildings, or one has no room", () => {
    const apart = [person("a", { householdKeys: ["b"], placements: [stay("boys101", "101")] }), person("b", { householdKeys: ["a"], placements: [stay("girls101", "101")] })];
    expect([...splitHouseholdKeys(apart)].sort()).toEqual(["a", "b"]);
    const together = [person("a", { householdKeys: ["b"], placements: [stay("u1", "101")] }), person("b", { householdKeys: ["a"], placements: [stay("u1", "101")] })];
    expect(splitHouseholdKeys(together).size).toBe(0);
    const waiting = [person("a", { householdKeys: ["b", "c"], placements: [stay("u1", "101")] }), person("b"), person("c", { asksForLodging: false })];
    expect([...splitHouseholdKeys(waiting)]).toEqual(["a"]);
  });

  it("compares night by night: a swap is split, a shared move and an early departure are not", () => {
    const at = (unitId: string, firstNight: string, lastNight: string) => ({ ...stay(unitId, unitId), firstNight, lastNight });
    const pair = (a: ReturnType<typeof at>[], b: ReturnType<typeof at>[]) => splitHouseholdKeys([person("a", { householdKeys: ["b"], placements: a }), person("b", { householdKeys: ["a"], placements: b })]).size;
    const one = "2027-06-15";
    const two = "2027-06-16";
    expect(pair([at("u123", one, one), at("u120", two, two)], [at("u120", one, one), at("u123", two, two)])).toBe(2);
    expect(pair([at("u123", one, one), at("u120", two, two)], [at("u123", one, one), at("u120", two, two)])).toBe(0);
    expect(pair([at("u123", one, one)], [at("u123", one, two)])).toBe(0);
  });

  it("lets a family that booked more than one room be spread over that many rooms, and no more", () => {
    const night = "2027-06-15";
    const at = (unitId: string) => ({ ...stay(unitId, unitId), firstNight: night, lastNight: night });
    const family = (rooms: string[], roomCount: number) => splitHouseholdKeys(rooms.map((room, index) => person(`p${index}`, {
      roomCount, householdKeys: rooms.map((_, other) => `p${other}`).filter((key) => key !== `p${index}`), placements: [at(room)],
    }))).size;
    expect(family(["u1", "u2"], 2)).toBe(0);
    expect(family(["u1", "u2"], 1)).toBe(2);
    expect(family(["u1", "u2", "u3"], 2)).toBe(3);
    // Housing arranged elsewhere is not one of the booked rooms.
    const away = [
      person("a", { roomCount: 2, householdKeys: ["b"], placements: [at("u1")] }),
      person("b", { roomCount: 2, householdKeys: ["a"], placements: [{ ...at("u2"), unitId: null, bucketId: "hotel" }] }),
    ];
    expect(splitHouseholdKeys(away).size).toBe(2);
    // Someone with no room at all is still a split.
    const waiting = [person("a", { roomCount: 2, householdKeys: ["b"], placements: [at("u1")] }), person("b", { roomCount: 2, householdKeys: ["a"] })];
    expect([...splitHouseholdKeys(waiting)]).toEqual(["a"]);
    // Two registrations of one room each, kept together by staff, are still expected in one place.
    const joined = [
      person("a", { registrationId: "r1", householdKeys: ["b"], placements: [at("u1")] }),
      person("b", { registrationId: "r2", householdKeys: ["a"], placements: [at("u2")] }),
    ];
    expect(splitHouseholdKeys(joined).size).toBe(2);
    // Nor does one registration's two rooms excuse someone on another registration.
    expect(splitHouseholdKeys(joined.map((member) => member.occupantKey === "a" ? { ...member, roomCount: 2 } : member)).size).toBe(2);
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
