import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileQuestionBlock } from "@/modules/form-uploads/policy";
import { withExplicitSensitiveFlags } from "@/modules/forms/field-flags";
import { formFieldTypes, isUnansweredField, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { informationFormDefinitionSchema } from "@/modules/information-forms/definition";

const file = { id: "field_release", key: "signed_release", label: "Signed release", helpText: "", type: "FILE", scope: "REGISTRATION", required: false, options: [] };
const definition = (field: Record<string, unknown>) => ({
  title: "Synthetic form",
  description: "",
  confirmationMessage: "Thank you.",
  sections: [{ id: "section_one", title: "Paperwork", description: "", fields: [{ id: "field_name", key: "full_name", label: "Name", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [] }, field] }],
});

describe("the file question (#151)", () => {
  it("is accepted on a registration form, once per registration or of each person, and optional", () => {
    expect(registrationFormDefinitionSchema.safeParse(definition(file)).success).toBe(true);
    expect(registrationFormDefinitionSchema.safeParse(definition({ ...file, scope: "ATTENDEE" })).success).toBe(true);
    expect(isUnansweredField(file)).toBe(true);
  });

  it.each([
    ["required", { required: true }],
    ["priced", { priceCents: 100 }],
    ["shown by a rule", { conditional: { fieldKey: "full_name", operator: "NOT_EMPTY", value: "" } }],
  ])("is refused when %s", (_name, patch) => {
    expect(registrationFormDefinitionSchema.safeParse(definition({ ...file, ...patch })).success).toBe(false);
  });

  it("is not offered to club forms and is refused on information forms", () => {
    expect(formFieldTypes).not.toContain("FILE");
    expect(informationFormDefinitionSchema.safeParse(definition(file)).success).toBe(false);
  });
});

describe("health-related wording on a file question (#151)", () => {
  const question = { key: "signed_release", label: "Signed release", helpText: "", type: "FILE" as const };

  it("is never stamped Sensitive on save, so rewording clears it, and a flag staff set is kept", () => {
    const save = (patch: Record<string, unknown>) => withExplicitSensitiveFlags(registrationFormDefinitionSchema.parse(definition({ ...file, ...patch }))).sections[0]!.fields[1]!;
    expect("sensitive" in save({ label: "Insurance card" })).toBe(false);
    expect(save({ sensitive: true }).sensitive).toBe(true);
    expect(save({ sensitive: false }).sensitive).toBe(false);
  });

  it("says what blocks uploads", () => {
    expect(fileQuestionBlock(question, "Paperwork")).toBeNull();
    expect(fileQuestionBlock({ ...question, label: "Insurance card" })).toMatch(/Reword it/);
    expect(fileQuestionBlock(question, "Medical information")).toMatch(/section title/);
    expect(fileQuestionBlock({ ...question, key: "insurance_card" })).toMatch(/add a new File upload question/);
    expect(fileQuestionBlock({ ...question, sensitive: true })).toMatch(/marked Sensitive/);
  });
});

describe("the file question screens (#151)", () => {
  const source = (name: string) => readFileSync(path.join(process.cwd(), name), "utf8");

  it("keeps unsaved upload settings in the builder and waits for a saved question", () => {
    const panel = source("components/registration-builder/builder-file-upload.tsx");
    expect(panel).toContain("uploadDrafts[draftKey]");
    expect(panel).toContain("Save the draft first to set up uploads.");
    expect(source("components/registration-builder/use-builder-state.ts")).toContain("dirty || unsavedUploads");
  });

  it("moves focus after a registrant adds or removes a file, and notes on the staff panel that files are unscanned", () => {
    expect(source("components/public-registration-files.tsx")).toContain("setFocusIds(");
    expect(source("components/registration-files-panel.tsx")).toContain("have not been scanned for viruses");
  });
});
