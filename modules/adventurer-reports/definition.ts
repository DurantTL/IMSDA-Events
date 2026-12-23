import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { adventurerInformationTemplates } from "@/modules/information-forms/adventurer-templates";

/** Questions the report does not ask: the club comes from the page and the month from the address. */
const SERVER_SET_KEYS: ReadonlySet<string> = new Set(["club_and_church_name", "reporting_month"]);

/** The Adventurer monthly report's questions: the English information form template, less what the server already knows. */
export function adventurerReportDefinition(): RegistrationFormDefinition {
  const template = adventurerInformationTemplates.find((item) => item.key === "adventurer_monthly_report")!;
  const definition = template.definition as RegistrationFormDefinition;
  return {
    ...definition,
    sections: definition.sections.map((section) => ({ ...section, fields: section.fields.filter((field) => !SERVER_SET_KEYS.has(field.key)) })),
  };
}
