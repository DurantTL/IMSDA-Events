"use client";

import type { ClipboardEvent, CSSProperties, KeyboardEvent, ReactNode } from "react";
import { ChevronDown, Trash2 } from "lucide-react";

import { ExactValue } from "@/components/exact-value";
import { FieldError } from "@/components/field-error";
import { PhoneInput } from "@/components/phone-input";
import {
  matchRosterValue,
  pasteShape,
  rosterShortHeading,
  rosterTableColumns,
  type RosterPasteResult,
  type RosterTableAttendee,
} from "@/modules/forms/roster-table";
import type { RegistrationFormField } from "@/modules/forms/definition";
import styles from "@/components/roster-table.module.css";

export type RosterTableCell = {
  /** The same id the card's control has, so the error summary's links reach the cell. */
  id: string;
  applies: boolean;
  value: unknown;
  required: boolean;
  error: string;
  /** A note about what was typed (a date or phone that doesn't read), shown after leaving the cell. */
  note: string;
  invalid: boolean;
  options: { value: string; label: string; disabled: boolean }[];
  /** A calculated column's text. */
  calculated: ReactNode;
};

export type RosterTablePasteReport = Pick<RosterPasteResult<RosterTableAttendee>, "added" | "skipped" | "rowsLeftOut" | "valuesLeftOut" | "replaced" | "removed" | "typeAdvice"> & {
  /** New for every paste, so the message is drawn afresh (a translated page never keeps old words). */
  id: number;
  /** Why nothing was pasted: the rows could not be told apart, or a column with a blank line ran past the list. */
  refused?: "unclear" | "blank-past-end";
  canUndo: boolean;
};

const SKIPPED_REASONS = { "no-match": "didn’t match.", "not-asked": "is not asked of this person.", full: "is full." } as const;

const count = (number: number, one: string, many: string) => `${number} ${number === 1 ? one : many}`;

function pasteSummary(report: RosterTablePasteReport) {
  if (report.refused === "unclear") return "Nothing was pasted: the rows in that copy could not be told apart. Please paste one cell at a time.";
  if (report.refused === "blank-past-end") return "Nothing was pasted: the column has a blank line and runs past the last row, so it is not clear who each value belongs to. Add the rows first, or take out the blank line, then paste again.";
  return [
    "Pasted.",
    report.added > 0 ? `${count(report.added, "row", "rows")} added.` : "",
    report.replaced > 0 ? `${count(report.replaced, "answer", "answers")} replaced.` : "",
    report.removed > 0 ? `${count(report.removed, "answer", "answers")} removed because the question no longer applies.` : "",
    report.rowsLeftOut > 0 ? `${count(report.rowsLeftOut, "row was", "rows were")} not added because the list is full.` : "",
    report.valuesLeftOut > 0 ? `${count(report.valuesLeftOut, "value was", "values were")} past the last column and not used.` : "",
    report.typeAdvice,
    report.skipped.length > 0 ? `${count(report.skipped.length, "cell was", "cells were")} skipped. Please fill in by hand:` : "",
  ].filter(Boolean).join(" ");
}

/** Moves to the same column in the next row (or the one above with Shift) where the question applies. */
function moveVertically(from: HTMLElement, step: 1 | -1) {
  const column = from.closest<HTMLElement>("[data-column]")?.dataset.column;
  let row: Element | null = from.closest("[data-row]");
  while (row && column) {
    row = step === 1 ? row.nextElementSibling : row.previousElementSibling;
    const control = row?.querySelector<HTMLElement>(`[data-column="${column}"] :is(input, select, textarea)`);
    if (control) {
      control.focus();
      if (control instanceof HTMLInputElement && control.type !== "checkbox") control.select();
      return;
    }
  }
}

/**
 * How wide each column is while a person fits on one line, as shares of the row. The shares divide whatever width there
 * is, so the grid never scrolls sideways; below the one-line width each person wraps instead (see the stylesheet).
 */
const COLUMN_SHARES: Readonly<Record<string, number>> = {
  first_name: 8.75, last_name: 9.25, sponsor_title: 4.5, shirt_size: 4.5, sponsor_shirt_size: 4.5,
  gender: 5.5, grade: 3.25, voice_part: 7, instrument: 8, instrument_years: 3.25, teacher_rating: 6.5,
};

function columnShare(field: RegistrationFormField) {
  if (field.optionSource === "ATTENDEE_TYPES") return 8.5;
  if (COLUMN_SHARES[field.key]) return COLUMN_SHARES[field.key]!;
  if (field.type === "CALCULATED") return 4.25;
  if (field.type === "NUMBER" || field.type === "CHECKBOX") return 2.75;
  return 6;
}

/**
 * A choice as its closed cell shows it, shortened where the column already says the rest: a size drops the "Adult" every
 * size shares, and a voice part drops its number. The list that opens, and the saved answer, keep the whole choice.
 */
function shownChoice(field: RegistrationFormField, label: string) {
  if (/shirt_size$/.test(field.key)) return /^no\b/i.test(label) ? "None" : label.replace(/^Adult (?=\d?X*[SML]\b)/, "");
  if (field.key === "voice_part") return label.replace(/^\d(?:st|nd|rd) part /, "");
  return label;
}

export function RosterTable({
  attendees,
  fields,
  labels,
  cell,
  rowName,
  rowAnchorId,
  caption,
  canRemove,
  report,
  onChange,
  onBlur,
  onPaste,
  onPasteUnclear,
  onUndoPaste,
  onRemove,
}: {
  attendees: readonly { clientId: string }[];
  fields: readonly RegistrationFormField[];
  labels: ReadonlyMap<string, string>;
  cell: (attendeeIndex: number, field: RegistrationFormField) => RosterTableCell;
  rowName: (attendeeIndex: number) => string;
  rowAnchorId: (clientId: string) => string;
  caption: string;
  canRemove: boolean;
  report: RosterTablePasteReport | null;
  onChange: (attendeeIndex: number, key: string, value: string | boolean) => void;
  onBlur: (id: string) => void;
  onPaste: (attendeeIndex: number, key: string, text: string) => void;
  onPasteUnclear: () => void;
  onUndoPaste: () => void;
  onRemove: (attendeeIndex: number) => void;
}) {
  const help = fields.filter((field) => field.helpText);
  const columns = rosterTableColumns(fields);
  // Long answers at the end of the row get a full line of their own under it. Only trailing ones, so that reading left to
  // right and then down is still the order a paste fills.
  const secondLine = new Set<string>();
  for (const column of [...columns].reverse()) {
    const type = column.fields[0]!.type;
    if (type === "LONG_TEXT") secondLine.add(column.key);
    else if (type !== "CALCULATED") break;
  }
  const firstLine = columns.filter((column) => !secondLine.has(column.key));
  const template = ["2rem", ...firstLine.map((column) => `minmax(0, ${columnShare(column.fields[0]!)}fr)`), "2.75rem"].join(" ");
  const heading = (members: readonly RegistrationFormField[]) => (
    <>
      {rosterShortHeading(members[0]!)}
      {members.every((field) => field.required) && <span> *</span>}
    </>
  );

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    // Shift+Enter in a long-text cell is a new line.
    if (event.currentTarget instanceof HTMLTextAreaElement && event.shiftKey) return;
    // Never send the form from a cell.
    event.preventDefault();
    moveVertically(event.currentTarget, event.shiftKey ? -1 : 1);
  }

  function handlePaste(event: ClipboardEvent<HTMLElement>, rowIndex: number, field: RegistrationFormField) {
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    // One value pasted into a typed cell is an ordinary paste. A list, a checkbox or a date needs it matched first.
    const matched = field.type === "SELECT" || field.type === "RADIO" || field.type === "CHECKBOX"
      || (field.type === "DATE" && matchRosterValue(field, text) !== null);
    const shape = pasteShape(text, field.type, event.clipboardData.getData("text/html"));
    if (!matched && shape === "cell") return;
    event.preventDefault();
    if (shape === "unclear") onPasteUnclear();
    else onPaste(rowIndex, field.key, text);
  }

  function renderControl(field: RegistrationFormField, rowIndex: number, data: RosterTableCell) {
    const label = `${labels.get(field.key) ?? field.label}, row ${rowIndex + 1}`;
    const helpId = field.helpText ? `roster_table_help_${field.key}` : "";
    const errorId = data.error || data.note ? `${data.id}_error` : "";
    const shared = {
      id: data.id,
      "aria-label": label,
      "aria-invalid": data.invalid,
      "aria-describedby": [helpId, errorId].filter(Boolean).join(" ") || undefined,
      "aria-required": data.required,
      onKeyDown: handleKeyDown,
      onPaste: (event: ClipboardEvent<HTMLElement>) => handlePaste(event, rowIndex, field),
      onBlur: () => onBlur(data.id),
    };
    const text = typeof data.value === "string" ? data.value : "";
    if (field.type === "SELECT" || field.type === "RADIO") {
      const chosen = data.options.find((option) => option.value === text);
      // A closed <select> cuts a long choice off, so the cell draws the choice itself, on as many lines as it needs.
      return (
        <span className={styles.choice} data-invalid={data.invalid || undefined}>
          <span key={text} className={chosen ? undefined : styles.placeholder} aria-hidden="true">
            {chosen ? shownChoice(field, chosen.label) : "Pick"}
          </span>
          <ChevronDown size={12} aria-hidden="true" />
          <select {...shared} value={text} onChange={(event) => onChange(rowIndex, field.key, event.target.value)}>
            <option value="">Choose…</option>
            {data.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
          </select>
        </span>
      );
    }
    if (field.type === "CHECKBOX") {
      return (
        <span className={styles.check}>
          <input {...shared} type="checkbox" checked={data.value === true} onChange={(event) => onChange(rowIndex, field.key, event.target.checked)} />
        </span>
      );
    }
    if (field.type === "LONG_TEXT") {
      return <textarea {...shared} rows={1} value={text} onChange={(event) => onChange(rowIndex, field.key, event.target.value)} />;
    }
    if (field.type === "PHONE") {
      return (
        <PhoneInput
          {...shared}
          autoComplete="off"
          label={field.label}
          value={text}
          error={data.note}
          errorId={`${data.id}_typed`}
          onValueChange={(next) => onChange(rowIndex, field.key, next)}
        />
      );
    }
    return (
      <input
        {...shared}
        autoComplete="off"
        type={field.type === "EMAIL" ? "email" : field.type === "DATE" ? "date" : field.type === "NUMBER" ? "number" : "text"}
        inputMode={field.type === "NUMBER" ? "numeric" : undefined}
        value={text}
        onChange={(event) => onChange(rowIndex, field.key, event.target.value)}
      />
    );
  }

  return (
    <div className={styles.root}>
      <p className={styles.help}>
        Type one person on each row. You can also copy cells from Excel or Google Sheets, click the first cell to fill, and paste.
        Keep your spreadsheet columns in the same order as the boxes here (left to right, then the next line), and leave out its heading row.
        Press Tab to move across and Enter to move down.
      </p>
      {help.length > 0 && (
        <details className={styles.columnHelp}>
          <summary>About these columns</summary>
          <dl>
            {help.map((field) => (
              <div key={field.key}>
                <dt>{labels.get(field.key) ?? field.label}</dt>
                <dd id={`roster_table_help_${field.key}`}>{field.helpText}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
      <div role="status" className={styles.report}>
        {report && (
          <div key={report.id}>
            <p>{pasteSummary(report)}</p>
            {report.skipped.length > 0 && (
              <div className={styles.skipped} tabIndex={0}>
                <ul>
                  {report.skipped.map((item, index) => (
                    <li key={index}>
                      <span>{`Row ${item.row}, ${item.label}:`}</span>{" "}
                      <ExactValue>{item.value}</ExactValue>{" "}
                      <span>{SKIPPED_REASONS[item.reason]}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
      {report?.canUndo && (
        <div>
          <button type="button" className="secondary-button" onClick={onUndoPaste}>Undo paste</button>
        </div>
      )}
      <div className={styles.grid} role="group" aria-label={caption} style={{ "--roster-columns": template } as CSSProperties}>
        <div className={styles.headings} aria-hidden="true">
          <span>#</span>
          {firstLine.map((column) => <span key={column.key}>{heading(column.fields)}</span>)}
          <span />
        </div>
        <div className={styles.rows}>
          {attendees.map((attendee, rowIndex) => (
            <div className={styles.row} key={attendee.clientId} data-row role="group" aria-label={`Row ${rowIndex + 1}, ${rowName(rowIndex)}`}>
              <span className={styles.number} id={rowAnchorId(attendee.clientId)} tabIndex={-1}>
                <span className={styles.numberWord}>Row </span>{rowIndex + 1}
              </span>
              {columns.map((column) => {
                const field = column.fields.find((candidate) => cell(rowIndex, candidate).applies) ?? column.fields[0]!;
                const data = cell(rowIndex, field);
                return (
                  <div className={styles.cell} key={column.key} data-column={column.key} data-type={field.type} data-line={secondLine.has(column.key) ? "second" : undefined}>
                    <span className={styles.cellLabel} aria-hidden="true">{heading(column.fields)}</span>
                    {!data.applies ? (
                      <span className={styles.notApplicable}><span aria-hidden="true">—</span><span className="sr-only">{`${labels.get(field.key) ?? field.label}, row ${rowIndex + 1}: not applicable`}</span></span>
                    ) : field.type === "CALCULATED" ? (
                      <span className={styles.calculated}><span className="sr-only">{`${field.label}: `}</span><span>{data.calculated}</span></span>
                    ) : (
                      <>
                        {renderControl(field, rowIndex, data)}
                        {data.error && <FieldError className={styles.error} id={`${data.id}_error`}>{data.error}</FieldError>}
                        {!data.error && data.note && field.type !== "PHONE" && <FieldError className={styles.error} id={`${data.id}_error`}>{data.note}</FieldError>}
                      </>
                    )}
                  </div>
                );
              })}
              <span className={styles.removeCell}>
                <button type="button" className={`icon-button danger ${styles.remove}`} disabled={!canRemove} aria-label={`Remove row ${rowIndex + 1}, ${rowName(rowIndex)}`} onClick={() => onRemove(rowIndex)}>
                  <Trash2 size={16} aria-hidden="true" />
                </button>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
