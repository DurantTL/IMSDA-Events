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

/** One column on screen: usually one question, or two with the same label that are never both asked of a person. */
export type RosterColumn = { key: string; fields: RegistrationFormField[] };

/** Whether two questions can never both apply to one person: one is asked when an answer is X, the other when it isn't. */
function neverBothAsked(first: RegistrationFormField, second: RegistrationFormField) {
  const rule = (field: RegistrationFormField) => (
    hasVisibilityRule(field) && visibilityConditions(field).length === 1 ? visibilityConditions(field)[0]! : null
  );
  const one = rule(first);
  const two = rule(second);
  if (!one || !two || one.fieldKey !== two.fieldKey) return false;
  if (one.operator === "EQUALS" && two.operator === "EQUALS") return one.value !== two.value;
  const operators = [one.operator, two.operator].sort().join();
  return operators === "EQUALS,NOT_EQUALS" && one.value === two.value;
}

/** The columns for these questions. A student's and a teacher's T-shirt size share one. */
export function rosterTableColumns(fields: readonly RegistrationFormField[]): RosterColumn[] {
  const columns: RosterColumn[] = [];
  for (const field of fields) {
    const shared = columns.find((column) => (
      column.fields.every((other) => other.label === field.label && neverBothAsked(other, field))
    ));
    if (shared) shared.fields.push(field);
    else columns.push({ key: field.key, fields: [field] });
  }
  return columns;
}

const SHORT_HEADINGS: Readonly<Record<string, string>> = {
  voice_part: "Voice",
  shirt_size: "Shirt",
  sponsor_shirt_size: "Shirt",
  instrument_years: "Years",
  teacher_rating: "Rating",
  teacher_rating_comments: "Comments",
};

/** The short heading a column shows. Each control keeps the full question as its accessible name. */
export function rosterShortHeading(field: RegistrationFormField) {
  if (field.optionSource === "ATTENDEE_TYPES") return "Who";
  if (field.type === "CALCULATED" && /\bfee$/i.test(field.label)) return "Fee";
  return SHORT_HEADINGS[field.key] ?? field.label;
}

/** Column headings. Two questions with one label in separate columns are told apart by who they are asked of. */
export function rosterTableColumnLabels(fields: readonly RegistrationFormField[]): Map<string, string> {
  const columns = rosterTableColumns(fields);
  const counts = new Map<string, number>();
  for (const column of columns) {
    const label = column.fields[0]!.label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const used = new Set<string>();
  return new Map(columns.flatMap(({ fields: [field, ...sharing] }) => {
    if (!field) return [];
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
    return [field, ...sharing].map((member): [string, string] => [member.key, label]);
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
 * What a paste is: ordinary text for one cell, a block that fills several, or a spreadsheet selection whose rows can't
 * be told apart. A long-text cell keeps pasted paragraphs together unless the text has tabs, or the clipboard's HTML
 * shows several spreadsheet rows (one person's comment each), which must never be joined into one cell.
 */
export function pasteShape(text: string, fieldType: string, html = ""): "cell" | "block" | "unclear" {
  const trimmed = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  if (trimmed.includes("\t")) return "block";
  if (fieldType !== "LONG_TEXT") return trimmed.includes("\n") ? "block" : "cell";
  const tableRows = html.match(/<tr[\s>]/gi)?.length ?? 0;
  if (tableRows < 2) return "cell";
  return parseClipboardTable(text).length === tableRows ? "block" : "unclear";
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
  // "Medium" means the M size, but only on a size question, and only when one size choice has that code.
  const sizeQuestion = field.options.filter((option) => words(option).some((word) => SIZE_CODES.has(word))).length > 1;
  const sizeCode = sizeQuestion ? SIZE_WORDS[wanted] : undefined;
  const typed = sizeCode ? [sizeCode] : words(raw);
  if (typed.length === 0) return null;
  const partial = field.options.filter((option) => {
    const known = new Set([...words(option), ...words(field.optionLabels?.[option] ?? option)]);
    return typed.every((word) => known.has(word));
  });
  return partial.length === 1 ? partial[0]! : null;
}

/** Size words a spreadsheet may hold, and the size code they mean. */
const SIZE_WORDS: Readonly<Record<string, string>> = {
  "extra small": "xs", "x-small": "xs", small: "s", medium: "m", large: "l", "extra large": "xl", "x-large": "xl",
  xxl: "2xl", xxxl: "3xl",
};
const SIZE_CODES: ReadonlySet<string> = new Set(["xs", "s", "m", "l", "xl", "2xl", "3xl"]);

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
  reason: "no-match" | "not-asked" | "full";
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
  /** Answers that were already there and are now different. */
  replaced: number;
  /** Answers that were already there and were cleared because the question no longer applies. */
  removed: number;
  /** A single column with a blank line that runs past the last row: nothing was pasted. */
  blankPastEnd: boolean;
  /**
   * Set when values were dropped because the first pasted row's attendee type (copied to new rows) is not asked those
   * questions, and the paste held no type column of its own: the advice to show.
   */
  typeAdvice: string;
};

/** Advice when pasted answers were dropped because this row's attendee type is left out of those questions. */
function adviceForType(
  fields: readonly RegistrationFormField[],
  responses: Record<string, RosterTableValue>,
  pasted: readonly RegistrationFormField[],
  row: number,
) {
  const type = fields.find((field) => field.optionSource === "ATTENDEE_TYPES");
  const value = type ? responses[type.key] : undefined;
  if (!type || typeof value !== "string" || !value) return "";
  const leftOut = pasted.some((field) => visibilityConditions(field).some((condition) => (
    condition.fieldKey === type.key && condition.operator === "NOT_EQUALS" && condition.value === value
  )));
  if (!leftOut) return "";
  const label = (option: string) => type.optionLabels?.[option] ?? option;
  const wanted = type.options.some((option) => option !== value && /student/i.test(label(option))) ? "a student type" : "another type";
  return `Row ${row} is ${label(value)}. Undo this paste, choose ${wanted} in row ${row}, then paste again.`;
}

/**
 * Fills rightwards and downwards from one cell, adding rows up to the maximum. Values go into the columns on screen when
 * the paste happened, so a column that appears because of a pasted type does not shift anything. A blank pasted cell
 * changes nothing. In a block of several columns a fully blank line is left out; in a single column it holds its place,
 * and when such a column would also run past the last row nothing is pasted, because who each value belongs to is unclear. a value that can't be matched, or a choice that is full, leaves the cell as it was and is reported.
 * Calculated columns are not typed, so they take no pasted value.
 */
export function applyRosterPaste<Attendee extends RosterTableAttendee>(input: {
  /** Every attendee question, for working out what applies to a person. */
  fields: readonly RegistrationFormField[];
  /** The columns on screen, in order: a question's key, or the keys of the questions that share a column. */
  columnKeys: readonly (string | readonly string[])[];
  /** Whether a capped choice has no place left, given everyone else's answers. */
  isChoiceFull?: (field: RegistrationFormField, option: string, others: Record<string, RosterTableValue>[]) => boolean;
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
  const columns = input.columnKeys
    .map((keys) => (typeof keys === "string" ? [keys] : keys)
      .flatMap((key) => fields.filter((field) => field.key === key && field.type !== "CALCULATED")))
    .filter((column) => column.length > 0);
  const startColumn = columns.findIndex((column) => column.some((field) => field.key === input.startKey));
  const attendees = [...input.attendees];
  const changedIds: string[] = [];
  const skipped: SkippedPasteCell[] = [];
  let added = 0;
  let rowsLeftOut = 0;
  let valuesLeftOut = 0;
  let replaced = 0;
  let removed = 0;
  let blankPastEnd = false;
  let typeAdvice = "";
  const result = () => ({ attendees, changedIds, added, skipped, rowsLeftOut, valuesLeftOut, replaced, removed, blankPastEnd, typeAdvice });
  if (startColumn < 0) return result();
  const isBlank = (cells: string[]) => !cells.some((cell) => cell.trim());
  const rows = parseClipboardTable(input.text);
  while (rows.length > 0 && isBlank(rows[rows.length - 1]!)) rows.pop();
  const singleColumn = rows.every((cells) => cells.length === 1);
  if (singleColumn && rows.some(isBlank) && startRow + rows.length > attendees.length) {
    blankPastEnd = true;
    return result();
  }
  // The table row the next pasted row goes to.
  let rowIndex = startRow;
  for (const cells of rows) {
    if (isBlank(cells)) {
      // Only a single column is lined up row by row, so only there does a blank line pass over a row.
      if (singleColumn) rowIndex += 1;
      continue;
    }
    if (rowIndex >= maxAttendees) {
      rowsLeftOut += 1;
      continue;
    }
    if (rowIndex >= attendees.length) {
      const pastesType = columns.slice(startColumn, startColumn + cells.length).flat().some((field) => field.optionSource === "ATTENDEE_TYPES");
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
    const put = (field: RegistrationFormField, raw: string) => {
      const value = matchRosterValue(field, raw);
      const skip = (reason: SkippedPasteCell["reason"]) => {
        skipped.push({ row: rowIndex + 1, label: labels.get(field.key) ?? field.label, value: raw.trim(), reason });
      };
      if (value === null) {
        skip("no-match");
        return;
      }
      if (
        typeof value === "string" && responses[field.key] !== value
        && input.isChoiceFull?.(field, value, attendees.filter((_, index) => index !== rowIndex).map((other) => other.responses))
      ) {
        skip("full");
        return;
      }
      responses[field.key] = value;
      pasted.push({ field, raw: raw.trim() });
    };
    // A shared column is filled last, once the row says which of its questions this person is asked.
    const shared: { column: RegistrationFormField[]; raw: string }[] = [];
    cells.forEach((raw, cellIndex) => {
      const column = columns[startColumn + cellIndex];
      if (!raw.trim()) return;
      if (!column) valuesLeftOut += 1;
      else if (column.length > 1) shared.push({ column, raw });
      else put(column[0]!, raw);
    });
    for (const { column, raw } of shared) {
      const asked = column.find((field) => isFieldVisible(field, { ...registrationResponses, ...responses }));
      if (asked) put(asked, raw);
      else skipped.push({ row: rowIndex + 1, label: labels.get(column[0]!.key) ?? column[0]!.label, value: raw.trim(), reason: "not-asked" });
    }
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
    for (const [key, before] of Object.entries(input.attendees[rowIndex]?.responses ?? {})) {
      if (before === "" || before === false) continue;
      if (!(key in responses)) removed += 1;
      else if (JSON.stringify(responses[key]) !== JSON.stringify(before)) replaced += 1;
    }
    if (rowIndex === startRow && !columns.slice(startColumn, startColumn + cells.length).flat().some((field) => field.optionSource === "ATTENDEE_TYPES")) {
      typeAdvice = adviceForType(fields, responses, pasted.map((item) => item.field), rowIndex + 1);
    }
    attendees[rowIndex] = { ...attendee, responses };
    changedIds.push(attendee.clientId);
    rowIndex += 1;
  }
  return result();
}
