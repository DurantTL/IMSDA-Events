import { describe, expect, it } from "vitest";
import { householdPlacements, offersHousehold } from "@/modules/lodging/placement-request";

const nights = ["2027-06-15", "2027-06-16", "2027-06-17"];
type Member = Parameters<typeof householdPlacements>[0][number];
const stay = (unitId: string | null, label: string, firstNight: string, lastNight: string) => ({ assignmentId: `${label}-${firstNight}`, unitId, bucketId: unitId ? null : "b1", label, firstNight, lastNight, people: 1 });
const member = (name: string, extra: Partial<Member> = {}): Member => ({
  occupantKey: name, occupantId: name, name, kind: "ATTENDEE", wantedFirstNight: nights[0]!, wantedLastNight: nights[2]!, uncoveredNights: 0, active: true, asksForLodging: true, placements: [], ...extra,
});

describe("bringing a household into one room", () => {
  it("assigns unplaced members and moves placed ones for the nights they already have", () => {
    const draft = householdPlacements([
      member("Pat Example"),
      member("Sam Sample", { placements: [stay("u101", "101", nights[1]!, nights[2]!)] }),
      member("Lee Test", { placements: [stay(null, "Hotel", nights[0]!, nights[2]!)] }),
    ], nights, "u200", false);
    expect(draft.moving.map((entry) => [entry.name, entry.from.map((stay) => stay.place)])).toEqual([["Sam Sample", ["101"]], ["Lee Test", ["Hotel"]]]);
    expect(draft.arriving).toEqual(["Pat Example"]);
    expect(draft.placements.map((p) => [p.occupant.id, p.mode, p.firstNight, p.lastNight])).toEqual([
      ["Pat Example", "ASSIGN", nights[0], nights[2]],
      ["Sam Sample", "MOVE", nights[1], nights[2]],
      ["Lee Test", "MOVE", nights[0], nights[2]],
    ]);
  });

  it("moves each stretch of a split stay and leaves stretches already in the room", () => {
    const draft = householdPlacements([
      member("Pat Example", { placements: [stay("u101", "101", nights[0]!, nights[0]!), stay("u200", "200", nights[1]!, nights[2]!)] }),
    ], nights, "u200", false);
    expect(draft.placements).toHaveLength(1);
    expect(draft.placements[0]).toMatchObject({ mode: "MOVE", firstNight: nights[0], lastNight: nights[0] });
  });

  it("leaves alone members already in the room, inactive, or not asking for lodging", () => {
    const draft = householdPlacements([
      member("In Room", { placements: [stay("u200", "200", nights[0]!, nights[2]!)] }),
      member("Cancelled", { active: false }),
      member("Commuter", { asksForLodging: false }),
    ], nights, "u200", false);
    expect(draft.placements).toEqual([]);
  });

  it("keeps rooms with the same number in different buildings apart", () => {
    const draft = householdPlacements([
      member("Pat Example", { placements: [stay("boys101", "101", nights[0]!, nights[0]!), stay("girls101", "101", nights[1]!, nights[2]!)] }),
    ], nights, "u200", false, (entry) => `${entry.unitId === "boys101" ? "Boys Dorm" : "Girls Dorm"} ${entry.label}`);
    expect(draft.moving[0]!.from.map((entry) => entry.place)).toEqual(["Boys Dorm 101", "Girls Dorm 101"]);
  });

  it("moves a placed member whose registration did not ask for lodging, and names partly placed members", () => {
    const draft = householdPlacements([
      member("Guardian", { asksForLodging: false, uncoveredNights: 1, placements: [stay("u101", "101", nights[0]!, nights[0]!)] }),
    ], nights, "u200", false);
    expect(draft.placements).toHaveLength(1);
    expect(draft.partlyPlaced).toEqual(["Guardian"]);
  });

  it("offers the button for a lone stray who is selected, but not where their own button does the same", () => {
    const stray = { ...member("Sam Sample", { placements: [stay("u101", "101", nights[0]!, nights[2]!)] }), householdKeys: ["Other"] };
    const draft = householdPlacements([stray], nights, "u200", false);
    expect(offersHousehold(draft, stray, undefined, "u200")).toBe(true);
    expect(offersHousehold(draft, stray, "101-2027-06-15", "u200")).toBe(false);
    const unplaced = { ...member("Pat Example"), householdKeys: ["Other"] };
    expect(offersHousehold(householdPlacements([unplaced], nights, "u200", false), unplaced, undefined, "u200")).toBe(false);
    const solo = { ...stray, householdKeys: [] };
    expect(offersHousehold(draft, solo, undefined, "u200")).toBe(false);
  });
});
