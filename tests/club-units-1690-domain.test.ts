import { describe, expect, it } from "vitest";
import { CLUB_OPTIONAL_FEATURE_KEYS, canSwitchClubFeatures, clubOptionalFeatureDefinitions } from "@/modules/club-features/domain";
import { applyRosterFilters, clearedRosterFilters } from "@/modules/club-rosters/roster-view";
import { ROSTER_EXPORT_COLUMNS, rosterExportColumnKeysFor } from "@/modules/club-rosters/export-columns";
import { buildRosterExportTable } from "@/modules/club-rosters/export";
import type { RosterMemberRecord } from "@/modules/club-rosters/repository";
import {
  CLUB_UNITS_FEATURE_KEY,
  ROSTER_NO_UNIT_FILTER,
  UNIT_SIZE_HINT,
  canManageClubUnits,
  matchesUnitFilter,
  normalizeUnitName,
  unitNameTaken,
  unitSizeHint,
  validUnitFilter,
} from "@/modules/club-units/domain";
import { clubUnitAssignSchema, clubUnitCreateSchema, clubUnitUpdateSchema } from "@/modules/club-units/schemas";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

/** Optional club units (#1690): the switch, who may manage them, names, the size hint, the roster filter and the export column. Synthetic data only. */

describe("the optional feature", () => {
  it("is on the typed list, off by default (nothing stored), and described in plain words", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS).toContain(CLUB_UNITS_FEATURE_KEY);
    const definition = clubOptionalFeatureDefinitions["club-units"];
    expect(definition.title).toBe("Units");
    expect(definition.description).toMatch(/4 to 8/);
    expect(definition.description).toMatch(/nobody gets a login/i);
  });

  it("is switched by the same people who edit the club profile, and managed by them", () => {
    for (const role of ["DIRECTOR", "DEPUTY"] as const) {
      expect(canSwitchClubFeatures(clubCapabilities(role))).toBe(true);
      expect(canManageClubUnits(clubCapabilities(role))).toBe(true);
    }
    for (const role of ["REGISTRAR", "REPORTER"] as const) expect(canManageClubUnits(clubCapabilities(role))).toBe(false);
  });
});

describe("unit names", () => {
  it("collapse spaces and compare without case or accents", () => {
    expect(normalizeUnitName("  Blue   Hawks ")).toBe("Blue Hawks");
    expect(unitNameTaken("blue hawks", [{ name: "Blue Hawks" }])).toBe(true);
    expect(unitNameTaken("Águilas", [{ name: "Aguilas" }])).toBe(true);
    expect(unitNameTaken("Red Hawks", [{ name: "Blue Hawks" }])).toBe(false);
  });

  it("are checked by the create and change schemas", () => {
    expect(clubUnitCreateSchema.parse({ name: "  Blue   Hawks " })).toEqual({ name: "Blue Hawks" });
    expect(clubUnitCreateSchema.safeParse({ name: "   " }).success).toBe(false);
    expect(clubUnitCreateSchema.safeParse({ name: "x".repeat(61) }).success).toBe(false);
    expect(clubUnitCreateSchema.parse({ name: "a\nb" })).toEqual({ name: "a b" });
    expect(clubUnitCreateSchema.safeParse({ name: "a\u0001b" }).success).toBe(false);
    expect(clubUnitUpdateSchema.safeParse({}).success).toBe(false);
    expect(clubUnitUpdateSchema.parse({ captainMemberId: null })).toEqual({ captainMemberId: null });
    expect(clubUnitUpdateSchema.safeParse({ counselorAccountId: "a" }).success).toBe(false);
    expect(clubUnitAssignSchema.parse({ memberId: "m1", unitId: null })).toEqual({ memberId: "m1", unitId: null });
  });
});

describe("the size hint", () => {
  it("suggests about 4 to 8 and never blocks", () => {
    expect(UNIT_SIZE_HINT).toEqual({ min: 4, max: 8 });
    expect(unitSizeHint(0).level).toBe("empty");
    expect(unitSizeHint(3)).toEqual({ level: "small", text: "3 members. NAD suggests about 4 to 8 per unit." });
    expect(unitSizeHint(1).text).toBe("1 member. NAD suggests about 4 to 8 per unit.");
    expect(unitSizeHint(4).level).toBe("ok");
    expect(unitSizeHint(8).level).toBe("ok");
    expect(unitSizeHint(9).level).toBe("large");
  });
});

type Row = Parameters<typeof applyRosterFilters<RosterMemberRecord>>[0][number];
const person = (id: string, unitId?: string | null): Row => ({
  id, firstName: id, lastName: "Sample", attendeeType: "YOUTH", role: "", classLevel: "FRIEND", isTlt: false, schoolGrade: "GRADE_7", baptized: null, gender: "FEMALE",
  status: "ACTIVE", source: "DIRECTOR", age: 12, reportedAge: null, birthDateNeeded: false, updatedAt: "2026-01-01T00:00:00.000Z", ...(unitId !== undefined ? { unitId } : {}),
}) as unknown as Row;

describe("the roster's unit filter", () => {
  const people = [person("a", "u1"), person("b", "u2"), person("c", null), person("d")];
  const filtered = (unit: string) => applyRosterFilters(people, { query: "", detailsOnly: false, keepForCompliance: null, unit }).visible.map((member) => member.id);

  it("lists everyone with no filter, one unit's people, or the people placed nowhere", () => {
    expect(filtered("")).toEqual(["a", "b", "c", "d"]);
    expect(filtered("u1")).toEqual(["a"]);
    expect(filtered(ROSTER_NO_UNIT_FILTER)).toEqual(["c", "d"]);
    expect(matchesUnitFilter({ unitId: "u2" }, "u2")).toBe(true);
  });

  it("ignores an address value that is not one of this club's units, and clears with the other filters", () => {
    expect(validUnitFilter("u9", [{ id: "u1" }])).toBe("");
    expect(validUnitFilter("u1", [{ id: "u1" }])).toBe("u1");
    expect(validUnitFilter(ROSTER_NO_UNIT_FILTER, [])).toBe(ROSTER_NO_UNIT_FILTER);
    expect(clearedRosterFilters().unit).toBe("");
  });
});

describe("the export's Unit column", () => {
  const members = [person("a", "u1"), person("b", null)] as RosterMemberRecord[];

  it("is offered only while the club has units on, and is not sensitive", () => {
    expect(ROSTER_EXPORT_COLUMNS.unit).toEqual({ header: "Unit", sensitive: false });
    expect(rosterExportColumnKeysFor(true)).not.toContain("unit");
    expect(rosterExportColumnKeysFor(false, true)).toContain("unit");
  });

  it("holds each person's unit name, blank for none or when units are off", () => {
    const columns = [{ key: "lastName", header: "Last" }, { key: "unit", header: "Unit" }] as const;
    expect(buildRosterExportTable(members, [...columns], null, null, null, { a: "Blue Hawks" }).rows).toEqual([["Sample", "Blue Hawks"], ["Sample", ""]]);
    expect(buildRosterExportTable(members, [...columns]).rows).toEqual([["Sample", ""], ["Sample", ""]]);
  });
});
