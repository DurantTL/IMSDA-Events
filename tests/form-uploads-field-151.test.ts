import { describe, expect, it } from "vitest";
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
  it("is accepted on a registration form, once per registration and optional", () => {
    expect(registrationFormDefinitionSchema.safeParse(definition(file)).success).toBe(true);
    expect(isUnansweredField(file)).toBe(true);
  });

  it.each([
    ["required", { required: true }],
    ["asked of each person", { scope: "ATTENDEE" }],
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
