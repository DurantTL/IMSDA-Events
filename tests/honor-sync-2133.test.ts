import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HONOR_CSV_HEADERS, HONOR_FACT_COLUMNS, HONOR_FACTS_CSV_HEADERS } from "@/modules/honors/catalog-csv";
import { type SyncExistingHonor, planHonorSync, planRequirementSync } from "@/modules/honors/honor-sync";
import { REQUIREMENT_CSV_HEADERS } from "@/modules/requirements/requirements-csv";
import { toCsv } from "@/modules/reporting/csv";

const WIKI = "https://wiki.pathfindersonline.org/w/AY_Honors/Sample_Knots/Requirements";

const catalog = (...rows: string[][]) => toCsv([[...HONOR_CSV_HEADERS, ...HONOR_FACT_COLUMNS], ...rows]);
// Code, Name, Description, Active, Catalog Number, Category, Skill Level, Year, Authority, Answer Key
const catalogRow = (code: string, name: string, number = "", category = "", facts: [string, string, string, string] = ["", "", "", ""]) => [code, name, "", "", number, category, ...facts];
const facts = (...rows: string[][]) => toCsv([[...HONOR_FACTS_CSV_HEADERS], ...rows]);
const requirements = (...rows: string[][]) => toCsv([[...REQUIREMENT_CSV_HEADERS], ...rows]);
const reqRow = (code: string, name: string, number: string, text: string, label = "", url = WIKI) => [code, name, "en", "2026-11-27", url, "CC BY-SA 3.0", "", number, label, text];

const stored = (over: Partial<SyncExistingHonor> & Pick<SyncExistingHonor, "id" | "code" | "name">): SyncExistingHonor => ({
  catalogNumber: null, category: null, skillLevel: null, yearIntroduced: null, approvalAuthority: null, answerKeyUrl: null, ...over,
});

describe("planHonorSync (#2133)", () => {
  it("creates an honor that no code or name matches, with the wiki facts for it", () => {
    const plan = planHonorSync(
      catalog(catalogRow("SAMPLE-KNOTS", "Sample Knots", "005001", "Nature")),
      facts(["SAMPLE-KNOTS", "Sample Knots", "2", "1950", "General Conference", "https://wiki.pathfindersonline.org/w/AY_Honors/Sample_Knots/Answer_Key"]),
      [],
    );
    expect(plan.creates).toEqual([expect.objectContaining({
      code: "SAMPLE-KNOTS", name: "Sample Knots", catalogNumber: "005001", isActive: true,
      skillLevel: 2, yearIntroduced: 1950, approvalAuthority: "General Conference",
      answerKeyUrl: "https://wiki.pathfindersonline.org/w/AY_Honors/Sample_Knots/Answer_Key",
    })]);
    expect(plan.fills).toEqual([]);
    expect(plan.problems).toEqual([]);
  });

  it("keeps a staff-edited name: the same code is never renamed and no second honor is made", () => {
    const plan = planHonorSync(catalog(catalogRow("SAMPLE-KNOTS", "Sample Knots")), null, [stored({ id: "h1", code: "SAMPLE-KNOTS", name: "Knots (renamed by staff)" })]);
    expect(plan.creates).toEqual([]);
    expect(plan.fills).toEqual([]);
    expect(plan.unchanged).toBe(1);
  });

  it("does not create a duplicate when the name matches under a different code, or with a stray zero-width space", () => {
    const plan = planHonorSync(
      catalog(catalogRow("KNOTS-2", "  sample   KNOTS "), catalogRow("MENTAL", "​Adolescent Mental Health Response")),
      null,
      [stored({ id: "h1", code: "SAMPLE-KNOTS", name: "Sample Knots" }), stored({ id: "h2", code: "AMHR", name: "Adolescent Mental Health Response" })],
    );
    expect(plan.creates).toEqual([]);
  });

  it("skips a repeat of a code or name earlier in the file", () => {
    const plan = planHonorSync(catalog(catalogRow("A-ONE", "Alpha"), catalogRow("A-ONE", "Alpha again"), catalogRow("A-TWO", "alpha")), null, []);
    expect(plan.creates.map((create) => create.code)).toEqual(["A-ONE"]);
    expect(plan.unchanged).toBe(2);
  });

  it("fills a blank catalog number or category but never replaces one", () => {
    const plan = planHonorSync(
      catalog(catalogRow("A-ONE", "Alpha", "005001", "Nature"), catalogRow("B-ONE", "Beta", "005002", "Recreation")),
      null,
      [stored({ id: "h1", code: "A-ONE", name: "Alpha" }), stored({ id: "h2", code: "B-ONE", name: "Beta", catalogNumber: "009999", category: "NATURE" })],
    );
    expect(plan.fills).toEqual([expect.objectContaining({ honorId: "h1", catalogNumber: "005001", category: "NATURE" })]);
  });

  it("keeps a staff-set fact and fills a blank one", () => {
    const plan = planHonorSync(
      catalog(catalogRow("A-ONE", "Alpha"), catalogRow("B-ONE", "Beta")),
      facts(["A-ONE", "Alpha", "1", "1960", "General Conference", ""], ["B-ONE", "Beta", "3", "1970", "North American Division", ""]),
      [
        stored({ id: "h1", code: "A-ONE", name: "Alpha", skillLevel: 3, yearIntroduced: 1999 }),
        stored({ id: "h2", code: "B-ONE", name: "Beta", skillLevel: 2, yearIntroduced: 1980, approvalAuthority: "North American Division" }),
      ],
    );
    expect(plan.fills).toEqual([{ honorId: "h1", code: "A-ONE", approvalAuthority: "General Conference" }]);
  });

  it("is idempotent: once everything is stored, a second plan changes nothing", () => {
    const first = planHonorSync(catalog(catalogRow("A-ONE", "Alpha", "005001", "Nature")), facts(["A-ONE", "Alpha", "1", "1960", "General Conference", ""]), []);
    const create = first.creates[0]!;
    const second = planHonorSync(
      catalog(catalogRow("A-ONE", "Alpha", "005001", "Nature")),
      facts(["A-ONE", "Alpha", "1", "1960", "General Conference", ""]),
      [stored({ id: "h1", code: create.code, name: create.name, catalogNumber: create.catalogNumber, category: create.category, skillLevel: create.skillLevel, yearIntroduced: create.yearIntroduced, approvalAuthority: create.approvalAuthority })],
    );
    expect(second.creates).toEqual([]);
    expect(second.fills).toEqual([]);
  });

  it("reports an invalid row and stores nothing from it", () => {
    const plan = planHonorSync(
      catalog(catalogRow("A-ONE", "Alpha", "", "", ["9", "", "", ""]), catalogRow("B-ONE", "Beta", "", "", ["", "", "", "https://example.com/answers"])),
      null,
      [],
    );
    expect(plan.creates).toEqual([]);
    expect(plan.problems.map((problem) => problem.label)).toEqual(["A-ONE", "B-ONE"]);
  });

  it("reports an unreadable file instead of throwing", () => {
    const plan = planHonorSync("", null, []);
    expect(plan.creates).toEqual([]);
    expect(plan.problems).toHaveLength(1);
  });
});

describe("planRequirementSync (#2133)", () => {
  const honors = [{ id: "h1", code: "SAMPLE-KNOTS", name: "Sample Knots" }, { id: "h2", code: "OTHER", name: "Other Honor" }];
  const knots = [reqRow("SAMPLE-KNOTS", "Sample Knots", "1", "Tie a sample hitch."), reqRow("SAMPLE-KNOTS", "Sample Knots", "2", "Do the following:"), reqRow("SAMPLE-KNOTS", "Sample Knots", "2", "Tie a bowline.", "a")];

  it("adds a set for an honor that has none", () => {
    const plan = planRequirementSync(requirements(...knots), honors, []);
    expect(plan.adds).toHaveLength(1);
    expect(plan.adds[0]).toMatchObject({ honorId: "h1", language: "en", action: "ADD", requirementCount: 2 });
    expect(plan.kept).toBe(0);
  });

  it("keeps a set staff imported, even when the text differs", () => {
    const plan = planRequirementSync(requirements(...knots), honors, [{ honorId: "h1", language: "en" }]);
    expect(plan.adds).toEqual([]);
    expect(plan.kept).toBe(1);
  });

  it("adds a language the honor has no current set in", () => {
    const spanishLess = planRequirementSync(requirements(...knots), honors, [{ honorId: "h1", language: "es" }]);
    expect(spanishLess.adds).toHaveLength(1);
  });

  it("finds an honor by name when its code differs, and counts an honor that isn't stored", () => {
    const plan = planRequirementSync(
      requirements(...knots.map((row) => [...row].map((cell, index) => (index === 0 ? "KNOTS-WIKI" : cell))), reqRow("GONE", "Not Stored", "1", "Something.")),
      honors,
      [],
    );
    expect(plan.adds).toHaveLength(1);
    expect(plan.adds[0]!.honorId).toBe("h1");
    expect(plan.unmatched).toBe(1);
  });

  it("skips and reports a bad group: a source that isn't recorded, and numbering out of order", () => {
    const plan = planRequirementSync(
      requirements(
        reqRow("SAMPLE-KNOTS", "Sample Knots", "1", "Tie a sample hitch.", "", "https://example.com/page"),
        reqRow("OTHER", "Other Honor", "1", "First."),
        reqRow("OTHER", "Other Honor", "3", "Third, skipping the second."),
      ),
      honors,
      [],
    );
    expect(plan.adds).toEqual([]);
    expect(plan.problems).toHaveLength(2);
  });

  it("is idempotent: with the sets stored, a second plan adds nothing", () => {
    const first = planRequirementSync(requirements(...knots), honors, []);
    const second = planRequirementSync(requirements(...knots), honors, first.adds.map((step) => ({ honorId: step.honorId!, language: step.language })));
    expect(second.adds).toEqual([]);
    expect(second.kept).toBe(1);
  });

  it("reports an unreadable file instead of throwing", () => {
    expect(planRequirementSync("", honors, []).problems).toHaveLength(1);
    expect(planRequirementSync(null, honors, [])).toEqual({ adds: [], kept: 0, unmatched: 0, problems: [] });
  });
});

describe("the shipped honor files (#2133)", () => {
  const read = (relative: string) => {
    try {
      return readFileSync(path.join(process.cwd(), relative), "utf8");
    } catch {
      return null;
    }
  };
  const catalogFile = read("docs/reference/imports/honors.csv");
  const factsFile = read("prisma/seed-data/honors/honor-facts.csv");
  const requirementsFile = read("prisma/seed-data/honors/honor-requirements.csv");

  it("ships all three files and the notice", () => {
    expect(catalogFile).not.toBeNull();
    expect(factsFile).not.toBeNull();
    expect(requirementsFile).not.toBeNull();
    expect(read("prisma/seed-data/honors/NOTICE.md")).toContain("CC BY-SA 3.0");
  });

  it("plans into an empty catalog with no invalid row and every honor created once", () => {
    const plan = planHonorSync(catalogFile, factsFile, []);
    expect(plan.problems).toEqual([]);
    expect(plan.creates.length).toBeGreaterThan(500);
    expect(new Set(plan.creates.map((create) => create.code)).size).toBe(plan.creates.length);
    expect(plan.creates.some((create) => create.name.includes("​"))).toBe(false);
  });

  it("gives the shipped requirement text to the honors it creates; a group that fails the staff import's checks is reported, never stored", () => {
    const honorPlan = planHonorSync(catalogFile, factsFile, []);
    const honors = honorPlan.creates.map((create, index) => ({ id: `h${index}`, code: create.code, name: create.name }));
    const plan = planRequirementSync(requirementsFile, honors, []);
    expect(plan.adds.length).toBeGreaterThan(400);
    // Every report is a numbering or duplicate-row problem; none is about a source, license or language the file shouldn't use.
    expect(plan.problems.filter((problem) => /Source URL|License|Only .* text/.test(problem.message))).toEqual([]);
    expect(plan.problems.length).toBeLessThan(plan.adds.length / 10);
  });
});
