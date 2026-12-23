"use client";

import { Plus, Trash2 } from "lucide-react";
import type { RegistrationFormField } from "@/modules/forms/definition";

type Row = Record<string, string | number>;

/** Rows with every column empty are dropped before an answer is sent, so a spare blank line never counts as a member. */
export function withoutBlankMemberRows(value: unknown): Row[] {
  if (!Array.isArray(value)) return [];
  return (value as Row[]).filter((row) => Object.values(row ?? {}).some((cell) => String(cell ?? "").trim() !== ""));
}

/**
 * The repeating rows of a member list (#1222) on an information form's public page: one row per member, with only the
 * columns the form declares (name, age, level, working on). Add and remove are real buttons with a 44px target.
 */
export function InformationMemberListInput({ field, value, onChange, problem, lang }: {
  /** The language of the form's own words, when not English. */
  lang?: string;
  field: RegistrationFormField;
  value: unknown;
  onChange: (rows: Row[]) => void;
  problem: string;
}) {
  const columns = field.memberColumns ?? [];
  const problemId = `${field.id}-problem`;
  const rows: Row[] = Array.isArray(value) && value.length > 0 ? (value as Row[]) : [{}];
  // A spare blank row must not block the form: a column is required once its row has anything in it (or the whole list is required).
  const isRequired = (row: Row, columnRequired: boolean) => columnRequired && (field.required || Object.values(row).some((cell) => String(cell ?? "").trim() !== ""));
  const update = (index: number, key: string, cell: string | number) => onChange(rows.map((row, at) => (at === index ? { ...row, [key]: cell } : row)));
  return (
    <fieldset className="club-form-choice club-form-field-wide information-member-list">
      <legend><span lang={lang}>{field.label}</span>{field.required ? <span aria-hidden="true">{" *"}</span> : null}</legend>
      {field.helpText ? <small className="field-help information-member-help" lang={lang}>{field.helpText}</small> : null}
      {rows.map((row, index) => (
        <div className="information-member-row" role="group" aria-label={`${field.label}, member ${index + 1}`} key={index}>
          <div className="form-grid two-column">
            {columns.map((column) => (
              <label key={column.key}><span><span lang={lang}>{column.label}</span>{column.required ? <span aria-hidden="true">{" *"}</span> : null}</span>
                {column.type === "SELECT" ? (
                  <select aria-describedby={problem ? problemId : undefined} aria-invalid={problem ? true : undefined} aria-required={isRequired(row, column.required)} required={isRequired(row, column.required)} value={String(row[column.key] ?? "")} onChange={(event) => update(index, column.key, event.target.value)}>
                    <option value="">Choose…</option>
                    {field.options.map((option) => <option key={option} lang={lang} value={option}>{option}</option>)}
                  </select>
                ) : column.type === "NUMBER" ? (
                  <input aria-describedby={problem ? problemId : undefined} aria-invalid={problem ? true : undefined} aria-required={isRequired(row, column.required)} required={isRequired(row, column.required)} inputMode="numeric" max={120} min={0} step={1} type="number" value={String(row[column.key] ?? "")} onChange={(event) => update(index, column.key, event.target.value === "" ? "" : Number(event.target.value))} />
                ) : (
                  <input aria-describedby={problem ? problemId : undefined} aria-invalid={problem ? true : undefined} aria-required={isRequired(row, column.required)} required={isRequired(row, column.required)} autoComplete="off" maxLength={120} type="text" value={String(row[column.key] ?? "")} onChange={(event) => update(index, column.key, event.target.value)} />
                )}
              </label>
            ))}
          </div>
          {rows.length > 1 && (
            <button className="secondary-button information-member-remove" type="button" onClick={() => onChange(rows.filter((_, at) => at !== index))}>
              <Trash2 aria-hidden="true" size={16} /> Remove<span className="sr-only"> member {index + 1}</span>
            </button>
          )}
        </div>
      ))}
      {rows.length < 60 && (
        <button className="secondary-button information-member-add" type="button" onClick={() => onChange([...rows, {}])}>
          <Plus aria-hidden="true" size={16} /> Add another member
        </button>
      )}
      {problem ? <small className="field-error" id={problemId} role="alert">{problem}</small> : null}
    </fieldset>
  );
}
