import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildHonorsGridPreview, summarizeHonorsGrid, type GridRosterMember } from "@/modules/honors/grid-import-domain";
import { HONORS_GRID_MAX_BYTES, readHonorsGridFile } from "@/modules/honors/grid-import-file";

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
    expect(summarizeHonorsGrid(result, nothing, roster)).toEqual({ newRecords: 1, alreadyCompleted: 1, inProgress: 1, notIncluded: 0, totalMarks: 3 });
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
    expect(summarizeHonorsGrid(result, nothing, roster)).toMatchObject({ newRecords: 0, notIncluded: 1 });
    expect(summarizeHonorsGrid(result, { people: { "j example": "m3" }, honors: { knots: "knots" } }, roster)).toMatchObject({ newRecords: 1, notIncluded: 0 });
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

  it("refuses a file with no grid", () => {
    expect(() => preview([["Name", "Phone"], ["Sam Sample", "(515) 555-0100"]])).toThrow(/No honors grid/);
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
    expect(readHonorsGridFile(bytes)).toEqual([{ name: "Friend & Ranger", matrix: [["Name", "Birds"], ["Sam Sample", "X"]] }]);
  });

  it("reads a CSV", () => {
    expect(readHonorsGridFile(new TextEncoder().encode("﻿Name,Birds\nSam Sample,X\n"))[0]!.matrix).toEqual([["Name", "Birds"], ["Sam Sample", "X"]]);
  });

  it("refuses empty, oversized and unreadable files", () => {
    expect(() => readHonorsGridFile(new Uint8Array(0))).toThrow(/empty/);
    expect(() => readHonorsGridFile(new Uint8Array(HONORS_GRID_MAX_BYTES + 1))).toThrow(/2 MB/);
    expect(() => readHonorsGridFile(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]))).toThrow(/could not be read/);
    expect(() => readHonorsGridFile(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]))).toThrow(/could not be read/);
  });
});
