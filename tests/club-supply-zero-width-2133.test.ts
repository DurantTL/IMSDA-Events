import { describe, expect, it } from "vitest";
import { clubSupplyCsvTemplate, parseClubSupplyCsv, planClubSupplyImport } from "@/modules/club-supplies/catalog-csv";
import { normalizeClubSupplyName } from "@/modules/club-supplies/domain";

describe("club supply import and a stored name with a zero-width space (#2133)", () => {
  it("matches an item saved before the space was ignored, instead of adding a duplicate", () => {
    const rows = parseClubSupplyCsv(`${clubSupplyCsvTemplate()}Health and Science,Adolescent Mental Health Response,004996,\r\n`);
    const stored = {
      id: "i1", section: rows[0]!.section!, name: "​Adolescent Mental Health Response",
      // What an older import stored: the invisible character kept in the normalized name.
      normalizedName: `​${normalizeClubSupplyName("Adolescent Mental Health Response")}`,
      catalogNumber: "004996", sizeLabel: null, isActive: true, honorId: null, updatedAt: new Date("2026-12-01T00:00:00Z"),
    };
    const plan = planClubSupplyImport(rows, [stored], []);
    expect(plan.steps.map((step) => step.action)).not.toContain("ADD");
  });
});
