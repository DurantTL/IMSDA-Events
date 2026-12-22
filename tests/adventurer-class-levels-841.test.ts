import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getPrisma: vi.fn(), writeAuditLog: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: mocks.getPrisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { carriedClassLevel } from "@/modules/club-rosters/carry-forward-domain";
import { parseRosterCsv, planRosterImport } from "@/modules/club-rosters/csv-import";
import {
  effectiveClassLevel,
  pathfinderClassLevel,
  rosterClassLevelsFor,
  rosterClassOptions,
  rosterClassProblem,
  rosterYearSummary,
} from "@/modules/club-rosters/domain";
import { addRosterMember } from "@/modules/club-rosters/repository";
import { requirementGaps } from "@/modules/honors/enrollment-domain";

const header = "First name,Last name,Birth date,Type,Current class\n";
const plan = (line: string, kind: string, existing: Parameters<typeof planRosterImport>[1] = []) =>
  planRosterImport(parseRosterCsv(header + line, 2026, kind), existing, kind)[0]!;

describe("Adventurer class levels (#841)", () => {
  it("offers each kind its own classes", () => {
    expect(rosterClassLevelsFor("ADVENTURER")).toEqual(["LITTLE_LAMB", "EAGER_BEAVER", "BUSY_BEE", "SUNBEAM", "BUILDER", "HELPING_HAND"]);
    expect(rosterClassLevelsFor("ADVENTURER", "STAFF")).toEqual(["BASIC_STAFF_TRAINING", "MASTER_GUIDE"]);
    expect(rosterClassLevelsFor("PATHFINDER")).toEqual(["FRIEND", "COMPANION", "EXPLORER", "RANGER", "VOYAGER", "GUIDE", "BASIC_STAFF_TRAINING", "MASTER_GUIDE"]);
  });

  it("keeps a stored value from the other kind as a choice and accepts it unchanged", () => {
    expect(rosterClassOptions("ADVENTURER", "YOUTH", "FRIEND").at(-1)).toEqual({ value: "FRIEND", label: "Friend" });
    expect(rosterClassProblem("ADVENTURER", { attendeeType: "YOUTH", classLevel: "FRIEND" }, { classLevel: "FRIEND" })).toBeNull();
    expect(rosterClassProblem("ADVENTURER", { attendeeType: "YOUTH", classLevel: "FRIEND" })).toContain("isn't an Adventurer class");
    expect(rosterClassProblem("PATHFINDER", { attendeeType: "YOUTH", classLevel: "BUSY_BEE" })).toContain("isn't a Pathfinder class");
    expect(rosterClassProblem("ADVENTURER", { attendeeType: "YOUTH", isTlt: true })).toContain("TLT");
    expect(rosterClassProblem("PATHFINDER", { attendeeType: "YOUTH", classLevel: "FRIEND", isTlt: true })).toBeNull();
  });

  it("is ignored by Pathfinder-only rules and never advanced", () => {
    expect(pathfinderClassLevel("HELPING_HAND")).toBeNull();
    expect(effectiveClassLevel({ classLevel: "SUNBEAM", isTlt: true })).toBe("SUNBEAM");
    expect(carriedClassLevel({ classLevel: "HELPING_HAND" }, { attendeeType: "YOUTH" })).toBe("HELPING_HAND");
    const gaps = requirementGaps({ consumesSeat: true, classLevel: "BUILDER" }, { honorName: "Sample", minimumClassLevel: "FRIEND", prerequisiteHonors: [] });
    expect(gaps.map((gap) => gap.kind)).toEqual(["LEVEL_MISSING"]);
  });

  it("is labelled in roster counts", () => {
    expect(rosterYearSummary([{ status: "ACTIVE", attendeeType: "YOUTH", classLevel: "BUSY_BEE" }]).byClass).toEqual([{ classLevel: "BUSY_BEE", label: "Busy Bee", count: 1 }]);
  });

  it("checks a CSV upload against the club's kind", () => {
    expect(plan("Sam,Sample,2019-03-04,Youth,Busy Bee", "ADVENTURER")).toMatchObject({ action: "ADD", row: { classLevel: "BUSY_BEE" } });
    expect(plan("Sam,Sample,2019-03-04,Youth,Friend", "ADVENTURER").action).toBe("SKIP");
    expect(plan("Sam,Sample,2014-03-04,Youth,Busy Bee", "PATHFINDER").action).toBe("SKIP");
    expect(plan("Sam,Sample,2014-03-04,Youth,Friend", "PATHFINDER")).toMatchObject({ action: "ADD" });
    // A value already on file is not refused when the file repeats it.
    expect(plan("Sam,Sample,,,Friend", "ADVENTURER", [{ id: "m1", firstName: "Sam", lastName: "Sample", attendeeType: "YOUTH", classLevel: "FRIEND" }]).action).toBe("UPDATE");
  });
});

describe("the roster write checks the club's kind (#841)", () => {
  const create = vi.fn();
  beforeEach(() => {
    create.mockReset();
    const tx = {
      $executeRaw: async () => 0,
      organization: { findUnique: async () => ({ clubKind: "ADVENTURER" }) },
      clubRosterMember: { findMany: async () => [], create },
      person: { create },
    };
    mocks.getPrisma.mockReturnValue({ $transaction: async (run: (client: unknown) => unknown) => run(tx) });
  });

  it("refuses a Pathfinder class for an Adventurer club before anything is written", async () => {
    await expect(addRosterMember("club-1", "2026-27", {
      firstName: "Sam", lastName: "Sample", birthDate: "2019-03-04", attendeeType: "YOUTH", role: "Pathfinder", classLevel: "FRIEND", gender: "MALE",
    }, { userId: "user-1" }, { now: new Date("2026-10-01T12:00:00Z") })).rejects.toMatchObject({ code: "CLASS_NOT_ALLOWED" });
    expect(create).not.toHaveBeenCalled();
  });
});
