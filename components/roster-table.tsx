"use client";

import type { ClipboardEvent, KeyboardEvent, ReactNode } from "react";
import { Trash2 } from "lucide-react";

import { ExactValue } from "@/components/exact-value";
import { FieldError } from "@/components/field-error";
import { PhoneInput } from "@/components/phone-input";
import { matchRosterValue, pasteShape, type RosterPasteResult, type RosterTableAttendee } from "@/modules/forms/roster-table";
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

export type RosterTablePasteReport = Pick<RosterPasteResult<RosterTableAttendee>, "added" | "skipped" | "rowsLeftOut" | "valuesLeftOut" | "replaced" | "removed"> & {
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
    report.skipped.length > 0 ? `${count(report.skipped.length, "cell was", "cells were")} skipped. Please fill in by hand:` : "",
  ].filter(Boolean).join(" ");
}

/** Moves to the same column in the next row (or the one above with Shift) where the question applies. */
function moveVertically(from: HTMLElement, step: 1 | -1) {
  const column = from.closest("td")?.dataset.column;
  let row = from.closest("tr");
  while (row && column) {
    row = (step === 1 ? row.nextElementSibling : row.previousElementSibling) as HTMLTableRowElement | null;
    const control = row?.querySelector<HTMLElement>(`td[data-column="${column}"] :is(input, select, textarea)`);
    if (control) {
      control.focus();
      if (control instanceof HTMLInputElement && control.type !== "checkbox") control.select();
      return;
    }
  }
}

export function RosterTable({
  attendees,
  fields,
  labels,
  cell,
  rowName,
  rowPerson,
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
  /** The person's typed name, or "" before there is one. */
  rowPerson: (attendeeIndex: number) => string;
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
      return (
        <select {...shared} value={text} onChange={(event) => onChange(rowIndex, field.key, event.target.value)}>
          <option value="">Choose…</option>
          {data.options.map((option) => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
        </select>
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
        Keep your spreadsheet columns in the same order as the columns here, and leave out its heading row.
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
      <div className={styles.scroll} role="region" aria-label={caption} tabIndex={0}>
        <table className={`report-table report-table-auto ${styles.table}`}>
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className={styles.rowHeading}>Row</th>
              {fields.map((field) => (
                <th scope="col" key={field.key} data-type={field.type}>
                  {labels.get(field.key) ?? field.label}
                  {field.required && <><span aria-hidden="true"> *</span><span className="sr-only"> (required)</span></>}
                </th>
              ))}
              <th scope="col"><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody>
            {attendees.map((attendee, rowIndex) => (
              <tr key={attendee.clientId}>
                <th scope="row" className={styles.rowHeading} id={rowAnchorId(attendee.clientId)} tabIndex={-1}>
                  <span aria-hidden="true">{rowIndex + 1}</span>
                  {rowPerson(rowIndex) && <span className={styles.person} aria-hidden="true"><ExactValue>{rowPerson(rowIndex)}</ExactValue></span>}
                  <span className="sr-only">{`Row ${rowIndex + 1}, ${rowName(rowIndex)}`}</span>
                </th>
                {fields.map((field) => {
                  const data = cell(rowIndex, field);
                  return (
                    <td key={field.key} data-column={field.key} data-type={field.type} data-wide={field.optionSource === "ATTENDEE_TYPES" ? "" : undefined}>
                      {!data.applies ? (
                        <span className={styles.notApplicable}><span aria-hidden="true">—</span><span className="sr-only">Not applicable</span></span>
                      ) : field.type === "CALCULATED" ? (
                        <span className={styles.calculated}>{data.calculated}</span>
                      ) : (
                        <>
                          {renderControl(field, rowIndex, data)}
                          {data.error && <FieldError className={styles.error} id={`${data.id}_error`}>{data.error}</FieldError>}
                          {!data.error && data.note && field.type !== "PHONE" && <FieldError className={styles.error} id={`${data.id}_error`}>{data.note}</FieldError>}
                        </>
                      )}
                    </td>
                  );
                })}
                <td>
                  <button type="button" className={`icon-button danger ${styles.remove}`} disabled={!canRemove} aria-label={`Remove row ${rowIndex + 1}, ${rowName(rowIndex)}`} onClick={() => onRemove(rowIndex)}>
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
