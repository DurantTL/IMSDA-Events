import { describe, expect, it } from "vitest";

import { registrationFormDefinitionSchema, type RegistrationFormDefinition } from "@/modules/forms/definition";
import { bundledSeededFormTemplates } from "@/modules/forms/seeded-template-data";
import {
  applyRosterPaste,
  isBlockPaste,
  matchRosterValue,
  newRosterRowResponses,
  parseClipboardTable,
  rosterTableColumnLabels,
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

function paste(attendees: RosterTableAttendee[], startKey: string, text: string, startRow = 0, maxAttendees = 50) {
  return applyRosterPaste({
    fields,
    labels: rosterTableColumnLabels(fields),
    registrationResponses: {},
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

  it("tells two columns with one label apart", () => {
    const labels = rosterTableColumnLabels(fields);
    expect(labels.get("shirt_size")).toBe("T-shirt size");
    expect(labels.get("sponsor_shirt_size")).toBe("T-shirt size (Teacher / sponsor)");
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
    expect(isBlockPaste("Ana\n", "TEXT")).toBe(false);
    expect(isBlockPaste("Ana\nBo", "TEXT")).toBe(true);
    expect(isBlockPaste("Great\nsinger", "LONG_TEXT")).toBe(false);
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
