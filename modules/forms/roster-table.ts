/**
 * The spreadsheet-like roster table (opt-in through `attendeeRoster.tableEntry`): which forms it can hold, how pasted
 * spreadsheet text is matched to each question, and how a pasted block fills rows. Pure and client-safe. It only helps
 * type answers in; the form's validation, pricing and the server's checks are the same as with cards.
 */
import {
  isFieldVisible,
  type RegistrationFormDefinition,
  type RegistrationFormField,
} from "@/modules/forms/definition";
import { parseTypedDate } from "@/modules/forms/typed-date";
import { hasVisibilityRule, visibilityConditions } from "@/modules/forms/visibility-rule";

export type RosterTableValue = string | boolean | string[] | Record<string, unknown>;
export type RosterTableAttendee = { clientId: string; responses: Record<string, RosterTableValue> };

const TABLE_FIELD_TYPES: ReadonlySet<string> = new Set([
  "TEXT", "LONG_TEXT", "EMAIL", "PHONE", "NUMBER", "DATE", "SELECT", "RADIO", "CHECKBOX", "CALCULATED",
]);

/**
 * The attendee questions the table shows, one column each, or null when this form does not offer the table: the setting
 * is off, only one person can be added, or a question needs more than a cell (files, signatures, addresses, ranked or
 * multiple choice, per-person promo codes and the like).
 */
export function rosterTableFields(definition: RegistrationFormDefinition): RegistrationFormField[] | null {
  const roster = definition.attendeeRoster;
  if (!roster?.enabled || !roster.tableEntry || roster.maxAttendees < 2) return null;
  const fields = definition.sections.flatMap((section) => section.fields).filter((field) => field.scope === "ATTENDEE");
  if (fields.some((field) => !TABLE_FIELD_TYPES.has(field.type) || field.key === "promo_code")) return null;
  return fields.length > 0 ? fields : null;
}

/** Column headings. Two questions with one label are told apart by who they are asked of. */
export function rosterTableColumnLabels(fields: readonly RegistrationFormField[]): Map<string, string> {
  const counts = new Map<string, number>();
  for (const field of fields) counts.set(field.label, (counts.get(field.label) ?? 0) + 1);
  const used = new Set<string>();
  return new Map(fields.map((field) => {
    let label = field.label;
    if ((counts.get(field.label) ?? 0) > 1) {
      const condition = hasVisibilityRule(field) ? visibilityConditions(field)[0] : undefined;
      if (condition?.operator === "EQUALS" && condition.value) {
        const controller = fields.find((candidate) => candidate.key === condition.fieldKey);
        label = `${field.label} (${controller?.optionLabels?.[condition.value] ?? condition.value})`;
      }
      for (let number = 2; used.has(label); number += 1) label = `${field.label} (${number})`;
    }
    used.add(label);
    return [field.key, label];
  }));
}

/**
 * Splits clipboard text from a spreadsheet: tabs between cells, newlines between rows. A cell that holds a tab or a
 * newline arrives in quotes, with quotes inside it doubled.
 */
export function parseClipboardTable(text: string): string[][] {
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  const rows: string[][] = [[]];
  let index = 0;
  while (index <= source.length) {
    let cell: string | null = null;
    if (source[index] === '"') {
      const quoted = /^"((?:[^"]|"")*)"(?=\t|\n|$)/.exec(source.slice(index));
      if (quoted) {
        cell = quoted[1]!.replace(/""/g, '"');
        index += quoted[0].length;
      }
    }
    if (cell === null) {
      const plain = /^[^\t\n]*/.exec(source.slice(index))![0];
      cell = plain;
      index += plain.length;
    }
    rows[rows.length - 1]!.push(cell);
    if (source[index] === "\n") rows.push([]);
    index += 1;
  }
  return rows;
}

/**
 * Whether a paste is a block that fills several cells, rather than ordinary text for one cell. A long-text cell keeps
 * pasted paragraphs together unless the text has tabs.
 */
export function isBlockPaste(text: string, fieldType: string) {
  const trimmed = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  return trimmed.includes("\t") || (fieldType !== "LONG_TEXT" && trimmed.includes("\n"));
}

const normalize = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
const words = (value: string) => normalize(value)
  .split(/[\s/,()]+/)
  .map((word) => word.replace(/\.+$/, ""))
  .filter((word) => /[\p{L}\p{N}]/u.test(word));

/**
 * The choice a pasted word means, or null when none does or more than one could. An exact choice or label wins.
 * Otherwise every word typed must be a word of exactly one choice ("M" is "Adult M"), with M/F for Male/Female and
 * Y/N for Yes/No. The attendee-type question takes only its exact label or code, because it sets the price.
 */
export function matchRosterChoice(field: RegistrationFormField, raw: string): string | null {
  const wanted = normalize(raw);
  if (!wanted) return null;
  const exact = field.options.filter((option) => (
    normalize(option) === wanted || normalize(field.optionLabels?.[option] ?? option) === wanted
  ));
  if (exact.length > 0) return exact.length === 1 ? exact[0]! : null;
  if (field.optionSource === "ATTENDEE_TYPES") return null;
  for (const [first, second] of [["male", "female"], ["yes", "no"]] as const) {
    const pair = [first, second].map((word) => field.options.find((option) => normalize(option) === word));
    if (pair[0] && pair[1]) {
      if (wanted === first[0]) return pair[0];
      if (wanted === second[0]) return pair[1];
    }
  }
  const typed = words(raw);
  if (typed.length === 0) return null;
  const partial = field.options.filter((option) => {
    const known = new Set([...words(option), ...words(field.optionLabels?.[option] ?? option)]);
    return typed.every((word) => known.has(word));
  });
  return partial.length === 1 ? partial[0]! : null;
}

/** The answer a pasted cell means for this question, or null when it can't be read without guessing. */
export function matchRosterValue(field: RegistrationFormField, raw: string): string | boolean | null {
  const value = raw.trim();
  if (!value) return null;
  switch (field.type) {
    case "SELECT":
    case "RADIO":
      return matchRosterChoice(field, value);
    case "CHECKBOX":
      if (/^(yes|y|true|1|x)$/i.test(value)) return true;
      if (/^(no|n|false|0)$/i.test(value)) return false;
      return null;
    case "NUMBER":
      return /^-?\d+(\.\d+)?$/.test(value) ? value : null;
    case "DATE":
      return parseTypedDate(value);
    case "LONG_TEXT":
      return value;
    default:
      return value.replace(/\s*[\n\t]+\s*/g, " ");
  }
}

/** The answers a new row starts with: the same attendee type as the row above, so a list of students is typed once. */
export function newRosterRowResponses(
  fields: readonly RegistrationFormField[],
  previous: RosterTableAttendee | undefined,
): Record<string, RosterTableValue> {
  const typeKey = fields.find((field) => field.optionSource === "ATTENDEE_TYPES")?.key;
  const value = typeKey ? previous?.responses[typeKey] : undefined;
  return typeKey && value ? { [typeKey]: value } : {};
}

export type SkippedPasteCell = {
  /** 1-based row number, as the table shows it. */
  row: number;
  label: string;
  value: string;
  reason: "no-match" | "not-asked";
};

export type RosterPasteResult<Attendee extends RosterTableAttendee> = {
  attendees: Attendee[];
  changedIds: string[];
  added: number;
  skipped: SkippedPasteCell[];
  /** Pasted rows that did not fit under the roster's maximum. */
  rowsLeftOut: number;
  /** Pasted values to the right of the last column. */
  valuesLeftOut: number;
};

/**
 * Fills rightwards and downwards from one cell, adding rows up to the maximum. A blank pasted cell changes nothing, a
 * value that can't be matched leaves the cell as it was, and both of the latter are reported. Calculated columns are not
 * typed, so they take no pasted value.
 */
export function applyRosterPaste<Attendee extends RosterTableAttendee>(input: {
  fields: readonly RegistrationFormField[];
  labels: ReadonlyMap<string, string>;
  registrationResponses: Record<string, unknown>;
  attendees: readonly Attendee[];
  startRow: number;
  startKey: string;
  text: string;
  maxAttendees: number;
  createId: () => string;
}): RosterPasteResult<Attendee> {
  const { fields, labels, registrationResponses, startRow, maxAttendees } = input;
  const columns = fields.filter((field) => field.type !== "CALCULATED");
  const startColumn = columns.findIndex((field) => field.key === input.startKey);
  const attendees = [...input.attendees];
  const changedIds: string[] = [];
  const skipped: SkippedPasteCell[] = [];
  let added = 0;
  let rowsLeftOut = 0;
  let valuesLeftOut = 0;
  if (startColumn < 0) return { attendees, changedIds, added, skipped, rowsLeftOut, valuesLeftOut };
  const rows = parseClipboardTable(input.text);
  rows.forEach((cells, offset) => {
    const rowIndex = startRow + offset;
    if (rowIndex >= maxAttendees) {
      if (cells.some((cell) => cell.trim())) rowsLeftOut += 1;
      return;
    }
    if (rowIndex >= attendees.length) {
      if (!cells.some((cell) => cell.trim())) return;
      const pastesType = columns.slice(startColumn, startColumn + cells.length).some((field) => field.optionSource === "ATTENDEE_TYPES");
      attendees.push({
        clientId: input.createId(),
        // A pasted type column speaks for itself: a type that can't be matched stays empty rather than copied.
        responses: pastesType ? {} : newRosterRowResponses(fields, attendees[rowIndex - 1]),
      } as Attendee);
      added += 1;
    }
    const attendee = attendees[rowIndex]!;
    const responses: Record<string, RosterTableValue> = { ...attendee.responses };
    const pasted: { field: RegistrationFormField; raw: string }[] = [];
    cells.forEach((raw, cellIndex) => {
      const field = columns[startColumn + cellIndex];
      if (!raw.trim()) return;
      if (!field) {
        valuesLeftOut += 1;
        return;
      }
      const value = matchRosterValue(field, raw);
      if (value === null) {
        skipped.push({ row: rowIndex + 1, label: labels.get(field.key) ?? field.label, value: raw.trim(), reason: "no-match" });
        return;
      }
      responses[field.key] = value;
      pasted.push({ field, raw: raw.trim() });
    });
    // Answers to questions that don't apply to this person are dropped, as changing the answer by hand does.
    for (let pass = 0; pass < fields.length; pass += 1) {
      const hidden = fields.filter((field) => field.key in responses && !isFieldVisible(field, { ...registrationResponses, ...responses }));
      if (hidden.length === 0) break;
      for (const field of hidden) delete responses[field.key];
    }
    for (const { field, raw } of pasted) {
      if (!isFieldVisible(field, { ...registrationResponses, ...responses })) {
        skipped.push({ row: rowIndex + 1, label: labels.get(field.key) ?? field.label, value: raw, reason: "not-asked" });
      }
    }
    attendees[rowIndex] = { ...attendee, responses };
    changedIds.push(attendee.clientId);
  });
  return { attendees, changedIds, added, skipped, rowsLeftOut, valuesLeftOut };
}
