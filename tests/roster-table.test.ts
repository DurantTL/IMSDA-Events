import { describe, expect, it } from "vitest";

import { registrationFormDefinitionSchema, type RegistrationFormDefinition } from "@/modules/forms/definition";
import { bundledSeededFormTemplates } from "@/modules/forms/seeded-template-data";
import {
  applyRosterPaste,
  pasteShape,
  matchRosterValue,
  newRosterRowResponses,
  parseClipboardTable,
  rosterShortHeading,
  rosterTableColumnLabels,
  rosterTableColumns,
  rosterTableFields,
  type RosterTableAttendee,
} from "@/modules/forms/roster-table";

function musicFest(): RegistrationFormDefinition {
  const definition = structuredClone(bundledSeededFormTemplates.find((seed) => seed.key === "music_festival")!.definition) as RegistrationFormDefinition;
  const type = definition.sections.flatMap((section) => section.fields).find((field) => field.key === "participant_type")!;
  // The public form fills the attendee types from the event.
  type.options = ["STUDENT_DORM", "STUDENT_DAY", "TEACHER_SPONSOR"];
  type.optionLabels = {
    STUDENT_DORM: "Student, staying on campus",
    STUDENT_DAY: "Student, not staying in the dorm",
    TEACHER_SPONSOR: "Teacher / sponsor",
  };
  return definition;
}

const definition = musicFest();
const fields = rosterTableFields(definition)!;
const field = (key: string) => fields.find((candidate) => candidate.key === key)!;
let ids = 0;

const allColumns = fields.map((item) => item.key);

function paste(
  attendees: RosterTableAttendee[],
  startKey: string,
  text: string,
  startRow = 0,
  maxAttendees = 50,
  columnKeys: (string | string[])[] = allColumns,
  isChoiceFull?: Parameters<typeof applyRosterPaste>[0]["isChoiceFull"],
) {
  return applyRosterPaste({
    fields,
    columnKeys,
    isChoiceFull,
    labels: rosterTableColumnLabels(fields),
    registrationResponses: { registrant_group: "Adventist school" },
    attendees,
    startRow,
    startKey,
    text,
    maxAttendees,
    createId: () => `new_${(ids += 1)}`,
  });
}

describe("rosterTableFields", () => {
  it("offers the table only when the form turns it on", () => {
    expect(fields.map((item) => item.key)).toContain("first_name");
    const off = musicFest();
    delete off.attendeeRoster!.tableEntry;
    expect(rosterTableFields(off)).toBeNull();
  });

  it("is not offered when a question can't be a cell", () => {
    for (const type of ["FILE", "SIGNATURE", "ACKNOWLEDGMENT", "ADDRESS", "RANKED_CHOICE", "MULTISELECT"] as const) {
      const form = musicFest();
      form.sections.flatMap((section) => section.fields).find((item) => item.key === "grade")!.type = type;
      expect(rosterTableFields(form), type).toBeNull();
    }
  });

  it("is kept by the definition schema", () => {
    const form = structuredClone(bundledSeededFormTemplates.find((seed) => seed.key === "music_festival")!.definition);
    expect(registrationFormDefinitionSchema.parse(form).attendeeRoster?.tableEntry).toBe(true);
  });

  it("puts the student and teacher T-shirt sizes in one column", () => {
    const column = rosterTableColumns(fields).find((item) => item.key === "shirt_size")!;
    expect(column.fields.map((item) => item.key)).toEqual(["shirt_size", "sponsor_shirt_size"]);
    expect(rosterTableColumnLabels(fields).get("sponsor_shirt_size")).toBe("T-shirt size");
    expect(rosterShortHeading(column.fields[0]!)).toBe("Shirt");
    expect(rosterShortHeading(field("participant_type"))).toBe("Who");
  });

  it("keeps two columns with one label apart when both can be asked of a person", () => {
    const together = fields.map((item) => (item.key === "sponsor_shirt_size" ? { ...item, conditional: undefined } : item));
    expect(rosterTableColumns(together)).toHaveLength(together.length);
    expect(rosterTableColumnLabels(together).get("sponsor_shirt_size")).toBe("T-shirt size (2)");
  });
});

describe("matchRosterValue", () => {
  it.each([
    ["shirt_size", "M", "Adult M"],
    ["shirt_size", "adult xl", "Adult XL"],
    ["shirt_size", "2xl", "Adult 2XL"],
    ["voice_part", "Soprano", "1st part Soprano"],
    ["voice_part", "alto", "2nd part Alto"],
    ["voice_part", "Tenor", "3rd part Tenor/Bass"],
    ["voice_part", "BASS", "3rd part Tenor/Bass"],
    ["gender", "m", "Male"],
    ["gender", "F", "Female"],
    ["teacher_rating", "5", "5 - Superior"],
    ["sponsor_title", "Mrs", "Mrs."],
    ["participant_type", "student_day", "STUDENT_DAY"],
    ["participant_type", "teacher / Sponsor", "TEACHER_SPONSOR"],
  ])("reads %s %s", (key, raw, expected) => {
    expect(matchRosterValue(field(key), raw)).toBe(expected);
  });

  it.each([
    ["participant_type", "Student"],
    ["participant_type", "dorm"],
    ["shirt_size", "Adult"],
    ["shirt_size", "Youth M"],
    ["voice_part", "part"],
    ["voice_part", "Sop"],
    ["gender", "x"],
    ["attendee_age", "twelve"],
  ])("does not guess %s %s", (key, raw) => {
    expect(matchRosterValue(field(key), raw)).toBeNull();
  });
});

describe("parseClipboardTable", () => {
  it("splits tabs and rows, keeping quoted cells whole", () => {
    expect(parseClipboardTable('Ana\tLee\r\nBo\t"two\nlines ""here"""\r\n')).toEqual([["Ana", "Lee"], ["Bo", 'two\nlines "here"']]);
    expect(parseClipboardTable('"Bo" the\t\tx')).toEqual([['"Bo" the', "", "x"]]);
  });

  it("leaves a single value to an ordinary paste", () => {
    expect(pasteShape("Ana\n", "TEXT")).toBe("cell");
    expect(pasteShape("Ana\nBo", "TEXT")).toBe("block");
    expect(pasteShape("Great\nsinger", "LONG_TEXT")).toBe("cell");
  });
});

describe("applyRosterPaste", () => {
  const first: RosterTableAttendee = { clientId: "a", responses: { participant_type: "STUDENT_DORM" } };

  it("fills rightwards and downwards, adding rows of the same type", () => {
    const result = paste([first], "first_name", "Ana\tLee\t12\tF\t7\tAlto\tM\nBo\tRay\t13\tm\t8\tBass\tXL");
    expect(result.added).toBe(1);
    expect(result.skipped).toEqual([]);
    expect(result.attendees.map((attendee) => attendee.responses)).toEqual([
      { participant_type: "STUDENT_DORM", first_name: "Ana", last_name: "Lee", attendee_age: "12", gender: "Female", grade: "7", voice_part: "2nd part Alto", shirt_size: "Adult M" },
      { participant_type: "STUDENT_DORM", first_name: "Bo", last_name: "Ray", attendee_age: "13", gender: "Male", grade: "8", voice_part: "3rd part Tenor/Bass", shirt_size: "Adult XL" },
    ]);
  });

  it("keeps an answer the pasted value doesn't match, and says which cells were skipped", () => {
    const filled = { clientId: "a", responses: { participant_type: "STUDENT_DORM", shirt_size: "Adult L" } };
    const result = paste([filled], "shirt_size", "Huge");
    expect(result.attendees[0]!.responses.shirt_size).toBe("Adult L");
    expect(result.skipped).toEqual([{ row: 1, label: "T-shirt size", value: "Huge", reason: "no-match" }]);
  });

  it("leaves a pasted type it can't tell apart empty", () => {
    const result = paste([first], "participant_type", "Student\t\tAna\nStudent\t\tBo", 1);
    expect(result.attendees[1]!.responses).toEqual({ first_name: "Ana" });
    expect(result.skipped.map((item) => item.row)).toEqual([2, 3]);
  });

  it("does not keep an answer to a question this person isn't asked", () => {
    const teacher = { clientId: "t", responses: { participant_type: "TEACHER_SPONSOR" } };
    const result = paste([teacher], "attendee_age", "40");
    expect(result.attendees[0]!.responses).toEqual({ participant_type: "TEACHER_SPONSOR" });
    expect(result.skipped).toEqual([{ row: 1, label: "Age", value: "40", reason: "not-asked" }]);
  });

  it("stops at the maximum and counts what did not fit", () => {
    const result = paste([first], "first_name", "Ana\nBo\nCy", 0, 2);
    expect(result.attendees).toHaveLength(2);
    expect(result.rowsLeftOut).toBe(1);
  });

  it("copies only the type to a new row", () => {
    expect(newRosterRowResponses(fields, { clientId: "a", responses: { participant_type: "STUDENT_DAY", first_name: "Ana" } }))
      .toEqual({ participant_type: "STUDENT_DAY" });
    expect(newRosterRowResponses(fields, undefined)).toEqual({});
  });
});

describe("paste follows the columns on screen", () => {
  const first: RosterTableAttendee = { clientId: "a", responses: { participant_type: "STUDENT_DORM" } };
  // With no teacher yet, the Title and teacher shirt columns are not on screen.
  const onScreen = allColumns.filter((key) => key !== "sponsor_title" && key !== "sponsor_shirt_size");

  it("starts at Who is this? without shifting past hidden columns", () => {
    const result = paste([first], "participant_type", "Student, staying on campus\tAna\tLee\t12", 0, 50, onScreen);
    expect(result.attendees[0]!.responses).toEqual({ participant_type: "STUDENT_DORM", first_name: "Ana", last_name: "Lee", attendee_age: "12" });
    expect(result.skipped).toEqual([]);
  });

  it("keeps the same mapping when a pasted type would reveal a column", () => {
    const result = paste([first], "participant_type", "Teacher / sponsor\tPat\tSample\nStudent, staying on campus\tBo\tRay", 0, 50, onScreen);
    expect(result.attendees.map((attendee) => attendee.responses.first_name)).toEqual(["Pat", "Bo"]);
    expect(result.attendees[0]!.responses.sponsor_title).toBeUndefined();
  });

  it("fills only one step's columns when the questions are split across steps", () => {
    const step = ["first_name", "last_name", "shirt_size"];
    const result = paste([first], "first_name", "Ana\tLee\tM\textra", 0, 50, step);
    expect(result.attendees[0]!.responses).toEqual({ participant_type: "STUDENT_DORM", first_name: "Ana", last_name: "Lee", shirt_size: "Adult M" });
    expect(result.valuesLeftOut).toBe(1);
  });
});

describe("paste rows and report", () => {
  const person = (clientId: string, extra: Record<string, string> = {}): RosterTableAttendee => (
    { clientId, responses: { participant_type: "STUDENT_DORM", ...extra } }
  );

  const names = "Ana\tLee\n\nBo\tRay\nCy\tDay";
  const fullNames = (attendees: RosterTableAttendee[]) => attendees.map((attendee) => `${attendee.responses.first_name} ${attendee.responses.last_name}`);

  it("leaves a blank line out of a block of several columns, and pasting it again changes nothing", () => {
    const once = paste([person("a")], "first_name", names);
    expect(fullNames(once.attendees)).toEqual(["Ana Lee", "Bo Ray", "Cy Day"]);
    const twice = paste(once.attendees, "first_name", names);
    expect(twice.attendees).toEqual(once.attendees);
    expect(twice).toMatchObject({ added: 0, replaced: 0, blankPastEnd: false });
  });

  it("pastes nothing when a single column with a blank line runs past the last row", () => {
    const rows = paste([person("a")], "first_name", names).attendees;
    const result = paste(rows, "shirt_size", "S\n\nM\nL");
    expect(result).toMatchObject({ blankPastEnd: true, added: 0, changedIds: [] });
    expect(result.attendees).toEqual(rows);
  });

  it("holds a blank line's place in a single column that fits", () => {
    const rows = [person("a"), person("b", { first_name: "Keep" }), person("c")];
    const result = paste(rows, "first_name", "Ana\n\nCy\n\n");
    expect(result.attendees.map((attendee) => attendee.responses.first_name)).toEqual(["Ana", "Keep", "Cy"]);
    expect(result.blankPastEnd).toBe(false);
    expect(paste(rows, "shirt_size", "M\n\nHuge").skipped.map((item) => item.row)).toEqual([3]);
  });

  it("counts answers it replaced and removed", () => {
    const result = paste([person("a", { first_name: "Old", grade: "7" })], "participant_type", "Teacher / sponsor", 0, 50, allColumns);
    expect(result).toMatchObject({ replaced: 1, removed: 1 });
    expect(paste([person("a", { first_name: "Old" })], "first_name", "New").replaced).toBe(1);
  });

  it("does not paste a choice that is full", () => {
    const result = paste([person("a"), person("b")], "shirt_size", "M\nM", 0, 50, allColumns,
      (_field, option, others) => option === "Adult M" && others.some((responses) => responses.shirt_size === "Adult M"));
    expect(result.attendees[1]!.responses.shirt_size).toBeUndefined();
    expect(result.skipped).toEqual([{ row: 2, label: "T-shirt size", value: "M", reason: "full" }]);
  });

  it("reads size words only when one size fits", () => {
    expect(["Small", "medium", "Large", "XL", "XXL", "extra large"].map((raw) => matchRosterValue(field("shirt_size"), raw)))
      .toEqual(["Adult S", "Adult M", "Adult L", "Adult XL", "Adult 2XL", "Adult XL"]);
    const both = { ...field("shirt_size"), options: ["Youth M", "Adult M", "Adult L"] };
    expect(matchRosterValue(both, "Medium")).toBeNull();
    expect(matchRosterValue(field("voice_part"), "Small")).toBeNull();
  });

  it("never joins several spreadsheet rows into one comment cell", () => {
    const html = "<table><tr><td>a</td></tr><tr><td>b</td></tr></table>";
    expect(pasteShape("Sings well\nNeeds work\n", "LONG_TEXT", html)).toBe("block");
    expect(pasteShape("one\ntwo\nthree", "LONG_TEXT", html)).toBe("unclear");
    expect(pasteShape('"one\ntwo"', "LONG_TEXT", "<table><tr><td>x</td></tr></table>")).toBe("cell");
    const result = paste([person("a"), person("b")], "teacher_rating_comments", "Sings well\nNeeds work");
    expect(result.attendees.map((attendee) => attendee.responses.teacher_rating_comments)).toEqual(["Sings well", "Needs work"]);
  });
});

describe("paste into the shared shirt column", () => {
  const columns = rosterTableColumns(fields).map((column) => column.fields.map((item) => item.key));

  it("fills the question each row is asked, in the order shown", () => {
    const start: RosterTableAttendee = { clientId: "t", responses: { participant_type: "TEACHER_SPONSOR" } };
    const result = paste([start], "participant_type", "Teacher / sponsor\tMr\tPat\tSample\t\t\t\t\tL\nStudent, staying on campus\t\tBo\tRay\t12\tM\t7\tAlto\tS", 0, 50, columns);
    expect(result.skipped).toEqual([]);
    expect(result.attendees[0]!.responses).toMatchObject({ sponsor_shirt_size: "Adult L", first_name: "Pat" });
    expect(result.attendees[0]!.responses.shirt_size).toBeUndefined();
    expect(result.attendees[1]!.responses).toMatchObject({ shirt_size: "Adult S", voice_part: "2nd part Alto" });
    expect(result.attendees[1]!.responses.sponsor_shirt_size).toBeUndefined();
  });

  it("can start the paste from the teacher's shirt cell", () => {
    const start: RosterTableAttendee = { clientId: "t", responses: { participant_type: "TEACHER_SPONSOR" } };
    expect(paste([start], "sponsor_shirt_size", "XL", 0, 50, columns).attendees[0]!.responses.sponsor_shirt_size).toBe("Adult XL");
  });
});

describe("advice when the first row's type drops pasted answers", () => {
  const teacher: RosterTableAttendee = { clientId: "t", responses: { participant_type: "TEACHER_SPONSOR" } };

  it("says to choose a student type", () => {
    const result = paste([teacher], "first_name", "Ana\tLee\t12\nBo\tRay\t13");
    expect(result.typeAdvice).toContain("choose a student type in row 1, then paste again");
  });

  it("says nothing for a student row or a paste that brings its own types", () => {
    expect(paste([{ clientId: "a", responses: { participant_type: "STUDENT_DAY" } }], "first_name", "Ana\tLee\t12").typeAdvice).toBe("");
    expect(paste([teacher], "participant_type", "Teacher / sponsor\t\tAna\tLee\t12").typeAdvice).toBe("");
  });
});
