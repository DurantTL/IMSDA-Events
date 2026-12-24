import { effectiveClubFormFillMode } from "@/modules/club-forms/domain";
import {
  fileQuestionBlock,
  FIELD_WORDING_MESSAGE,
  FORM_UPLOAD_MAX_BYTES,
  FORM_UPLOAD_MAX_FILES_PER_FIELD,
  readsAsHealthDocument,
} from "@/modules/form-uploads/policy";
import type { RegistrationFormDefinition, RegistrationFormField } from "@/modules/forms/definition";

/**
 * Pure rules for File upload questions on conference club forms (#2361): where one may be asked, the limits, and
 * who may see the files. Health rules are the registration uploads' own (`modules/form-uploads/policy.ts`). Safe for
 * the browser: no database, storage or secrets.
 */

export const CLUB_FORM_FILES_PER_QUESTION = FORM_UPLOAD_MAX_FILES_PER_FIELD;
export const CLUB_FORM_FILE_MAX_BYTES = FORM_UPLOAD_MAX_BYTES;
/** All the files one club has on its conference club forms. */
export const CLUB_FORM_FILES_TOTAL_MAX_BYTES = 100 * 1024 * 1024;
/** The new files of one save or submit, so one request can't hold the server's memory. */
export const CLUB_FORM_FILES_PER_SAVE_MAX_BYTES = 30 * 1024 * 1024;
/** The multipart body around those files: the answers and the part headers. */
export const CLUB_FORM_FILES_BODY_OVERHEAD_BYTES = 400 * 1024;

/** The outing slip (#1672) never takes files; `modules/club-forms/outing-domain.ts` names the same template. */
const OUTING_SLIP_TEMPLATE_KEY = "off_premises_permission_slip";

/** Whether a template may take files at all: never the outing slip and never an open application. */
export function clubFormTakesFiles(template: { key: string; fillMode?: string | null }) {
  return template.key !== OUTING_SLIP_TEMPLATE_KEY && effectiveClubFormFillMode(template.fillMode, template.key) !== "OPEN_APPLICATION";
}

/** The definition without its file questions, except those in `keep` (and without any section that leaves empty). */
export function withoutFileFields(definition: RegistrationFormDefinition, keep?: ReadonlyMap<string, unknown>): RegistrationFormDefinition {
  return {
    ...definition,
    sections: definition.sections
      .map((section) => ({ ...section, fields: section.fields.filter((field) => field.type !== "FILE" || keep?.has(field.key)) }))
      .filter((section) => section.fields.length > 0),
  };
}

type FileQuestionContext = {
  formName: string;
  sectionTitle: string;
  sectionDescription?: string;
  notes?: readonly string[];
  /** The form's own description and information blocks (`formWideWording`). */
  formWording?: readonly string[];
  /** Marked sensitive (or as a birth date) in the form. */
  sensitive: boolean;
};

/** Why this question can't take files, or null. Looks at its own wording and at everything written around it. */
export function clubFileQuestionBlock(field: RegistrationFormField, context: FileQuestionContext): string | null {
  const block = fileQuestionBlock({ ...field, sensitive: context.sensitive || field.sensitive === true ? true : undefined }, context.sectionTitle);
  if (block) return block;
  const around = [context.formName, context.sectionDescription ?? "", ...(context.notes ?? []), ...(context.formWording ?? [])].filter(Boolean);
  return around.length > 0 && readsAsHealthDocument(field.key, field.label, around) ? FIELD_WORDING_MESSAGE : null;
}

/** What a form says to the whole page: its descriptions and information blocks. */
export function formWideWording(definition: RegistrationFormDefinition, description?: string): string[] {
  const blocks = definition.sections.flatMap((section) => section.fields
    .filter((field) => field.type === "INFORMATION")
    .flatMap((field) => [field.label, field.helpText ?? ""]));
  return [description ?? "", definition.description ?? "", ...blocks].filter(Boolean);
}

/** The file questions of a definition that pass the health rules, keyed by field key. What an upload is checked against. */
export function acceptedFileFields(
  template: { name: string; description?: string; sectionNotes: Record<string, string[]>; sensitiveFieldKeys: readonly string[] },
  definition: RegistrationFormDefinition,
): Map<string, RegistrationFormField> {
  const sensitive = new Set(template.sensitiveFieldKeys);
  const formWording = formWideWording(definition, template.description);
  return new Map(definition.sections.flatMap((section) => section.fields
    .filter((field) => field.type === "FILE" && !clubFileQuestionBlock(field, {
      formName: template.name,
      sectionTitle: section.title,
      sectionDescription: section.description,
      notes: template.sectionNotes[section.id],
      formWording,
      sensitive: sensitive.has(field.key),
    }))
    .map((field) => [field.key, field] as const)));
}
