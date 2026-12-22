import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The YMMS move for one Adventurer club (#842). Invented names only; no real export is used. */

type Member = { clubYear?: string; reportedAge?: number | null; id: string; firstName: string; lastName: string; birthDate: string; attendeeType: string; gender: string | null; classLevel: string | null; birthDateNeeded: boolean; role: string };

const mocks = vi.hoisted(() => ({
  club: null as Record<string, unknown> | null,
  members: [] as Array<Record<string, unknown>>,
  add: vi.fn(),
  update: vi.fn(),
  writeAuditLog: vi.fn(),
  requireClubsAdministration: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  logError: vi.fn(),
}));

const members = () => mocks.members as unknown as Member[];
const inYear = (year: string) => members().filter((member) => (member.clubYear ?? "2026-27") === year);
const client = {
  organization: { findUnique: () => Promise.resolve(mocks.club) },
  $executeRaw: () => Promise.resolve(0),
  $transaction: (work: (tx: unknown) => unknown) => work(client),
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));
vi.mock("@/lib/logger", async (original) => ({ ...(await original<Record<string, unknown>>()), logError: mocks.logError }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/background-checks/refresh-after-write", () => ({ refreshBackgroundCheckMatchesSafely: vi.fn() }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/organizations/access", () => ({ requireClubsAdministration: mocks.requireClubsAdministration }));
vi.mock("@/modules/club-rosters/repository", () => ({
  RosterOperationError: class RosterOperationError extends Error {},
  listRoster: (_org: string, year: string) => Promise.resolve(inYear(year).map((member) => ({ ...member }))),
  listRosterDuplicates: (_org: string, year: string, first: string, last: string, birthDate: string) =>
    Promise.resolve(inYear(year).filter((member) => member.firstName === first && member.lastName === last && member.birthDate === birthDate)),
  addRosterMemberInTransaction: mocks.add,
  updateRosterMember: mocks.update,
}));

import { POST } from "@/app/api/admin/organizations/[organizationId]/ymms-import/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { guessYmmsMapping, isBlockedHeader, readYmmsRows, ymmsBirthDateFrom, ymmsMappingProblem, type YmmsMapping } from "@/modules/club-imports/ymms-domain";
import { readYmmsFile } from "@/modules/club-imports/ymms-files";
import { applyYmmsImport, previewYmmsImport, readYmmsColumns } from "@/modules/club-imports/ymms-repository";

const NOW = new Date("2026-12-22T12:00:00Z");
const TODAY = "2026-12-22";
const YEAR = "2026-27";
const fixture = new Uint8Array(readFileSync("tests/fixtures/ymms-export-synthetic.csv"));
const csv = (text: string) => new TextEncoder().encode(text);
const mappingFor = (bytes: Uint8Array): YmmsMapping => readYmmsColumns(bytes).mapping;
const input = (bytes = fixture, mapping = mappingFor(bytes), clubYear = YEAR) => ({ organizationId: "club-1", clubYear, bytes, mapping });
const statuses = (rows: Array<{ line: number; status: string }>) => Object.fromEntries(rows.map((row) => [row.line, row.status]));
const member = (overrides: Partial<Member>): Member => ({ id: `m${members().length + 1}`, firstName: "Ada", lastName: "Sample", birthDate: "2019-03-02", attendeeType: "YOUTH", gender: null, classLevel: null, birthDateNeeded: false, reportedAge: null, role: "Adventurer", ...overrides });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.club = { id: "club-1", name: "Sample Adventurers", type: "CLUB", isActive: true, clubKind: "ADVENTURER", guestEventId: null };
  mocks.members = [];
  mocks.add.mockImplementation((_tx, _org, _year, added: Record<string, string>) => {
    const created = member({ ...added, birthDateNeeded: false });
    mocks.members.push(created);
    return Promise.resolve({ memberId: created.id, personId: `p-${created.id}` });
  });
  mocks.update.mockImplementation((_org, id: string, fill: Record<string, string>) => {
    Object.assign(members().find((entry) => entry.id === id)!, fill, fill.birthDate ? { birthDateNeeded: false } : {});
    return Promise.resolve({ personId: `p-${id}` });
  });
  mocks.requireClubsAdministration.mockResolvedValue({ id: "staff-1" });
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
});

describe("matching columns", () => {
  it("guesses common headers and never offers health, insurance, address, contact or background check columns", () => {
    const read = readYmmsColumns(fixture);
    expect(read.columns.map((column) => column.header)).toEqual(["First Name", "Last Name", "Birth Date", "Gender", "Member Type", "Class"]);
    expect(read.ignoredColumns).toBe(5);
    expect(read.mapping).toMatchObject({ firstName: 0, lastName: 1, fullName: null, birthDate: 2, gender: 3, role: 4, classLevel: 5, everyoneIsAdventurer: false });
  });

  it("blocks sensitive headers however they are written", () => {
    for (const header of ["Medical_Notes", "Medications", "Health History", "Insurance Policy #", "Street", "City", "State", "Zip Code", "Emergency Phone", "Background Check", "Sterling Volunteers", "Verified Volunteers", "Doctor", "Tetanus Date"]) {
      expect(isBlockedHeader(header), header).toBe(true);
    }
    for (const header of ["First Name", "DOB", "Sex", "Role", "Class Level"]) expect(isBlockedHeader(header), header).toBe(false);
  });

  it("refuses a matching to a blocked column, a column used twice, or a missing need", () => {
    const { headers } = readYmmsFile(fixture);
    const mapping = guessYmmsMapping(headers);
    expect(ymmsMappingProblem(mapping, headers)).toBeNull();
    expect(ymmsMappingProblem({ ...mapping, role: 7 }, headers)).toMatch(/can't be brought over/);
    expect(ymmsMappingProblem({ ...mapping, gender: 0 }, headers)).toMatch(/only once/);
    expect(ymmsMappingProblem({ ...mapping, birthDate: null }, headers)).toMatch(/Birth date/);
    expect(ymmsMappingProblem({ ...mapping, lastName: null }, headers)).toMatch(/Full name/);
    expect(ymmsMappingProblem({ ...mapping, role: null }, headers)).toMatch(/Role/);
    expect(ymmsMappingProblem({ ...mapping, role: null, everyoneIsAdventurer: true }, headers)).toBeNull();
    expect(ymmsMappingProblem({ ...mapping, classLevel: 40 }, headers)).toMatch(/isn't in this file/);
  });

  it("splits a full name column, in either order", () => {
    const matrix = [["Name", "DOB"], ["Sample, Ada", "2019-03-02"], ["Ben Sample", "2017-04-09"], ["Cal Sample Jr.", "2018-01-01"]];
    const mapping = { ...guessYmmsMapping(matrix[0]!), everyoneIsAdventurer: true };
    expect(readYmmsRows(matrix, mapping, { spreadsheet: false, today: TODAY }).map((row) => [row.firstName, row.lastName])).toEqual([["Ada", "Sample"], ["Ben", "Sample"], ["Cal", "Sample Jr."]]);
  });

  it("reads a spreadsheet day number as a date only from a spreadsheet", () => {
    expect(ymmsBirthDateFrom("43526", { spreadsheet: true, today: TODAY })).toBe("2019-03-02");
    expect(ymmsBirthDateFrom("43526", { spreadsheet: false, today: TODAY })).toBeNull();
    expect(ymmsBirthDateFrom("2019-03-02 00:00:00", { spreadsheet: false, today: TODAY })).toBe("2019-03-02");
    expect(ymmsBirthDateFrom("2031-01-01", { spreadsheet: false, today: TODAY })).toBeNull();
  });

  it("counts a 1904-system workbook's dates from 1904", () => {
    const book = zip({
      "xl/workbook.xml": `<workbook><workbookPr date1904="1"/><sheets><sheet name="Members" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>DOB</t></is></c></row><row r="2"><c r="A2"><v>42064</v></c></row></sheetData></worksheet>`,
    });
    const sheet = readYmmsFile(book);
    expect(sheet.date1904).toBe(true);
    expect(ymmsBirthDateFrom("42064", { spreadsheet: true, date1904: true, today: TODAY })).toBe("2019-03-02");
  });

  it("reads an .xlsx export", () => {
    const cell = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
    const bytes = zip({
      "xl/workbook.xml": `<workbook><sheets><sheet name="Members" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Type="t" Target="worksheets/sheet1.xml"/></Relationships>`,
      "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1">${cell("A1", "First Name")}${cell("B1", "Last Name")}${cell("C1", "Birthdate")}</row><row r="2">${cell("A2", "Ada")}${cell("B2", "Sample")}<c r="C2"><v>43526</v></c></row></sheetData></worksheet>`,
    });
    const sheet = readYmmsFile(bytes);
    const rows = readYmmsRows(sheet.matrix, { ...guessYmmsMapping(sheet.headers), everyoneIsAdventurer: true }, { spreadsheet: sheet.spreadsheet, today: TODAY });
    expect(rows).toEqual([expect.objectContaining({ firstName: "Ada", birthDate: "2019-03-02", attendeeType: "YOUTH", problems: [] })]);
  });
});

describe("preview", () => {
  it("flags what it can't read instead of guessing", async () => {
    const { rows } = await previewYmmsImport(input(), NOW);
    expect(statuses(rows)).toEqual({ 2: "NEW", 3: "NEW", 4: "NEEDS_CHECK", 5: "NEEDS_CHECK", 6: "NEEDS_CHECK", 7: "NEW", 8: "NEEDS_CHECK" });
    expect(rows.find((row) => row.line === 3)).toMatchObject({ classLabel: "Builder" });
    expect(rows.find((row) => row.line === 4)!.reason).toMatch(/birth date/);
    expect(rows.find((row) => row.line === 5)!.reason).toMatch(/role isn.t recognised/);
    expect(JSON.stringify(rows)).not.toMatch(/Mascot|not a date/);
    expect(rows.find((row) => row.line === 6)!.reason).toMatch(/Explorer isn.t an Adventurer class/);
    expect(rows.find((row) => row.line === 8)!.reason).toMatch(/can't be read/);
    expect(rows[0]).toMatchObject({ birthDate: "2019-03-02", age: 7 });
    expect(JSON.stringify(rows)).not.toMatch(/Imaginary|peanut|Cover Co|Cleared|Pat/);
  });

  it("fills only blanks on a matching person and never overwrites", async () => {
    mocks.members = [member({ classLevel: "SUNBEAM" })];
    const { rows } = await previewYmmsImport(input(), NOW);
    expect(rows[0]).toMatchObject({ status: "UPDATE" });
    expect(rows[0]!.reason).toMatch(/fill in the gender.*class differs/);
  });

  it("sends a same name it can't tell apart to a check", async () => {
    const two = csv("First Name,Last Name,Birth Date,Role\nAda,Sample,2015-01-01,Adventurer\n");
    mocks.members = [member({})];
    expect((await previewYmmsImport(input(two), NOW)).rows[0]!.status).toBe("NEEDS_CHECK");
    mocks.members = [member({}), member({ birthDate: "", birthDateNeeded: true })];
    expect((await previewYmmsImport(input(two), NOW)).rows[0]!.status).toBe("NEEDS_CHECK");
    mocks.members = [member({ birthDate: "", birthDateNeeded: true })];
    expect((await previewYmmsImport(input(two), NOW)).rows[0]!.status).toBe("UPDATE");
  });

  it("skips a repeat within the file", async () => {
    const twice = csv("First Name,Last Name,Birth Date,Role\nAda,Sample,2019-03-02,Adventurer\nAda,Sample,3/2/2019,Adventurer\n");
    expect(statuses((await previewYmmsImport(input(twice), NOW)).rows)).toEqual({ 2: "NEW", 3: "SKIP" });
  });

  it("is for Adventurer clubs and this year or the next only", async () => {
    mocks.club = { ...mocks.club, clubKind: "PATHFINDER" };
    await expect(previewYmmsImport(input(), NOW)).rejects.toMatchObject({ code: "NOT_ADVENTURER" });
    mocks.club = { ...mocks.club, clubKind: "ADVENTURER", isActive: false };
    await expect(previewYmmsImport(input(), NOW)).rejects.toMatchObject({ code: "CLUB_INACTIVE" });
    mocks.club = { ...mocks.club, isActive: true };
    await expect(previewYmmsImport(input(fixture, mappingFor(fixture), "2025-26"), NOW)).rejects.toThrow(/this club year or the next/);
    mocks.club = null;
    await expect(previewYmmsImport(input(), NOW)).rejects.toMatchObject({ code: "CLUB_NOT_FOUND" });
  });
});

describe("another club year, ages and names", () => {
  const one = csv("First Name,Last Name,Birth Date,Role\nAda,Sample,2019-03-02,Adventurer\n");

  it("never adds a second record of someone on another year's roster", async () => {
    mocks.members = [member({})];
    for (const year of ["2027-28", "2026-27"]) {
      mocks.members = [member({ clubYear: year === "2027-28" ? "2026-27" : "2027-28" })];
      const { rows } = await previewYmmsImport(input(one, mappingFor(one), year), NOW);
      expect(rows[0]).toMatchObject({ status: "NEEDS_CHECK", reason: expect.stringMatching(/carry-forward/) });
    }
    mocks.members = [member({ clubYear: "2025-26", birthDate: "", birthDateNeeded: true })];
    expect((await previewYmmsImport(input(one), NOW)).rows[0]!.reason).toMatch(/no birth date, is on the 2025-26 roster/);
    mocks.members = [member({ clubYear: "2025-26", birthDate: "2012-01-01" })];
    expect((await previewYmmsImport(input(one), NOW)).rows[0]!.status).toBe("NEW");
  });

  it("checks a name-only match against the age on file, and says it matched by name only", async () => {
    mocks.members = [member({ birthDate: "", birthDateNeeded: true, reportedAge: 12 })];
    expect((await previewYmmsImport(input(one), NOW)).rows[0]).toMatchObject({ status: "NEEDS_CHECK", reason: expect.stringMatching(/age there doesn't fit/) });
    mocks.members = [member({ birthDate: "", birthDateNeeded: true, reportedAge: 8 })];
    expect((await previewYmmsImport(input(one), NOW)).rows[0]).toMatchObject({ status: "UPDATE", reason: expect.stringMatching(/^Matched by name only/) });
  });

  it("flags a youth whose birth date makes them an adult", async () => {
    const adult = csv("First Name,Last Name,Birth Date,Role\nAda,Sample,1990-03-02,Adventurer\n");
    expect((await previewYmmsImport(input(adult), NOW)).rows[0]).toMatchObject({ status: "NEEDS_CHECK", reason: expect.stringMatching(/18 or older/) });
  });

  it("blocks more sensitive headers", () => {
    for (const header of ["Blood Type", "Asthma", "Allergy List", "Notes", "Parent Name", "ParentFirstName", "Guardian", "Mother", "Zipcode", "ZipCode", "HomeState", "Cell", "Comments"]) {
      expect(isBlockedHeader(header), header).toBe(true);
    }
    for (const header of ["First Name", "Birth Date", "Middle Name", "Member Type", "Class"]) expect(isBlockedHeader(header), header).toBe(false);
  });

  it("answers locked birth dates plainly", async () => {
    const { DataKeyUnavailableError } = await import("@/lib/secret-box");
    const { clubImportApiError } = await import("@/modules/club-imports/api-errors");
    const response = clubImportApiError(new DataKeyUnavailableError(), "Importing");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "DATA_KEY_UNAVAILABLE" });
  });
});

describe("apply", () => {
  const apply = async (excluded: number[] = []) => {
    const { fingerprint } = await previewYmmsImport(input(), NOW);
    return applyYmmsImport({ ...input(), fingerprint, excluded }, "staff-1", NOW);
  };

  it("adds through the roster writer, leaves excluded rows out and audits counts only", async () => {
    const result = await apply([3]);
    expect(result).toMatchObject({ added: 2, updated: 0, failed: 0, leftOut: 1, notImported: 4 });
    expect(mocks.add.mock.calls[0]![3]).toEqual({ firstName: "Ada", lastName: "Sample", birthDate: "2019-03-02", attendeeType: "YOUTH", role: "Adventurer", classLevel: "BUSY_BEE", gender: "FEMALE" });
    expect(mocks.add.mock.calls[0]![5]).toMatchObject({ source: "YMMS" });
    expect(mocks.add.mock.calls[1]![3]).toMatchObject({ attendeeType: "STAFF", role: "Counselor", classLevel: null });
    const audit = JSON.stringify(mocks.writeAuditLog.mock.calls);
    expect(audit).toContain("CLUB_ROSTER_YMMS_IMPORTED");
    expect(audit).not.toMatch(/Ada|Fay|Sample|Testing|2019-03-02/);
  });

  it("adds nobody twice when the same file is imported again", async () => {
    await apply();
    const count = members().length;
    const again = await apply();
    expect(again).toMatchObject({ added: 0, updated: 0 });
    expect(members()).toHaveLength(count);
  });

  it("refuses a preview the roster has moved past", async () => {
    const { fingerprint } = await previewYmmsImport(input(), NOW);
    mocks.members = [member({})];
    await expect(applyYmmsImport({ ...input(), fingerprint, excluded: [] }, "staff-1", NOW)).rejects.toMatchObject({ status: 409, code: "PREVIEW_STALE" });
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("reports a row that fails and carries on; running again finishes it", async () => {
    mocks.add.mockRejectedValueOnce(new Error("synthetic failure"));
    const first = await apply();
    expect(first).toMatchObject({ added: 2, failed: 1 });
    const second = await apply();
    expect(second).toMatchObject({ added: 1, failed: 0 });
  });
});

describe("the route", () => {
  const request = (fields: Record<string, string>, bytes: Uint8Array = fixture) => {
    const form = new FormData();
    form.set("file", new File([bytes as BlobPart], "members.csv"));
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    return new Request("http://localhost/api/admin/organizations/club-1/ymms-import", { method: "POST", body: form });
  };
  const context = { params: Promise.resolve({ organizationId: "club-1" }) };

  it("needs the same staff access as the club import", async () => {
    mocks.requireClubsAdministration.mockRejectedValue(new AccessDeniedError("Not allowed.", 403, "PERMISSION_DENIED"));
    expect((await POST(request({ step: "columns" }), context)).status).toBe(403);
    expect(mocks.add).not.toHaveBeenCalled();
  });

  it("returns columns and a preview, and refuses a Pathfinder club", async () => {
    expect((await POST(request({ step: "columns" }), context)).status).toBe(200);
    const preview = await POST(request({ step: "preview", clubYear: YEAR, mapping: JSON.stringify(mappingFor(fixture)) }), context);
    expect(preview.status).toBe(200);
    mocks.club = { ...mocks.club, clubKind: "PATHFINDER" };
    const refused = await POST(request({ step: "columns" }), context);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: "NOT_ADVENTURER" });
  });

  it("refuses a bad matching without echoing the file", async () => {
    const response = await POST(request({ step: "preview", clubYear: YEAR, mapping: "{" }), context);
    expect(response.status).toBe(400);
    expect(await response.text()).not.toMatch(/Sample|peanut/);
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
