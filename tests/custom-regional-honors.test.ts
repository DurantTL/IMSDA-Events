import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HonorLabels } from "@/components/honor-labels";
import { parseHonorCsv } from "@/modules/honors/catalog-csv";
import { honorKindLabel, REGIONAL_HONOR_NOTE } from "@/modules/honors/honor-labels";
import { planHonorSync, planRegionalSync, planRequirementSync } from "@/modules/honors/honor-sync";
import { customHonorInputSchema, honorInputSchema } from "@/modules/honors/schemas";

/** Regional and custom honors (Caleb, 2026-12-14). Synthetic data only. */

const read = (file: string) => readFileSync(path.join(__dirname, "..", file), "utf8");
const HEADER = '"Code","Name","Approval Authority","Wiki URL"\n';
const row = (code: string, name: string, authority = "Sample Conference", url = "https://wiki.pathfindersonline.org/w/AY_Honors/Sample") =>
  `"${code}","${name}","${authority}","${url}"\n`;

describe("honor kind labels", () => {
  it("says regional and custom honors can't be ordered, and says nothing for a standard honor", () => {
    expect(honorKindLabel("REGIONAL")).toEqual({ short: "Regional", note: REGIONAL_HONOR_NOTE });
    expect(honorKindLabel("CUSTOM")?.note).toContain("can't order");
    expect(honorKindLabel("STANDARD")).toBeNull();
    expect(honorKindLabel(undefined)).toBeNull();
  });

  it("shows the regional note instead of the no-patch note", () => {
    const regional = renderToStaticMarkup(createElement(HonorLabels, { kind: "REGIONAL", catalogNumber: null }));
    expect(regional).toContain("Regional");
    expect(regional).toContain("can&#x27;t order");
    expect(regional).not.toContain("Optional, no AdventSource patch");
    const optional = renderToStaticMarkup(createElement(HonorLabels, { kind: "STANDARD", catalogNumber: null }));
    expect(optional).toContain("Optional, no AdventSource patch");
    expect(renderToStaticMarkup(createElement(HonorLabels, { kind: "STANDARD", catalogNumber: "005001" }))).toBe("");
  });
});

describe("honor input", () => {
  it("keeps a staff-added honor standard unless staff choose otherwise", () => {
    expect(honorInputSchema.parse({ code: "A-1", name: "Sample" }).kind).toBe("STANDARD");
    expect(honorInputSchema.parse({ code: "A-1", name: "Sample", kind: "REGIONAL" }).kind).toBe("REGIONAL");
    expect(() => honorInputSchema.parse({ code: "A-1", name: "Sample", kind: "OTHER" })).toThrow();
  });

  it("takes only a name and description for a custom honor, so no kind or code can be sent", () => {
    expect(customHonorInputSchema.parse({ name: "Sample Craft" })).toEqual({ name: "Sample Craft", description: "" });
    expect(() => customHonorInputSchema.parse({ name: "Sample Craft", kind: "STANDARD" })).toThrow();
    expect(() => customHonorInputSchema.parse({ name: "Sample Craft", code: "X" })).toThrow();
    expect(() => customHonorInputSchema.parse({ name: " " })).toThrow();
  });
});

describe("planRegionalSync", () => {
  it("creates a regional honor with its authority and wiki page", () => {
    const plan = planRegionalSync(HEADER + row("REGIONAL-SAMPLE", "Sample Honor"), []);
    expect(plan.creates).toEqual([{ code: "REGIONAL-SAMPLE", name: "Sample Honor", approvalAuthority: "Sample Conference", sourceUrl: "https://wiki.pathfindersonline.org/w/AY_Honors/Sample", kind: "REGIONAL", catalogNumber: null }]);
    expect(plan.problems).toEqual([]);
  });

  it("never duplicates a stored honor of the same code or name, and never changes it", () => {
    const plan = planRegionalSync(
      HEADER + row("REGIONAL-SAMPLE", "Sample Honor") + row("OTHER-CODE", "Stored Name") + row("REGIONAL-NEW", "New Honor"),
      [{ code: "regional-sample", name: "Renamed By Staff" }, { code: "STORED", name: "stored  name" }],
    );
    expect(plan.creates.map((create) => create.code)).toEqual(["REGIONAL-NEW"]);
    expect(plan.unchanged).toBe(2);
  });

  it("skips a row with no name, repeats inside the file, and a file with no header", () => {
    const plan = planRegionalSync(HEADER + row("R-1", "") + row("R-2", "Same") + row("R-3", "Same"), []);
    expect(plan.creates.map((create) => create.code)).toEqual(["R-2"]);
    expect(plan.problems).toHaveLength(1);
    expect(planRegionalSync("Nothing,here\n1,2\n", []).problems).toHaveLength(1);
    expect(planRegionalSync(null, [])).toEqual({ creates: [], unchanged: 0, problems: [] });
  });

  it("reads the Kind column: STANDARD or REGIONAL, blank meaning regional, anything else refused", () => {
    const withKind = (kind: string) => `"Code","Name","Approval Authority","Wiki URL","Kind"\n"A-1","Sample","General Conference","","${kind}"\n`;
    expect(planRegionalSync(withKind("STANDARD"), []).creates[0]?.kind).toBe("STANDARD");
    expect(planRegionalSync(withKind(""), []).creates[0]?.kind).toBe("REGIONAL");
    expect(planRegionalSync(withKind("CUSTOM"), []).problems).toHaveLength(1);
  });

  it("refuses a row with wiki markup left in it", () => {
    const plan = planRegionalSync(HEADER + row("R-1", "Marked", "Some Conference [[File:|200px]]") + row("R-2", "Clean"), []);
    expect(plan.creates.map((create) => create.code)).toEqual(["R-2"]);
    expect(plan.problems).toHaveLength(1);
  });

  it("loads the shipped file: unique codes and names, a source page on each, standard ones only from GC or NAD, none repeating a catalog honor", () => {
    const plan = planRegionalSync(read("prisma/seed-data/honors/regional-honors.csv"), []);
    expect(plan.problems).toEqual([]);
    expect(plan.creates.length).toBeGreaterThan(300);
    expect(new Set(plan.creates.map((create) => create.code)).size).toBe(plan.creates.length);
    expect(new Set(plan.creates.map((create) => create.name.toLowerCase())).size).toBe(plan.creates.length);
    expect(plan.creates.some((create) => /\[\[|\]\]/.test(create.approvalAuthority ?? ""))).toBe(false);
    expect(plan.creates.every((create) => create.sourceUrl === null || create.sourceUrl.startsWith("https://"))).toBe(true);
    for (const create of plan.creates) {
      if (create.kind === "STANDARD" && !create.catalogNumber) expect(["General Conference", "North American Division"]).toContain(create.approvalAuthority);
      else if (create.kind === "REGIONAL") expect(create.code.startsWith("REGIONAL-")).toBe(true);
    }
    for (const name of ["Respiratory System", "EVA", "Bicycle Maintenance"]) expect(plan.creates.map((create) => create.name)).toContain(name);
    const catalogNames = new Set(parseHonorCsv(read("docs/reference/imports/honors.csv")).map((honor) => honor.name.toLowerCase()));
    expect(plan.creates.filter((create) => catalogNames.has(create.name.toLowerCase()))).toEqual([]);
    // Catalog numbers come from AdventSource's own listing: each is unique and none repeats a number already in the main catalog.
    const numbers = plan.creates.map((create) => create.catalogNumber).filter(Boolean);
    expect(numbers.length).toBeGreaterThan(10);
    expect(new Set(numbers).size).toBe(numbers.length);
    const catalogNumbers = new Set(parseHonorCsv(read("docs/reference/imports/honors.csv")).map((honor) => honor.catalogNumber).filter(Boolean));
    expect(numbers.filter((number) => catalogNumbers.has(number as string))).toEqual([]);
    // The honor code field and the requirement import both stop at 40 characters.
    expect(plan.creates.filter((create) => create.code.length > 40).map((create) => create.code)).toEqual([]);
  });

  it("every requirement row in the shipped file passes the import checks, for the catalog and the regional honors together", () => {
    const catalog = planHonorSync(read("docs/reference/imports/honors.csv"), read("prisma/seed-data/honors/honor-facts.csv"), []);
    const regional = planRegionalSync(read("prisma/seed-data/honors/regional-honors.csv"), []);
    const honors = [...catalog.creates, ...regional.creates].map((create, index) => ({ id: `h${index}`, code: create.code, name: create.name }));
    const plan = planRequirementSync(read("prisma/seed-data/honors/honor-requirements.csv"), honors, []);
    expect(plan.problems).toEqual([]);
    expect(plan.adds.length).toBeGreaterThan(800);
  });
});

describe("the catalog sync leaves custom and regional honors alone", () => {
  it("never gives a custom honor a patch number or standard status when a catalog row has its name", () => {
    const stored = { id: "h1", code: "CUSTOM-SAMPLE-CRAFT", name: "Sample Craft", catalogNumber: null, category: null, skillLevel: null, yearIntroduced: null, approvalAuthority: null, answerKeyUrl: null, kind: "CUSTOM" as const };
    const csv = '"Code","Name","Description","Active","Catalog Number","Category"\n"SAMPLE-CRAFT","Sample Craft","","","005001","Nature"\n';
    const plan = planHonorSync(csv, null, [stored]);
    expect(plan.creates).toEqual([]);
    expect(plan.fills).toEqual([]);
    expect(plan.problems).toHaveLength(1);
  });
});

describe("patch orders leave regional and custom honors out", () => {
  it("reads only standard honors for needs and for the by-hand honor list", () => {
    expect(read("modules/honors/order-source.ts")).toContain('honor: { kind: "STANDARD" }');
    const orders = read("modules/club-orders/repository.ts");
    expect(orders).toContain('where: { isActive: true, kind: "STANDARD", clubSupplyItems: { none: {} } }');
    expect(orders).toContain('honor.kind !== "STANDARD"');
  });
});

describe("the one-time AdventSource number fix", () => {
  const sql = read("prisma/migrations/20270204110000_honor_adventsource_numbers/migration.sql");
  const updates = sql.split("\n").filter((line) => line.startsWith("UPDATE"));

  it("corrects eight honors by code, and only while the row still holds the old or a blank number", () => {
    expect(updates).toHaveLength(8);
    for (const line of updates) expect(line).toMatch(/WHERE "code" = '[A-Z-]+' AND \(?"catalogNumber"/);
    for (const code of ["KANZASHI", "TIE-DYE", "ABSEILING", "FOOD-CANNING", "HOUSEHOLD-BUDGETING", "EUCALYPTS", "KAYAKING", "ISLAND-FISHING"]) expect(sql).toContain(`'${code}'`);
  });
});
