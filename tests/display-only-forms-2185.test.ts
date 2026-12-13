import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  blankDisplayOnlyFormDefinition,
  blankInformationFormDefinition,
  isDisplayOnlyDefinition,
  parseInformationFormDefinition,
} from "@/modules/information-forms/definition";
import { createInformationFormSchema } from "@/modules/information-forms/domain";
import { informationEntryAllowed } from "@/components/registration-builder/information-palette";
import { paletteRegistry } from "@/components/registration-builder/palette-registry";
import { informationFieldTypeAllowed } from "@/components/registration-builder/information-mode";

function withFields(fields: Array<Record<string, unknown>>) {
  return {
    title: "Camp notice", description: "", confirmationMessage: "Thank you.",
    sections: [{ id: "section_one", title: "Notice", description: "", fields: fields.map((field, index) => ({ id: `field_${index}`, helpText: "", scope: "REGISTRATION", required: false, options: [], ...field })) }],
  };
}
const block = { key: "welcome", label: "Welcome", type: "INFORMATION", information: { text: "Bring a water bottle." } };
const question = { key: "comments", label: "Comments", type: "LONG_TEXT" };

describe("display-only information forms (#2185)", () => {
  it("accepts a form of only information blocks, with no questions", () => {
    const definition = parseInformationFormDefinition(withFields([block]));
    expect(isDisplayOnlyDefinition(definition)).toBe(true);
  });

  it("starts a display-only form from one information block that passes the same check", () => {
    const definition = blankDisplayOnlyFormDefinition("Parent handout");
    expect(definition.sections[0]?.fields.map((field) => field.type)).toEqual(["INFORMATION"]);
    expect(isDisplayOnlyDefinition(definition)).toBe(true);
    expect(isDisplayOnlyDefinition(blankInformationFormDefinition("Survey"))).toBe(false);
  });

  it("is not display-only once a question is added next to the block", () => {
    expect(isDisplayOnlyDefinition(parseInformationFormDefinition(withFields([block, question])))).toBe(false);
  });

  it("still refuses the other things an information form cannot carry", () => {
    expect(() => parseInformationFormDefinition(withFields([block, { key: "fee", label: "Fee", type: "CALCULATED" }]))).toThrow();
    expect(() => parseInformationFormDefinition(withFields([{ ...block, scope: "ATTENDEE" }]))).toThrow();
  });

  it("offers the Information block in the builder palette and as a field type", () => {
    const entry = paletteRegistry.getSnapshot().entries.find((candidate) => candidate.id === "type:INFORMATION");
    expect(entry).toBeDefined();
    expect(informationEntryAllowed(entry!)).toBe(true);
    expect(informationFieldTypeAllowed("INFORMATION")).toBe(true);
  });

  it("lets a form be created as display-only", () => {
    expect(createInformationFormSchema.parse({ name: "Parent handout", displayOnly: true }).displayOnly).toBe(true);
    expect(createInformationFormSchema.safeParse({ name: "Parent handout", displayOnly: "yes" }).success).toBe(false);
  });
});

describe("a display-only form still has its starter text (#2185)", () => {
  it("is flagged until the text is written, and only for a display-only form", async () => {
    const { hasStarterInformationText } = await import("@/modules/information-forms/definition");
    expect(hasStarterInformationText(blankDisplayOnlyFormDefinition("Parent handout"))).toBe(true);
    expect(hasStarterInformationText(parseInformationFormDefinition(withFields([block])))).toBe(false);
    expect(hasStarterInformationText(blankInformationFormDefinition("Survey"))).toBe(false);
  });
});
