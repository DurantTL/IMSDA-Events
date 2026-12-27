import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildArchiveEntries, buildHonorsGridPreview, defaultMeaning, summarizeHonorsGrid, type GridRosterMember } from "@/modules/honors/grid-import-domain";
import { closeHonor, closeName, honorWords, withinOneEdit } from "@/modules/honors/grid-match-domain";
import { HONORS_GRID_MAX_BYTES, readHonorsGridFile } from "@/modules/honors/grid-import-file";
import { readXlsxMatrices } from "@/modules/imports/xlsx-reader";

// Synthetic names only.
const honors = [
  { id: "birds", code: "BIRDS", name: "Birds" },
  { id: "birds-adv", code: "BIRDS-ADV", name: "Birds, Advanced" },
  { id: "knots", code: "KNOTS", name: "Knot Tying" },
  { id: "camping", code: "CAMP1", name: "Camping Skills I" },
];
const roster: GridRosterMember[] = [
  { memberId: "m1", firstName: "Sam", lastName: "Sample", honors: [{ honorId: "birds", status: "COMPLETED" }] },
  { memberId: "m2", firstName: "Riley", lastName: "Test", honors: [{ honorId: "knots", status: "IN_PROGRESS" }] },
  { memberId: "m3", firstName: "Jordan", lastName: "Example", honors: [] },
];

const preview = (matrix: string[][]) => buildHonorsGridPreview([{ name: "Sheet 1", matrix }], honors, roster);
const nothing = { people: {}, honors: {} };
const ticked = { X: "HAS" } as const;

describe("honors spreadsheet preview", () => {
  it("reads names down the side under a title row and matches exactly", () => {
    const result = preview([
      ["Example Club honors"],
      ["Name", "birds", "Knot Tying", "Notes"],
      ["Sam Sample", "X", "x", "new this year"],
      ["Test, Riley", "", "✓", ""],
      ["Total", "1", "2", ""],
    ]);
    expect(result.honors.map((honor) => honor.honorId)).toEqual(["birds", "knots"]);
    expect(result.people.map((person) => person.memberId)).toEqual(["m1", "m2"]);
    expect(summarizeHonorsGrid(result, nothing, roster, ticked)).toMatchObject({ newRecords: 2, alreadyCompleted: 1, alreadyInProgress: 0, notIncluded: 0, duplicates: 0, totalMarks: 3 });
  });

  it("reads honors down the side and names across the top", () => {
    const result = preview([
      ["Honor", "Sam Sample", "Jordan Example"],
      ["Knot Tying", "X", ""],
      ["Camping Skills I", "", "X"],
    ]);
    expect(result.people.map((person) => [person.memberId, person.honorKeys])).toEqual([["m1", ["knot tying"]], ["m3", ["camping skills i"]]]);
  });

  it("joins first and last name columns", () => {
    const result = preview([["Last Name", "First Name", "Birds"], ["Example", "Jordan", "X"]]);
    expect(result.people[0]).toMatchObject({ label: "Jordan Example", memberId: "m3" });
  });

  it("only suggests a loose match, and counts it once the director picks it", () => {
    const result = preview([["Name", "Knots", "Birds"], ["J. Example", "X", "yes"]]);
    const [knots] = result.honors;
    expect(knots).toMatchObject({ label: "Knots", honorId: null, suggestions: expect.arrayContaining(["knots"]) });
    expect(result.people[0]).toMatchObject({ memberId: null, suggestions: ["m3"] });
    expect(result.otherValues).toEqual(["yes"]);
    expect(summarizeHonorsGrid(result, nothing, roster, ticked)).toMatchObject({ newRecords: 0, notIncluded: 1 });
    expect(summarizeHonorsGrid(result, { people: { "j example": "m3" }, honors: { knots: "knots" } }, roster, ticked)).toMatchObject({ newRecords: 1, notIncluded: 0 });
  });

  it("does not choose between two roster members with one name", () => {
    const twins = [...roster, { memberId: "m4", firstName: "Sam", lastName: "Sample", honors: [] }];
    const result = buildHonorsGridPreview([{ name: "Sheet 1", matrix: [["Name", "Birds"], ["Sam Sample", "X"]] }], honors, twins);
    expect(result.people[0]).toMatchObject({ memberId: null, suggestions: ["m1", "m4"] });
  });

  it("merges one tab per class and names a tab with no grid", () => {
    const result = buildHonorsGridPreview([
      { name: "Friend", matrix: [["Name", "Birds"], ["Jordan Example", "X"]] },
      { name: "Companion", matrix: [["Name", "Knot Tying"], ["Jordan Example", "X"]] },
      { name: "Readme", matrix: [["Ask the director about this file"]] },
    ], honors, roster);
    expect(result.people).toHaveLength(1);
    expect(result.people[0]!.honorKeys).toEqual(["birds", "knot tying"]);
    expect(result.sheets.map((sheet) => sheet.read)).toEqual([true, true, false]);
  });

  it("keeps two rows with one name apart and matches neither", () => {
    const result = preview([["Name", "Birds", "Knot Tying"], ["Sam Sample", "X", ""], ["Sample, Sam", "", "X"]]);
    expect(result.people).toHaveLength(2);
    expect(result.people.map((person) => [person.memberId, person.repeated, person.suggestions])).toEqual([[null, true, ["m1"]], [null, true, ["m1"]]]);
    expect(summarizeHonorsGrid(result, nothing, roster, ticked)).toMatchObject({ notIncluded: 2, newRecords: 0 });
  });

  it("counts two names pointed at one member once, and says so", () => {
    const result = preview([["Name", "Knot Tying"], ["Jordan Example", "X"], ["J Example", "X"]]);
    expect(summarizeHonorsGrid(result, { people: { "j example": "m3" }, honors: {} }, roster, ticked)).toMatchObject({ newRecords: 1, duplicates: 1, totalMarks: 2 });
  });

  it("works out honors down the side when only one name matches exactly", () => {
    const result = preview([["Honor", "Sam Sample", "Jordan Example"], ["Knots", "X", ""], ["Birds", "", "X"], ["Camping", "X", "X"]]);
    expect(result.people.map((person) => person.memberId)).toEqual(["m1", "m3"]);
    expect(result.honors.map((honor) => honor.label)).toEqual(["Knots", "Birds", "Camping"]);
    // The same grid with no corner word: the roster names settle it.
    expect(preview([["", "Sam Sample", "Jordan Example"], ["Knots", "X", ""], ["Birds", "", "X"]]).people.map((person) => person.memberId)).toEqual(["m1", "m3"]);
  });

  it("asks rather than guesses when nothing shows which way the sheet runs", () => {
    expect(() => preview([["", "Birds"], ["Knot Tying", "X"]])).toThrow(/which way/);
  });

  it("reads across the top under a banner that says Honors", () => {
    const result = preview([["", "Honors", "", ""], ["", "Birds", "Knot Tying", "Camping Skills I"], ["Sam Sample", "X", "", ""], ["Jordan Example", "", "X", ""]]);
    expect(result.people.map((person) => person.memberId)).toEqual(["m1", "m3"]);
  });

  it("reads across the top under an Honors banner with first names only", () => {
    const result = preview([["", "Honors", "", ""], ["", "Birds", "Knot Tying", "Camping Skills I"], ["Sam", "X", "", ""], ["Jordan", "", "X", ""]]);
    expect(result.people.map((person) => person.label)).toEqual(["Sam", "Jordan"]);
  });

  it("counts an unmarked row toward a repeated name", () => {
    const result = preview([["Name", "Birds"], ["Sam Sample", ""], ["Sam Sample", "X"]]);
    expect(result.people.map((person) => [person.memberId, person.repeated])).toEqual([[null, true]]);
  });

  it("skips rows with no marks and a numbering column", () => {
    const result = preview([["#", "Pathfinder names", "Birds"], ["", "Friend", ""], ["1", "Jordan Example", "X"]]);
    expect(result.people).toHaveLength(1);
    expect(result.people[0]!.memberId).toBe("m3");
  });

  it("stays quick with many long, unmatched titles", () => {
    const catalog = Array.from({ length: 900 }, (_, index) => ({ id: `h${index}`, code: `C${index}`, name: `Synthetic Wilderness Skill Number ${index}` }));
    const header = ["Name", "Synthetic Wilderness Skill Number 1", ...Array.from({ length: 298 }, (_, index) => `abcdefgh ijklmnop qrstuvwx ${index}`)];
    const started = performance.now();
    const result = buildHonorsGridPreview([{ name: "Sheet 1", matrix: [header, ["Sam Sample", ...header.slice(1).map(() => "X")]] }], catalog, roster);
    expect(result.honors).toHaveLength(299);
    expect(performance.now() - started).toBeLessThan(3_000);
  });

  it("reads a club sheet with a key, honor banners, hidden rows and count rows", () => {
    const matrix = [
      ["", "U N I F O R M", "M I S C E L L A N E O U S   H O N O R S", "", "", "A W A R D S"],
      ["Name", "Birds", "Birds", "Knot Tying", "Honor Total", "Camping Skills I"],
      ["Jordan Example", "1", "2", "1", "2", "2"],
      ["Sam Sample", "", "?", "Needs, order elsewhere", "1", ""],
      ["Riley Test", "", "2", "", "1", ""],
      ["# to Order", "", "3", "1", "", ""],
      ["", "(2)", "=", "Has"],
      ["", "(1)", "=", "Needs"],
      ["", "(0)", "=", "Had"],
    ];
    const result = buildHonorsGridPreview([
      { name: "Honors", matrix, hidden: new Set([4]) },
      { name: "Backup V1", matrix },
    ], honors, roster);
    expect(result.sheets.map((sheet) => sheet.read)).toEqual([true, false]);
    expect(result.honors.map((honor) => honor.label)).toEqual(["Birds", "Knot Tying"]);
    expect(result.people.map((person) => person.label)).toEqual(["Jordan Example", "Sam Sample", "Riley Test"]);
    expect(result.hiddenRows).toBe(1);
    expect(result.codes).toEqual([{ code: "2", count: 2, keyLabel: "Has" }, { code: "1", count: 2, keyLabel: "Needs" }, { code: "?", count: 1, keyLabel: "" }]);
    expect(result.codes.map((entry) => defaultMeaning(entry.keyLabel))).toEqual(["HAS", "NEEDS", ""]);
    expect(defaultMeaning("Had")).toBe("");
    const summary = summarizeHonorsGrid(result, nothing, roster, { "2": "HAS", "1": "NEEDS" });
    expect(summary).toMatchObject({ newRecords: 4, toOrder: 2, notIncluded: 1, totalMarks: 5 });
    expect(summary.records).toContainEqual({ memberId: "m3", honorId: "birds", meaning: "HAS" });
  });

  it("saves nothing for a mark until the director says what it means, and keeps the strongest of two", () => {
    const result = preview([["Name", "Knot Tying"], ["Jordan Example", "X"]]);
    expect(summarizeHonorsGrid(result, nothing, roster, {})).toMatchObject({ newRecords: 0, notIncluded: 1, records: [] });
  });

  it("refuses a file with no grid", () => {
    expect(() => preview([["Name", "Phone"], ["Sam Sample", "(515) 555-0100"]])).toThrow(/No honors grid/);
  });
});

describe("close matches", () => {
  const words = (text: string) => honorWords(text);

  it("allows one edit and no more", () => {
    expect(["jordan", "jordon", "jrodan", "jorda", "jordaan"].every((word) => withinOneEdit("jordan", word))).toBe(true);
    expect(["jordin x", "gordon", "jadron"].some((word) => withinOneEdit("jordan", word))).toBe(false);
  });

  it("accepts a nickname or one misspelling, not two or a short look-alike", () => {
    const member = { first: "katherine", last: "example" };
    expect(closeName({ first: "katie", last: "example" }, member)).toBe(true);
    expect(closeName({ first: "katherine", last: "exmaple" }, member)).toBe(true);
    expect(closeName({ first: "katie", last: "exmaple" }, member)).toBe(true);
    for (const [typed, real] of [["mark", "mary"], ["eric", "erica"], ["julia", "julie"], ["daniel", "daniela"], ["beth", "eliza"]]) {
      expect(closeName({ first: typed!, last: "example" }, { first: real!, last: "example" }), `${typed} ${real}`).toBe(false);
    }
    expect(closeName({ first: "john", last: "hall" }, { first: "john", last: "hill" })).toBe(false);
    expect(closeName({ first: "kathrine", last: "exmaple" }, member)).toBe(false);
    expect(closeName({ first: "ana", last: "lee" }, { first: "ava", last: "lee" })).toBe(false);
    expect(closeName({ first: "katie", last: "" }, member)).toBe(false);
  });

  it("matches shortened and misspelled honors but never across levels or Advanced", () => {
    expect(closeHonor(words("camp skills 1"), words("camping skills i"))).toBe(true);
    expect(closeHonor(words("knot tieing"), words("knot tying"))).toBe(false);
    expect(closeHonor(words("knot tyng"), words("knot tying"))).toBe(true);
    expect(closeHonor(words("bird adv"), words("birds advanced"))).toBe(true);
    expect(closeHonor(words("birds"), words("birds advanced"))).toBe(false);
    expect(closeHonor(words("camping skills 2"), words("camping skills i"))).toBe(false);
  });

  it("offers nothing for a short title that may mean a longer honor or a different one", () => {
    const catalog = ["Weather", "Leather Craft", "Waterfalls", "Water Science", "Caving", "Wood Carving", "Woodworking"].map((name) => ({ id: name, code: name, name }));
    const result = buildHonorsGridPreview([{ name: "S", matrix: [["Name", "Leather", "Water", "Carving", "Wood", "Weathr"], ["Sam Sample", "X", "X", "X", "X", "X"]] }], catalog, roster);
    expect(result.honors.map((honor) => honor.closeId)).toEqual([null, null, null, null, "Weather"]);
  });

  it("offers one member to neither of two rows", () => {
    const list = [{ memberId: "h", firstName: "Katherine", lastName: "Example", honors: [] }];
    const result = buildHonorsGridPreview([{ name: "S", matrix: [["Name", "Birds"], ["Katie Example", "X"], ["Kathy Example", "X"]] }], honors, list);
    expect(result.people.map((person) => person.closeId)).toEqual([null, null]);
  });

  it("leaves an attendance tab alone when another tab names honors", () => {
    const result = buildHonorsGridPreview([
      { name: "Honors", matrix: [["Name", "Birds"], ["Sam Sample", "X"]] },
      { name: "Attendance", matrix: [["Name", "Week 1", "Dues"], ["Riley Test", "X", "X"]] },
    ], honors, roster);
    expect(result.honors).toHaveLength(1);
    expect(result.sheets.map((sheet) => sheet.read)).toEqual([true, false]);
  });

  it("passes over a banner to the real Name row when no title is spelled exactly", () => {
    const result = preview([["Pathfinders", "Notes"], ["", "X"], ["Name", "Knot Tyng", "Camping Skill 1"], ["Sam Sample", "X", "X"]]);
    expect(result.honors.map((honor) => honor.label)).toEqual(["Knot Tyng", "Camping Skill 1"]);
  });

  it("offers a close match without choosing it", () => {
    const result = preview([["Name", "Knot Tyng", "Camping Skill 1"], ["Jordon Example", "X", "X"]]);
    expect(result.honors.map((honor) => [honor.honorId, honor.closeId])).toEqual([[null, "knots"], [null, "camping"]]);
    expect(result.people[0]).toMatchObject({ memberId: null, closeId: "m3", suggestions: ["m3"] });
    expect(summarizeHonorsGrid(result, nothing, roster, ticked)).toMatchObject({ newRecords: 0, notIncluded: 2 });
  });

  it("offers nothing when two fit, or when the member already has an exact row", () => {
    const twins = [...roster, { memberId: "m4", firstName: "Jordyn", lastName: "Example", honors: [] }];
    const two = buildHonorsGridPreview([{ name: "Sheet 1", matrix: [["Name", "Birds"], ["Jordon Example", "X"]] }], honors, twins);
    expect(two.people[0]!.closeId).toBeNull();
    const taken = preview([["Name", "Birds"], ["Jordan Example", "X"], ["Jordon Example", "X"]]);
    expect(taken.people[1]).toMatchObject({ memberId: null, closeId: null });
  });
});

/** A stored-and-deflated ZIP, enough of an .xlsx for the reader. */
function zip(files: Record<string, string>) {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(text), 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(central, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const centralBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, centralBytes, end]));
}

const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;

describe("reading an honors spreadsheet file", () => {
  it("reads each Excel tab with its tab name", () => {
    const bytes = zip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="Friend &amp; Ranger" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1">${cell("A1", "Name")}${cell("B1", "Birds")}</row><row r="2">${cell("A2", "Sam Sample")}${cell("B2", "X")}</row></sheetData></worksheet>`,
    });
    expect(readHonorsGridFile(bytes)).toEqual([{ name: "Friend & Ranger", matrix: [["Name", "Birds"], ["Sam Sample", "X"]], hidden: new Set() }]);
  });

  it("reads a CSV", () => {
    expect(readHonorsGridFile(new TextEncoder().encode("﻿Name,Birds\nSam Sample,X\n"))[0]!.matrix).toEqual([["Name", "Birds"], ["Sam Sample", "X"]]);
  });

  it("refuses a grid too large to work through, and cuts very long cells", () => {
    const csv = (text: string) => readHonorsGridFile(new TextEncoder().encode(text));
    expect(() => csv(`${"a,".repeat(1_200)}b\n`)).toThrow(/too big/);
    expect(() => csv("a\n".repeat(2_001))).toThrow(/too big/);
    expect(() => csv(`${"a,".repeat(999)}b\n${"c\n".repeat(600)}`)).toThrow(/too big/);
    expect(csv(`Name,${"n".repeat(5_000)}\n`)[0]!.matrix[0]![1]).toHaveLength(200);
  });

  it("stops reading a workbook that is too large, and ignores blank formatted cells", () => {
    const sheet = (rows: string) => ({ "xl/workbook.xml": "<workbook/>", "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${rows}</sheetData></worksheet>` });
    const many = Array.from({ length: 2_001 }, (_, index) => `<row r="${index + 1}">${cell(`A${index + 1}`, "a")}</row>`).join("");
    expect(() => readHonorsGridFile(zip(sheet(many)))).toThrow(/too big/);
    expect(() => readHonorsGridFile(zip(sheet(`<row r="1">${cell("BAA1", "far")}</row>`)))).toThrow(/too big/);
    const blank = Array.from({ length: 3_000 }, (_, index) => `<row r="${index + 2}"><c r="KP${index + 2}" s="1"/></row>`).join("");
    expect(readHonorsGridFile(zip(sheet(`<row r="1">${cell("A1", "Name")}</row>${blank}`)))[0]!.matrix).toEqual([["Name"]]);
  });

  it("keeps a mark in its column when cells carry no reference and some are blank", () => {
    const bare = (text: string) => `<c t="inlineStr"><is><t>${text}</t></is></c>`;
    const files = { "xl/workbook.xml": "<workbook/>", "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row>${bare("Name")}${bare("Birds")}${bare("Knot Tying")}</row><row>${bare("Sam Sample")}<c/>${bare("X")}</row></sheetData></worksheet>` };
    expect(readHonorsGridFile(zip(files))[0]!.matrix[1]).toEqual(["Sam Sample", "", "X"]);
  });

  it("refuses a workbook with too many tabs", () => {
    const files: Record<string, string> = { "xl/workbook.xml": "<workbook/>" };
    for (let index = 1; index <= 31; index += 1) files[`xl/worksheets/sheet${index}.xml`] = "<worksheet/>";
    expect(() => readHonorsGridFile(zip(files))).toThrow(/more than 30 tabs/);
  });

  it("reads a CSV saved in Excel's Western encoding", () => {
    expect(readHonorsGridFile(new Uint8Array([0x4e, 0x61, 0x6d, 0x65, 0x2c, 0x52, 0x65, 0x6e, 0xe9, 0x0a]))[0]!.matrix).toEqual([["Name", "Ren\u00e9"]]);
  });

  it("notes hidden rows and reads a workbook holding many pictures", () => {
    const files: Record<string, string> = { "xl/workbook.xml": "<workbook/>", "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1">${cell("A1", "Name")}</row><row r="2" hidden="1">${cell("A2", "Sam Sample")}</row></sheetData></worksheet>` };
    for (let index = 0; index < 300; index += 1) files[`xl/media/image${index}.png`] = "x";
    expect([...readHonorsGridFile(zip(files))[0]!.hidden!]).toEqual([1]);
  });

  it("refuses empty, oversized and unreadable files", () => {
    expect(() => readHonorsGridFile(new Uint8Array(0))).toThrow(/empty/);
    expect(() => readHonorsGridFile(new Uint8Array(HONORS_GRID_MAX_BYTES + 1))).toThrow(/5 MB/);
    expect(() => readHonorsGridFile(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow(/could not be read/);
    expect(() => readHonorsGridFile(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]))).toThrow(/could not be read/);
  });
});

describe("what counts as earned", () => {
  it("presets only plain key words and plain written Needs", () => {
    expect([defaultMeaning("Has"), defaultMeaning("Needs patch"), defaultMeaning("Has not started"), defaultMeaning("Needs to finish")]).toEqual(["HAS", "NEEDS", "", ""]);
    const result = preview([["Name", "Birds", "Knot Tying"], ["Jordan Example", "Needs 2 more requirements", "Needs"], ["", "(1)", "=", "Needs"]]);
    expect(result.otherValues).toEqual(["Needs 2 more requirements"]);
    expect(result.people[0]!.marks).toEqual([{ honorKey: "knot tying", code: "1" }]);
  });
});

describe("the shared workbook reader", () => {
  it("allows styled empty cells past a narrow column limit, and reads hidden written as true", () => {
    const blank = Array.from({ length: 100 }, () => "<c s=\"1\"/>").join("");
    const bytes = zip({ "xl/workbook.xml": "<workbook/>", "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1">${cell("A1", "Name")}</row><row r="2" hidden="true">${cell("A2", "Sam Sample")}${blank}</row></sheetData></worksheet>` });
    const [sheet] = readXlsxMatrices(bytes, { maxRows: 10, maxColumns: 80, hiddenRows: true });
    expect(sheet!.matrix).toEqual([["Name"], ["Sam Sample"]]);
    expect([...sheet!.hidden]).toEqual([1]);
  });
});

describe("past members on hidden rows", () => {
  const matrix = [["Name", "Birds", "Knot Tying"], ["Jordan Example", "X", ""], ["Morgan Former", "X", "X"], ["Riley Test", "", "X"], ["Jordan Example", "", "X"]];
  const result = buildHonorsGridPreview([{ name: "S", matrix, hidden: new Set([2, 3, 4]) }], honors, roster);

  it("offers only people who aren't on the roster, and saves a hidden roster name like any other", () => {
    expect(result.past.map((person) => person.label)).toEqual(["Morgan Former"]);
    expect(result.people.map((person) => [person.label, person.memberId])).toEqual([["Jordan Example", "m3"], ["Riley Test", "m2"]]);
  });

  it("keeps only earned honors for the archive", () => {
    expect(buildArchiveEntries(result.past, result, {}, { X: "HAS" })).toEqual([{ name: "Morgan Former", honorIds: ["birds", "knots"] }]);
    expect(buildArchiveEntries(result.past, result, {}, { X: "IN_PROGRESS" })).toEqual([]);
    expect(buildArchiveEntries(result.past, result, {}, {})).toEqual([]);
  });
});

describe("hidden rows that are, or may be, current members", () => {
  const read = (matrix: string[][], hidden: number[]) => buildHonorsGridPreview([{ name: "S", matrix, hidden: new Set(hidden) }], honors, roster);

  it("keeps a hidden row's marks when the visible row is empty or has other marks", () => {
    const empty = read([["Name", "Birds", "Knot Tying"], ["Jordan Example", "X", "X"], ["Jordan Example", "", ""], ["Sam Sample", "X", ""]], [1]);
    expect(empty.people.find((person) => person.memberId === "m3")?.honorKeys).toEqual(["birds", "knot tying"]);
    const other = read([["Name", "Birds", "Knot Tying"], ["Jordan Example", "X", ""], ["Jordan Example", "", "X"]], [1]);
    expect(other.people.map((person) => [person.memberId, person.honorKeys])).toEqual([["m3", ["knot tying", "birds"]]]);
    expect([...empty.past, ...other.past]).toEqual([]);
  });

  it("offers a misspelled or reversed current name for matching, not for the archive", () => {
    const result = read([["Name", "Birds"], ["Sam Sample", "X"], ["Jordon Example", "X"], ["Test Riley", "X"]], [2, 3]);
    expect(result.past).toEqual([]);
    expect(result.people.map((person) => person.label)).toEqual(["Sam Sample", "Jordon Example", "Test Riley"]);
  });

  it("offers a first name or initial of a current member for matching", () => {
    const result = read([["Name", "Birds"], ["Sam Sample", "X"], ["Jordan", "X"], ["Jordan E", "X"], ["J Example", "X"]], [2, 3, 4]);
    expect(result.past).toEqual([]);
    expect(result.people).toHaveLength(4);
  });

  it("flags a past name on two rows", () => {
    const result = read([["Name", "Birds"], ["Sam Sample", "X"], ["Morgan Former", "X"], ["Morgan Former", "X"]], [2, 3]);
    expect(result.past.map((person) => [person.label, person.repeated])).toEqual([["Morgan Former", true]]);
  });
});
