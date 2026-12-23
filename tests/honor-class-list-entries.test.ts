import { describe, expect, it } from "vitest";
import { parseHonorCsv, planHonorImport } from "@/modules/honors/catalog-csv";
import { isClassListEntry, suggestRealHonors } from "@/modules/honors/class-list-entries";

const honor = (code: string, name: string, description = "") => ({ id: code, code, name, description, isActive: true, kind: "STANDARD" });
const listing = "Location: CH1 | Session: Sabbath | Teacher: Sample Teacher | Capacity: 12";

describe("class-list entries in the honor catalog", () => {
  it("recognizes them by description or by a CH1 or CH2 code, and leaves real honors alone", () => {
    expect(isClassListEntry(honor("IAPRAYER", "Prayer", listing))).toBe(true);
    expect(isClassListEntry(honor("CH2PAINTING1", "Painting 1"))).toBe(true);
    expect(isClassListEntry(honor("CAMPING-SKILLS-II", "Camping Skills II"))).toBe(false);
    expect(isClassListEntry(honor("PRAYER", "Prayer"))).toBe(false);
  });

  it("treats a trailing 1 or 2 as a session, keeps Advanced apart, and matches nothing when there is nothing", () => {
    const rows = suggestRealHonors([
      honor("PAINTING", "Painting"),
      honor("SOAP-CRAFT", "Soap Craft"),
      honor("SOAP-CRAFT-ADVANCED", "Soap Craft - Advanced"),
      honor("RED-ALERT", "Red Alert"),
      honor("CH1PAINTING1", "Painting 1", listing),
      honor("CH1PAINTING2", "Painting 2", listing),
      honor("CH1REDALERT2", "Red Alert 2", listing),
      honor("CH1SOAPCRAFTADVANCED", "Soap Craft Advanced", listing),
      honor("CH1DECOUPAGE", "Decoupage", listing),
    ]);
    expect(rows.map((row) => [row.entry.code, row.suggestion?.code ?? null])).toEqual([
      ["CH1PAINTING1", "PAINTING"],
      ["CH1PAINTING2", "PAINTING"],
      ["CH1REDALERT2", "RED-ALERT"],
      ["CH1SOAPCRAFTADVANCED", "SOAP-CRAFT-ADVANCED"],
      ["CH1DECOUPAGE", null],
    ]);
  });

  it("ignores accents, and reads Papier as Paper", () => {
    const rows = suggestRealHonors([
      honor("DECOUPAGE", "Découpage"),
      honor("MACRAME", "Macramé"),
      honor("MAORI-LORE", "Māori Lore"),
      honor("PAPER-MACHE", "Paper Maché"),
      honor("CH1DECOUPAGE", "Decoupage", listing),
      honor("CH1MACRAME", "Macrame", listing),
      honor("CH1MAORILORE", "Maori Lore", listing),
      honor("CH1PAPIERMACHE", "Papier Mache 2", listing),
    ]);
    expect(rows.map((row) => row.suggestion?.code)).toEqual(["DECOUPAGE", "MACRAME", "MAORI-LORE", "PAPER-MACHE"]);
  });

  it("the catalog import refuses a class listing and a second code for a name already there", () => {
    const rows = parseHonorCsv([
      "Code,Name,Description",
      `CH1DECOUPAGE,Decoupage,${listing}`,
      "CH1PRAYER,Prayer,",
      "NEW-ONE,Brand New,",
      "NEW-TWO,Brand New,",
    ].join("\n"));
    const plan = planHonorImport(rows, [{ id: "p", code: "PRAYER", name: "Prayer", description: "", isActive: true, catalogNumber: null, category: null }]);
    expect(plan.map((step) => step.action)).toEqual(["SKIP", "SKIP", "ADD", "SKIP"]);
    // A leftover class-list entry doesn't stop the real honor coming in.
    const later = planHonorImport(parseHonorCsv("Code,Name\nDECOUPAGE,Decoupage"), [{ id: "d", code: "CH1DECOUPAGE", name: "Decoupage", description: listing, isActive: true, catalogNumber: null, category: null }]);
    expect(later[0]!.action).toBe("ADD");
  });
});
