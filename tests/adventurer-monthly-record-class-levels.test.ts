import { describe, expect, it } from "vitest";
import { reportClassOptions, reportClassProblem } from "@/modules/club-reports/domain";
import { clubReportInputSchema } from "@/modules/club-reports/schemas";
import { adventurerClassLevels } from "@/modules/club-rosters/domain";

describe("Monthly Record class levels by club kind", () => {
  it("offers Adventurer classes to an Adventurer club and Pathfinder classes otherwise", () => {
    expect(reportClassOptions("ADVENTURER")).toEqual(adventurerClassLevels);
    expect(reportClassOptions("PATHFINDER")).toEqual(["FRIEND", "COMPANION", "EXPLORER", "RANGER", "VOYAGER", "GUIDE"]);
    expect(reportClassOptions(null)).toEqual(reportClassOptions("PATHFINDER"));
  });

  it("keeps a level already on the record listed and saveable", () => {
    expect(reportClassOptions("ADVENTURER", ["FRIEND"])).toEqual([...adventurerClassLevels, "FRIEND"]);
    expect(reportClassProblem("ADVENTURER", ["FRIEND", "SUNBEAM"], ["FRIEND"])).toBeNull();
  });

  it("refuses a newly ticked class of the other kind", () => {
    expect(reportClassProblem("ADVENTURER", ["FRIEND"])).toContain("Adventurer classes");
    expect(reportClassProblem("PATHFINDER", ["SUNBEAM"])).toContain("Pathfinder classes");
    expect(reportClassProblem("PATHFINDER", ["FRIEND", "TLT", "MASTER_GUIDE"])).toBeNull();
  });

  it("accepts the Adventurer classes in a submitted record's input", () => {
    const parsed = clubReportInputSchema.safeParse({ points: {}, status: "DRAFT", classLevels: [...adventurerClassLevels] });
    expect(parsed.success).toBe(true);
  });
});
