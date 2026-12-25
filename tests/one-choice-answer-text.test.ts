import { describe, expect, it, vi } from "vitest";
import {
  calculateRosterTotal,
  priceForAttendeeType,
  registrationFormDefinitionSchema,
  validateTestResponses,
} from "@/modules/forms/definition";
import { reportNonTextChoiceAnswers } from "@/modules/forms/non-text-choice-report";
import { preparePublicRegistration } from "@/modules/forms/public-domain";
import { issuesOnChangedAnswers } from "@/modules/registrations/amendment-answers";

// Synthetic form only: a one-choice answer must be text.

const base = { helpText: "", required: true };
const definition = registrationFormDefinitionSchema.parse({
  title: "Choice form",
  description: "",
  confirmationMessage: "Done",
  attendeeRoster: { enabled: true, minAttendees: 1, maxAttendees: 5, attendeeLabel: "Person" },
  sections: [{
    id: "s_main",
    title: "Main",
    description: "",
    fields: [
      { ...base, id: "f_email", key: "email", label: "Email", type: "EMAIL", scope: "REGISTRATION", options: [] },
      { ...base, id: "f_first", key: "first_name", label: "First name", type: "TEXT", scope: "ATTENDEE", options: [] },
      { ...base, id: "f_last", key: "last_name", label: "Last name", type: "TEXT", scope: "ATTENDEE", options: [] },
      { ...base, id: "f_type", key: "attendee_type", label: "Attendee type", type: "RADIO", scope: "ATTENDEE", options: ["ADULT", "CHILD"], optionSource: "ATTENDEE_TYPES" },
      { ...base, id: "f_fee", key: "fee", label: "Fee", type: "CALCULATED", scope: "ATTENDEE", required: false, options: [], priceCents: 5000, attendeeTypePricesCents: { CHILD: 2500 } },
      { ...base, id: "f_shirt", key: "shirt", label: "Shirt", type: "SELECT", scope: "ATTENDEE", required: false, options: ["1", "Red, large"] },
    ],
  }],
});

const prepare = (answers: Record<string, unknown>) => preparePublicRegistration(definition, {
  versionId: "version-1",
  idempotencyKey: "00000000-0000-4000-8000-000000000000",
  responses: { email: "sam@example.com" },
  attendees: [{ clientId: "a1", responses: { first_name: "Sam", last_name: "Rivera", ...answers } }],
  website: "",
}, { timeZone: "America/Chicago" });

describe("one-choice answers", () => {
  it("accepts text and refuses any other shape", () => {
    const messages = (value: unknown) => validateTestResponses(definition, { attendee_type: "ADULT", shirt: value }, {}, "ATTENDEE", { ignoredFieldKeys: ["first_name", "last_name"] }).issues.map((issue) => issue.message);
    expect(messages("1")).toEqual([]);
    expect(messages("Red, large")).toEqual([]);
    expect(messages("")).toEqual([]);
    expect(messages(1)).toEqual(["Shirt must be text."]);
    expect(messages(["1"])).toEqual(["Shirt must be text."]);
  });

  it("prices by type from a text answer", () => {
    const result = prepare({ attendee_type: "CHILD" });
    expect(result.isValid).toBe(true);
    expect(result.calculation.totalCents).toBe(2500);
  });

  it("reports a non-text type answer as an issue rather than failing", () => {
    const result = prepare({ attendee_type: ["CHILD"] });
    expect(result.isValid).toBe(false);
    expect(result.issues).toEqual([expect.objectContaining({ code: "ATTENDEE_TYPE_INVALID", key: "attendee_type", message: "Attendee type must be text." })]);
    expect(result.attendees[0]!.responses.attendee_type).toEqual(["CHILD"]);
  });

  it("is not excused as already stored when an amendment leaves it unchanged", () => {
    const { issues } = prepare({ attendee_type: ["CHILD"] });
    const answers = { attendee_type: ["CHILD"] };
    expect(issuesOnChangedAnswers(issues, issues, {}, {}, [{ submitted: answers, stored: answers }])).toEqual(issues);
  });

  it("raises when pricing is given a non-text type answer", () => {
    expect(() => calculateRosterTotal(definition, {}, [{ attendee_type: ["CHILD"] }])).toThrow("must be text");
  });

  it("lets an unchanged stored answer that changes no price stay, but not one that does", () => {
    const stored = { attendee_type: ["CHILD"], shirt: ["1"] };
    const issueKeys = (answers: Record<string, unknown>) => validateTestResponses(definition, answers, {}, "ATTENDEE", { ignoredFieldKeys: ["first_name", "last_name"], previousResponses: stored }).issues.map((issue) => issue.key);
    expect(issueKeys(stored)).toEqual(["attendee_type"]);
    expect(issueKeys({ ...stored, shirt: ["Red, large"] })).toEqual(["attendee_type", "shirt"]);
  });

  it("reports stored non-text answers by registration id and count only", async () => {
    const findMany = vi.fn().mockResolvedValue([{
      id: "registration-1",
      attendees: [{ formResponses: { attendee_type: ["CHILD"], shirt: 1 } }, { formResponses: { attendee_type: "ADULT", shirt: "" } }],
      operations: [],
      publicFormSubmission: { responses: {}, formVersion: { definition } },
    }]);

    await expect(reportNonTextChoiceAnswers({ registration: { findMany } } as never)).resolves.toEqual({
      scanned: 1,
      rows: [{ registrationId: "registration-1", answers: 2, priceAffecting: 1 }],
    });
  });

  it("marks a non-text registration answer that changes the price", () => {
    const priced = registrationFormDefinitionSchema.parse({
      ...definition,
      sections: [{
        ...definition.sections[0]!,
        fields: [...definition.sections[0]!.fields, { ...base, id: "f_room", key: "room", label: "Room", type: "RADIO", scope: "REGISTRATION", required: false, options: ["1", "2"], choicePricesCents: { "1": 1000 } }],
      }],
    });
    const result = preparePublicRegistration(priced, {
      versionId: "version-1",
      idempotencyKey: "00000000-0000-4000-8000-000000000000",
      responses: { email: "sam@example.com", room: ["1"] },
      attendees: [{ clientId: "a1", responses: { first_name: "Sam", last_name: "Rivera", attendee_type: "ADULT" } }],
      website: "",
    }, { timeZone: "America/Chicago" });
    expect(result.issues.filter((issue) => issue.key === "room").map((issue) => issue.code)).toContain("PRICED_ANSWER_INVALID");
  });

  it("charges the flat price while the type is not answered yet", () => {
    for (const value of [undefined, null, ""]) {
      expect(priceForAttendeeType({ priceCents: 5000, attendeeTypePricesCents: { CHILD: 2500 } }, value)).toBe(5000);
    }
    expect(calculateRosterTotal(definition, {}, [{}]).totalCents).toBe(5000);
  });
});
