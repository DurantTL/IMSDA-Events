import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

/** The Spanish twins of the Adventurer forms. */
import { answerDraftExcludedKeys } from "@/modules/forms/answer-draft";
import { isSensitiveFieldText } from "@/modules/forms/sensitive-fields";
import { matchedSensitiveWord } from "@/components/registration-builder/information-mode";
import { clubFormAllowsClubKind, clubFormTemplateSeeds, filledClubFormTemplateSeeds } from "@/modules/club-forms/definitions";
import { templateSpecProblems } from "@/modules/club-forms/domain";
import { rosterMappingProblems } from "@/modules/club-forms/roster-mapping";
import { fillBrandingDeep, remainingPlaceholders, youthDepartmentContactLineEs } from "@/modules/forms/branding-text";
import { formTemplateDefinitionSchema, registrationFormDefinitionSchema } from "@/modules/forms/definition";
import { adventurerInformationTemplates } from "@/modules/information-forms/adventurer-templates";
import { informationFormDefinitionIssues, informationFormDefinitionSchema, informationFormFields, parseStoredInformationFormDefinition } from "@/modules/information-forms/definition";
import { resolveBranding } from "@/modules/system-admin/branding-domain";

const BRANDING = resolveBranding({ organizationName: "Synthetic Conference of Churches", shortName: "Synthetic Conference", clubHelpEmail: "youth@example.test", emailHelpPhone: "(515) 555-0100" });
const ENGLISH_KEYS = ["adventurer_club_application", "adventurer_monthly_report", "adventurer_photo_video_release", "adventurer_annual_registration"];
const byKey = (key: string) => fillBrandingDeep(adventurerInformationTemplates.find((template) => template.key === key)!, BRANDING);

describe("the Spanish Adventurer information templates", () => {
  it.each(ENGLISH_KEYS)("%s has a twin asking the same questions that passes the check", (key) => {
    const english = byKey(key);
    const spanish = byKey(`${key}_es`);
    expect(spanish.name).toBe(`${english.name} (Español)`);
    expect(spanish.audience).toBe("Information");
    expect(spanish.description).toContain("needs a fluent reader's check before use");
    const shape = (template: typeof english) => ({
      sections: template.definition.sections.map((section) => section.id),
      fields: informationFormFields(formTemplateDefinitionSchema.parse(template.definition)).map((field) => ({
        key: field.key, type: field.type, required: field.required, options: field.options.length,
        columns: field.memberColumns?.map((column) => [column.key, column.type, column.required]),
        shownWhen: field.conditional?.fieldKey,
      })),
    });
    expect(shape(spanish)).toEqual(shape(english));
    expect(informationFormDefinitionIssues(formTemplateDefinitionSchema.parse(spanish.definition))).toEqual([]);
    expect(remainingPlaceholders(spanish)).toEqual([]);
    expect(JSON.stringify(spanish)).not.toMatch(/Iowa|Missouri|IMSDA/);
  });

  it("shows follow-up questions on the Spanish yes answer", () => {
    const fields = informationFormFields(formTemplateDefinitionSchema.parse(byKey("adventurer_monthly_report_es").definition));
    for (const field of fields.filter((item) => item.conditional)) {
      const parent = fields.find((item) => item.key === field.conditional!.fieldKey)!;
      expect(parent.options).toContain(field.conditional!.value);
    }
  });

  it("refuses a member list mixing English and Spanish labels, or with a changed Spanish one", () => {
    for (const label of ["Name", "Fecha de nacimiento"]) {
      const definition = formTemplateDefinitionSchema.parse(structuredClone(byKey("adventurer_annual_registration_es").definition));
      definition.sections.flatMap((section) => section.fields).find((field) => field.type === "MEMBER_LIST")!.memberColumns![0]!.label = label;
      expect(informationFormDefinitionIssues(definition).map((issue) => issue.message).join(" "), label).toContain("a member list may collect only");
    }
  });

  it("writes the contact line with whatever is set", () => {
    expect(youthDepartmentContactLineEs({})).toBe("");
    expect(youthDepartmentContactLineEs({ generalHelpPhone: "(515) 555-0100" })).toBe("Si tiene alguna pregunta, no dude en llamar al (515) 555-0100 para el Departamento de Juventud.");
    expect(youthDepartmentContactLineEs({ clubHelpEmail: "youth@example.test" })).toContain("youth@example.test");
  });
});

describe("the Spanish Adventurer membership application", () => {
  const english = clubFormTemplateSeeds.find((seed) => seed.key === "adventurer_membership_application")!;
  const spanish = clubFormTemplateSeeds.find((seed) => seed.key === "adventurer_membership_application_es")!;
  const fields = (seed: typeof english) => seed.definition.sections.flatMap((section) => section.fields);

  it("is for Adventurer clubs only, with the birth date protected", () => {
    expect(clubFormAllowsClubKind(spanish.key, "ADVENTURER")).toBe(true);
    expect(clubFormAllowsClubKind(spanish.key, "PATHFINDER")).toBe(false);
    expect(spanish.sensitiveFieldKeys).toEqual(["birth_date"]);
    expect(spanish.birthDateFieldKeys).toEqual(["birth_date"]);
    expect(spanish.description).toContain("needs a fluent reader's check before use");
  });

  it("asks the same questions, every one in Spanish, and keeps a valid off roster mapping", () => {
    const shape = (seed: typeof english) => fields(seed).map((field) => [field.key, field.type, field.required, field.options.length]);
    expect(shape(spanish)).toEqual(shape(english));
    for (const field of fields(spanish)) expect(field.label, field.key).not.toBe(fields(english).find((item) => item.key === field.key)!.label);
    expect(spanish.rosterMapping!.enabled).toBe(false);
    expect(rosterMappingProblems({ ...spanish.rosterMapping!, enabled: true }, spanish)).toEqual([]);
    const filled = filledClubFormTemplateSeeds(BRANDING).find((seed) => seed.key === spanish.key)!;
    expect(templateSpecProblems({ ...filled, definition: registrationFormDefinitionSchema.parse(filled.definition) })).toEqual([]);
    expect(remainingPlaceholders(filled)).toEqual([]);
  });
});

describe("Spanish wording is read like English (drafts and refusals)", () => {
  const parse = (key: string) => formTemplateDefinitionSchema.parse(byKey(key).definition);

  it.each(ENGLISH_KEYS)("%s: the Spanish twin keeps the same keys out of a browser draft", (key) => {
    expect([...answerDraftExcludedKeys(parse(`${key}_es`))].sort()).toEqual([...answerDraftExcludedKeys(parse(key))].sort());
    expect(parse(`${key}_es`).language).toBe("es");
    expect(parse(key).language).toBeUndefined();
  });

  it("the club application's twin keeps the same keys out of a browser draft", () => {
    const excluded = (key: string) => {
      const seed = filledClubFormTemplateSeeds(BRANDING).find((item) => item.key === key)!;
      return [...answerDraftExcludedKeys(registrationFormDefinitionSchema.parse(seed.definition), seed.sensitiveFieldKeys)].sort();
    };
    expect(excluded("adventurer_membership_application_es")).toEqual(excluded("adventurer_membership_application"));
    expect(excluded("adventurer_membership_application_es")).toContain("child_signature");
  });

  it.each([
    "Fecha de nacimiento", "Número de seguro médico", "Numero de seguro medico", "Condición de salud", "Enfermedades",
    "Nombre de la madre", "Teléfono del tutor", "Contacto de emergencia", "Lesión reciente", "Alergias", "Medicamentos",
    "Póliza", "Seguro", "Seguro:", "Tipo sanguíneo", "Presión arterial", "Apoderado", "Nombre del tutor", "Tutor legal", "Custodia del niño", "Tutor", "Tutor/a", "Tutor o encargado", "Nombre de tutor", "Firma de tutor", "Tutor del niño", "Seguro del niño", "Seguro de la familia", "Custodias", "Restricciones alimentarias", "Silla de ruedas", "Discapacidad", "¿Cuándo nació?",
  ])("refuses %s added to a Spanish form, and names the word", (label) => {
    const definition = structuredClone(parse("adventurer_monthly_report_es"));
    definition.sections[0]!.fields[0]!.label = label;
    expect(informationFormDefinitionIssues(definition).length).toBeGreaterThan(0);
    expect(matchedSensitiveWord(label)).not.toBeNull();
  });

  it("leaves ordinary Spanish words and English look-alikes alone", () => {
    for (const text of ["¿Está seguro?", "Saludos", "Nombre del club", "Dirección del director", "Informe nacional", "Iglesia patrocinadora", "Seguridad del campamento", "Potato salad", "Church custodian name", "Would you like to be a tutor?", "Tutoring subject", "Estoy seguro de asistir", "A sanguine outlook"]) {
      expect(isSensitiveFieldText(text), text).toBe(false);
    }
  });
});

describe("the form's language mark survives saving and publishing", () => {
  it("is kept by the schemas the builders save and publish through", () => {
    const saved = informationFormDefinitionSchema.parse(byKey("adventurer_monthly_report_es").definition);
    expect(saved.language).toBe("es");
    expect(parseStoredInformationFormDefinition(JSON.parse(JSON.stringify(saved))).language).toBe("es");
    const club = clubFormTemplateSeeds.find((seed) => seed.key === "adventurer_membership_application_es")!;
    expect(registrationFormDefinitionSchema.parse(JSON.parse(JSON.stringify(registrationFormDefinitionSchema.parse(club.definition)))).language).toBe("es");
  });
});
