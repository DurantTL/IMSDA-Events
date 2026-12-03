import { describe, expect, it } from "vitest";
import { ClubFormError } from "@/modules/club-forms/errors";
import { sanitizeClubFormAnswers, validateClubFormAnswers } from "@/modules/club-forms/domain";
import {
  madeFormAnswerRows,
  madeFormDefinition,
  madeFormLinkState,
  madeFormQuestionProblem,
  madeFormTotals,
  parseMadeFormInput,
  readStoredMadeForm,
  type MadeFormInput,
} from "@/modules/club-made-forms/domain";

/** Club-made forms (#2098): the pure rules. Synthetic data only. */

const base = (questions: unknown[], overrides: Record<string, unknown> = {}) => ({ name: "Camp-out sign-up", note: "Bring a sleeping bag.", questions, ...overrides });
const text = { label: "Who is driving?", type: "SHORT_TEXT", required: true, options: [] };
const shirt = { label: "T-shirt size", type: "PICK_ONE", required: false, options: ["Small", "Medium", "Large"] };

function refusal(label: string, options: string[] = []) {
  try {
    parseMadeFormInput(base([{ label, type: options.length ? "PICK_ONE" : "SHORT_TEXT", required: false, options }]));
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(ClubFormError);
    return (error as ClubFormError).issues[0];
  }
}

describe("parseMadeFormInput", () => {
  it("accepts every question type and keeps choices only on pick questions", () => {
    const parsed = parseMadeFormInput(base([
      text,
      { label: "Tell us more", type: "PARAGRAPH", required: false, options: ["stray"] },
      { label: "Can you come?", type: "YES_NO", required: true, options: [] },
      shirt,
      { label: "Pick days", type: "PICK_SEVERAL", required: false, options: ["Friday", "Saturday"] },
      { label: "Seats in your car", type: "NUMBER", required: false, options: [] },
      { label: "Which camp-out date?", type: "DATE", required: false, options: [] },
    ]));
    expect(parsed.questions).toHaveLength(7);
    expect(parsed.questions[1].options).toEqual([]);
    expect(parsed.questions[3].options).toEqual(["Small", "Medium", "Large"]);
  });

  it("needs a name, at least one question and no more than 20", () => {
    expect(() => parseMadeFormInput(base([]))).toThrow(/at least one question/);
    expect(() => parseMadeFormInput(base([text], { name: "ab" }))).toThrow(/name/);
    expect(() => parseMadeFormInput(base(Array.from({ length: 21 }, (_, index) => ({ ...text, label: `Question number ${index}` }))))).toThrow(/20 questions or fewer/);
  });

  it("holds pick questions to 2 to 12 different choices", () => {
    expect(refusal("Pick one", ["Only"])?.message).toMatch(/at least 2 choices/);
    expect(refusal("Pick one", ["Red", "red"])?.message).toMatch(/different/);
    expect(() => parseMadeFormInput(base([{ label: "Pick one", type: "PICK_ONE", required: false, options: Array.from({ length: 13 }, (_, index) => `Choice ${index}`) }]))).toThrow(/12 choices or fewer/);
  });

  it("refuses birth-date, medical, medicine, diet, insurance and ID-number wording, naming the question number", () => {
    for (const label of ["Child's date of birth", "How old is your child?", "Any allergies?", "Does she take medicine?", "Dietary needs", "Insurance company", "Social security number", "Driver's license number", "Passport number", "Credit card number", "Policy #", "Group number", "Member ID", "State ID", "Student ID", "Last 4 of social", "Pediatrician", "Covid shot", "Gluten free?"]) {
      const issue = refusal(label);
      expect(issue, label).not.toBeNull();
      expect(issue?.key).toBe("question:1");
      expect(issue?.message.startsWith("Question 1 ")).toBe(true);
    }
  });

  it("refuses the wording in a choice too, whatever the type", () => {
    expect(refusal("Pick one", ["Peanut allergy", "None"])?.message).toMatch(/medical/);
    expect(madeFormQuestionProblem({ label: "Shirt size", options: ["Insurance"] })).toMatch(/can.t ask for/);
  });

  it("allows ordinary event wording", () => {
    for (const label of ["T-shirt size", "Can you drive on Friday?", "Which camp-out are you coming to?", "Seats in your car", "T-shirt size", "Can you drive?", "Which honors?", "Social hour snacks", "Bring a card game?", "Which group are you in?", "Which tent group number are you in?", "Is your group no bigger than 4?", "Can we take a group shot?", "Shots on goal"]) expect(refusal(label), label).toBeNull();
  });

  it("refuses a name that asks for a refused detail", () => {
    expect(() => parseMadeFormInput(base([text], { name: "Allergy list" }))).toThrow(ClubFormError);
  });
});

describe("madeFormDefinition", () => {
  const form = parseMadeFormInput(base([text, { label: "Can you come?", type: "YES_NO", required: true, options: [] }, shirt, { label: "Pick days", type: "PICK_SEVERAL", required: false, options: ["Friday", "Saturday"] }, { label: "Seats in your car", type: "NUMBER", required: false, options: [] }]));
  const definition = madeFormDefinition(form);

  it("turns questions into one section of fields", () => {
    expect(definition.sections).toHaveLength(1);
    expect(definition.sections[0].fields.map((field) => [field.key, field.type, field.required])).toEqual([
      ["q_1", "TEXT", true], ["q_2", "RADIO", true], ["q_3", "RADIO", false], ["q_4", "MULTISELECT", false], ["q_5", "NUMBER", false],
    ]);
    expect(definition.sections[0].fields[1].options).toEqual(["Yes", "No"]);
  });

  it("keeps only the form's own keys and checks required and choice answers", () => {
    const answers = sanitizeClubFormAnswers(definition, { q_1: " Pat ", q_2: "Yes", q_3: "Medium", extra: "x", q_999: "y" });
    expect(answers).toEqual({ q_1: "Pat", q_2: "Yes", q_3: "Medium" });
    expect(validateClubFormAnswers(definition, answers)).toEqual([]);
    expect(validateClubFormAnswers(definition, { q_2: "Yes" }).length).toBeGreaterThan(0);
    expect(validateClubFormAnswers(definition, { q_1: "Pat", q_2: "Maybe" }).length).toBeGreaterThan(0);
  });
});

describe("link state and stored forms", () => {
  const now = new Date("2026-11-10T15:00:00Z");
  const later = new Date("2026-11-20T15:00:00Z");
  it("calls a used link answered, a revoked or past one expired and an open one waiting", () => {
    expect(madeFormLinkState({ status: "USED", expiresAt: new Date("2026-01-01") }, now)).toBe("ANSWERED");
    expect(madeFormLinkState({ status: "REVOKED", expiresAt: later }, now)).toBe("EXPIRED");
    expect(madeFormLinkState({ status: "OPEN", expiresAt: now }, now)).toBe("EXPIRED");
    expect(madeFormLinkState({ status: "OPEN", expiresAt: later }, now)).toBe("WAITING");
  });

  it("reads a stored form back, and a damaged one as not usable", () => {
    expect(readStoredMadeForm({ name: "Camp-out sign-up", note: "", questions: [text] })?.questions).toHaveLength(1);
    expect(readStoredMadeForm({ name: "Camp-out sign-up", note: "", questions: "nope" })).toBeNull();
  });
});

describe("totals and answer rows", () => {
  const form: MadeFormInput = parseMadeFormInput(base([
    text,
    { label: "Can you come?", type: "YES_NO", required: false, options: [] },
    shirt,
    { label: "Pick days", type: "PICK_SEVERAL", required: false, options: ["Friday", "Saturday"] },
  ]));
  const replies = [
    { q_1: "Pat", q_2: "Yes", q_3: "Small", q_4: ["Friday", "Saturday"] },
    { q_2: "No", q_3: "Small", q_4: ["Friday"] },
    { q_2: "Yes", q_4: ["Nope"] },
  ];

  it("counts each option of yes/no and choice questions only", () => {
    const totals = madeFormTotals(form.questions, replies);
    expect(totals.map((total) => total.key)).toEqual(["q_2", "q_3", "q_4"]);
    expect(totals[0].counts).toEqual([{ option: "Yes", count: 2 }, { option: "No", count: 1 }]);
    expect(totals[1].counts).toEqual([{ option: "Small", count: 2 }, { option: "Medium", count: 0 }, { option: "Large", count: 0 }]);
    expect(totals[2].answered).toBe(2);
    expect(totals[2].counts).toEqual([{ option: "Friday", count: 2 }, { option: "Saturday", count: 1 }]);
  });

  it("lists one reply's answers in question order", () => {
    expect(madeFormAnswerRows(form.questions, replies[1]).map((row) => row.value)).toEqual(["No answer", "No", "Small", "Friday"]);
  });
});
