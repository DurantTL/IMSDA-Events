import { describe, expect, it } from "vitest";
import { clubMeetingScoresSchema, clubScoringItemCreateSchema, clubScoringItemUpdateSchema } from "@/modules/club-unit-scoring/schemas";
import {
  SCORING_SUGGESTIONS,
  canManageClubUnitScoring,
  maxPointsPerMeeting,
  normalizeScoringItemName,
  rankUnits,
  scoringItemNameTaken,
} from "@/modules/club-unit-scoring/domain";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

describe("unit scoring rules (#494)", () => {
  it("lets only the director and deputy manage it", () => {
    expect(canManageClubUnitScoring(clubCapabilities("DIRECTOR"))).toBe(true);
    expect(canManageClubUnitScoring(clubCapabilities("DEPUTY"))).toBe(true);
    expect(canManageClubUnitScoring(clubCapabilities("REGISTRAR"))).toBe(false);
    expect(canManageClubUnitScoring(clubCapabilities("REPORTER"))).toBe(false);
  });

  it("offers attendance, punctuality and brought Bible as suggestions", () => {
    expect(SCORING_SUGGESTIONS.map((suggestion) => suggestion.name)).toEqual(["Attendance", "Punctuality", "Brought Bible"]);
  });

  it("compares names without case, accents or extra spaces", () => {
    expect(normalizeScoringItemName("  Brought   Bible ")).toBe("Brought Bible");
    expect(scoringItemNameTaken("brought  bible", [{ name: "Brought Bible" }])).toBe(true);
    expect(scoringItemNameTaken("Punctuality", [{ name: "Brought Bible" }])).toBe(false);
  });

  it("adds up what a unit can earn in one meeting", () => {
    expect(maxPointsPerMeeting([{ points: 5 }, { points: 5 }, { points: 10 }])).toBe(20);
    expect(maxPointsPerMeeting([])).toBe(0);
  });
});

describe("unit rankings", () => {
  const units = [{ id: "u-b", name: "Blue Hawks" }, { id: "u-a", name: "Alpha Eagles" }, { id: "u-c", name: "Cedar Owls" }];

  it("sums each unit's points over the meetings and ranks highest first", () => {
    const rows = rankUnits(units, [
      { unitId: "u-b", itemId: "i1", meetingNoteId: "n1", points: 5 },
      { unitId: "u-b", itemId: "i2", meetingNoteId: "n1", points: 3 },
      { unitId: "u-b", itemId: "i1", meetingNoteId: "n2", points: 4 },
      { unitId: "u-a", itemId: "i1", meetingNoteId: "n1", points: 5 },
    ]);
    expect(rows.map((row) => [row.name, row.total, row.meetings, row.rank])).toEqual([
      ["Blue Hawks", 12, 2, 1],
      ["Alpha Eagles", 5, 1, 2],
      ["Cedar Owls", 0, 0, 3],
    ]);
  });

  it("gives tied units one rank, skips the next, and lists ties by name", () => {
    const rows = rankUnits(units, [
      { unitId: "u-b", itemId: "i1", meetingNoteId: "n1", points: 5 },
      { unitId: "u-a", itemId: "i1", meetingNoteId: "n1", points: 5 },
    ]);
    expect(rows.map((row) => [row.name, row.rank])).toEqual([["Alpha Eagles", 1], ["Blue Hawks", 1], ["Cedar Owls", 3]]);
  });

  it("lists every unit at zero and rank 1 when nothing is scored", () => {
    expect(rankUnits(units, []).map((row) => row.rank)).toEqual([1, 1, 1]);
    expect(rankUnits([], [])).toEqual([]);
  });

  it("ignores scores for a unit that is not in the list", () => {
    const rows = rankUnits([units[0]!], [{ unitId: "elsewhere", itemId: "i1", meetingNoteId: "n1", points: 9 }]);
    expect(rows).toEqual([{ unitId: "u-b", name: "Blue Hawks", total: 0, meetings: 0, rank: 1 }]);
  });
});

describe("unit scoring input", () => {
  it("trims an item's name and refuses an empty name, a long name, control characters and points out of range", () => {
    expect(clubScoringItemCreateSchema.parse({ name: "  Brought   Bible ", points: 5 })).toEqual({ name: "Brought Bible", points: 5 });
    for (const body of [{ name: " ", points: 5 }, { name: "x".repeat(61), points: 5 }, { name: "Bi\u0001ble", points: 5 }, { name: "A", points: 0 }, { name: "A", points: 101 }, { name: "A", points: 2.5 }, { name: "A", points: "5" }, { name: "A", points: 5, extra: 1 }]) {
      expect(clubScoringItemCreateSchema.safeParse(body).success).toBe(false);
    }
  });

  it("needs at least one change to update an item", () => {
    expect(clubScoringItemUpdateSchema.safeParse({}).success).toBe(false);
    expect(clubScoringItemUpdateSchema.safeParse({ points: 6 }).success).toBe(true);
  });

  it("takes whole non-negative scores or null, and nothing else per cell", () => {
    expect(clubMeetingScoresSchema.safeParse({ scores: [{ unitId: "u", itemId: "i", points: 0 }, { unitId: "u", itemId: "j", points: null }] }).success).toBe(true);
    for (const cell of [{ unitId: "u", itemId: "i", points: -1 }, { unitId: "u", itemId: "i", points: 1.5 }, { unitId: "u", itemId: "i", points: "2" }, { unitId: "u", itemId: "i" }, { unitId: "u", itemId: "i", points: 1, note: "late" }]) {
      expect(clubMeetingScoresSchema.safeParse({ scores: [cell] }).success).toBe(false);
    }
  });
});
