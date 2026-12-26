import { describe, expect, it } from "vitest";
import { householdPlacements } from "@/modules/lodging/placement-request";

const nights = ["2027-06-15", "2027-06-16", "2027-06-17"];
type Member = Parameters<typeof householdPlacements>[0][number];
const stay = (unitId: string | null, label: string, firstNight: string, lastNight: string) => ({ assignmentId: `${label}-${firstNight}`, unitId, bucketId: unitId ? null : "b1", label, firstNight, lastNight, people: 1 });
const member = (name: string, extra: Partial<Member> = {}): Member => ({
  occupantKey: name, occupantId: name, name, kind: "ATTENDEE", wantedFirstNight: nights[0]!, wantedLastNight: nights[2]!, active: true, asksForLodging: true, placements: [], ...extra,
});

describe("bringing a household into one room", () => {
  it("assigns unplaced members and moves placed ones for the nights they already have", () => {
    const draft = householdPlacements([
      member("Pat Example"),
      member("Sam Sample", { placements: [stay("u101", "101", nights[1]!, nights[2]!)] }),
      member("Lee Test", { placements: [stay(null, "Hotel", nights[0]!, nights[2]!)] }),
    ], nights, "u200", false);
    expect(draft.moving).toEqual([{ name: "Sam Sample", from: "101" }, { name: "Lee Test", from: "Hotel" }]);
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
    expect(draft).toEqual({ people: [], moving: [], placements: [] });
  });
});
