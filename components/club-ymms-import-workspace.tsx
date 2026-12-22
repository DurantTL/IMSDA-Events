"use client";

import { useState } from "react";
import { FileUp } from "lucide-react";
import { ImportSteps } from "@/components/import-steps";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { YMMS_FIELDS, ymmsFieldLabels, type YmmsField, type YmmsMapping, type YmmsStatus } from "@/modules/club-imports/ymms-domain";
import type { YmmsPreviewRow, YmmsResultRow } from "@/modules/club-imports/ymms-repository";
import styles from "./club-ymms-import-workspace.module.css";

type Columns = { columns: Array<{ index: number; header: string }>; ignoredColumns: number };
type Preview = { rows: YmmsPreviewRow[]; fingerprint: string };
type Results = { results: YmmsResultRow[]; added: number; updated: number; failed: number };

const statusLabels: Record<YmmsStatus, string> = { NEW: "New", UPDATE: "Update", NEEDS_CHECK: "Needs check", SKIP: "Skip" };
const outcomeLabels: Record<YmmsResultRow["outcome"], string> = { ADDED: "Added", UPDATED: "Updated", FAILED: "Not saved", LEFT_OUT: "Left out", NOT_IMPORTED: "Not imported" };
const importable = (status: YmmsStatus) => status === "NEW" || status === "UPDATE";

/** Choose the export, match its columns, check the list, then import (#842). The file stays in this browser tab and is sent with each step. */
export function ClubYmmsImportWorkspace({ organizationId, clubYears }: { organizationId: string; clubYears: string[] }) {
  const [clubYear, setClubYear] = useState(clubYears[0]!);
  const [file, setFile] = useState<File | null>(null);
  const [columns, setColumns] = useState<Columns | null>(null);
  const [mapping, setMapping] = useState<YmmsMapping | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [results, setResults] = useState<Results | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  useUnsavedChangesGuard(preview !== null && results === null, "You haven't imported this list yet. Leave this page?");

  async function send<T>(step: "columns" | "preview" | "apply", upload: File, extra: Record<string, string> = {}): Promise<T> {
    const form = new FormData();
    form.set("step", step);
    form.set("file", upload);
    for (const [key, value] of Object.entries(extra)) form.set(key, value);
    const response = await fetch(`/api/admin/organizations/${encodeURIComponent(organizationId)}/ymms-import`, { method: "POST", body: form });
    const body = await response.json().catch(() => ({})) as T & { message?: string };
    if (!response.ok) throw new Error(body.message ?? "That could not be done.");
    return body;
  }

  async function run(label: string, work: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy("");
    }
  }

  const restart = () => { setPreview(null); setResults(null); setExcluded(new Set()); setError(""); };

  function choose(chosen: File) {
    restart();
    setFile(chosen);
    setColumns(null);
    setMapping(null);
    void run("columns", async () => {
      const read = await send<Columns & { mapping: YmmsMapping }>("columns", chosen);
      setColumns(read);
      setMapping(read.mapping);
    });
  }

  const match = (change: Partial<YmmsMapping>) => { restart(); setMapping((current) => current && { ...current, ...change }); };
  const fields = () => ({ clubYear, mapping: JSON.stringify(mapping) });

  const check = () => run("preview", async () => {
    setResults(null);
    setExcluded(new Set());
    setPreview(await send<Preview>("preview", file!, fields()));
  });

  const apply = () => run("apply", async () => {
    setResults(await send<Results>("apply", file!, { ...fields(), fingerprint: preview!.fingerprint, excluded: JSON.stringify([...excluded]) }));
  });

  const count = (status: YmmsStatus) => preview?.rows.filter((row) => row.status === status).length ?? 0;
  const chosen = preview?.rows.filter((row) => importable(row.status) && !excluded.has(row.line)).length ?? 0;

  return (
    <>
      <ImportSteps current={results ? "Results" : preview ? "Review" : "Preview"} />
      {error && <div className="inline-notice error" role="alert">{error}</div>}

      <section aria-label="File and columns" className={`panel ${styles.panel}`}>
        <div className={styles.fields}>
          <label>
            Club year
            <select disabled={busy !== ""} onChange={(event) => { restart(); setClubYear(event.target.value); }} value={clubYear}>
              {clubYears.map((year) => <option key={year} value={year}>{year}</option>)}
            </select>
          </label>
          <label>
            YMMS export (.csv or .xlsx)
            <input
              accept=".csv,.xlsx"
              disabled={busy !== ""}
              onChange={(event) => { const upload = event.target.files?.[0]; if (upload) choose(upload); }}
              type="file"
            />
          </label>
        </div>
        {busy === "columns" && <p role="status"><FileUp aria-hidden="true" size={16} /> Reading the file…</p>}

        {columns && mapping && (
          <>
            <h2>Match the columns</h2>
            <p className={`field-help ${styles.note}`}>
              Only matched columns are read.
              {columns.ignoredColumns > 0 ? ` ${columns.ignoredColumns} health, insurance, address, contact or background check ${columns.ignoredColumns === 1 ? "column is" : "columns are"} left out and can't be matched.` : ""}
            </p>
            <div className={styles.fields}>
              {YMMS_FIELDS.map((field: YmmsField) => (
                <label key={field}>
                  {ymmsFieldLabels[field]}
                  <select
                    disabled={busy !== ""}
                    onChange={(event) => match({ [field]: event.target.value === "" ? null : Number(event.target.value) })}
                    value={mapping[field] ?? ""}
                  >
                    <option value="">Not in this file</option>
                    {columns.columns.map((column) => <option key={column.index} translate="no" value={column.index}>{column.header}</option>)}
                  </select>
                </label>
              ))}
            </div>
            {mapping.role === null && (
              <label className={styles.check}>
                <input checked={mapping.everyoneIsAdventurer} disabled={busy !== ""} onChange={(event) => match({ everyoneIsAdventurer: event.target.checked })} type="checkbox" />
                Everyone in this file is an Adventurer (no staff or adults)
              </label>
            )}
            <div className={styles.actions}>
              <button className="secondary-button" disabled={busy !== ""} onClick={() => void check()} type="button">{busy === "preview" ? "Checking…" : "Check the list"}</button>
            </div>
          </>
        )}
      </section>

      {preview && !results && (
        <section aria-label="Preview" className={`panel ${styles.panel}`}>
          <h2>Check before importing</h2>
          <p role="status">
            {count("NEW")} new, {count("UPDATE")} to update, {count("NEEDS_CHECK")} need a check, {count("SKIP")} skipped.
            Rows that need a check are not imported.
          </p>
          <ul className={styles.rows}>
            {preview.rows.map((row) => (
              <li className={styles.row} key={row.line}>
                <div className={styles.rowHead}>
                  <span className="status-chip">{statusLabels[row.status]}</span>
                  <strong translate="no">{row.name || `Row ${row.line}`}</strong>
                  <span>{[row.type, row.classLabel, `row ${row.line}`].filter(Boolean).join(" · ")}</span>
                </div>
                <p>{row.reason}</p>
                {importable(row.status) && (
                  <label className={styles.check}>
                    <input
                      checked={!excluded.has(row.line)}
                      disabled={busy !== ""}
                      onChange={(event) => setExcluded((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.delete(row.line); else next.add(row.line);
                        return next;
                      })}
                      type="checkbox"
                    />
                    Include<span className="sr-only">{` ${row.name}, row ${row.line}`}</span>
                  </label>
                )}
              </li>
            ))}
          </ul>
          <div className={styles.actions}>
            <button className="primary-button" disabled={busy !== "" || chosen === 0} onClick={() => void apply()} type="button">
              {busy === "apply" ? "Importing…" : `Import ${chosen} ${chosen === 1 ? "person" : "people"}`}
            </button>
          </div>
        </section>
      )}

      {results && (
        <section aria-label="Results" className={`panel ${styles.panel}`}>
          <h2>Results</h2>
          <p role="status">{results.added} added, {results.updated} updated, {results.failed} not saved.</p>
          {results.failed > 0 && (
            <p className="inline-notice error" role="alert">
              Some rows were not saved. It is safe to check the list and import again with the same file: rows already saved are not added twice.
            </p>
          )}
          <ul className={styles.rows}>
            {results.results.map((row) => (
              <li className={styles.row} key={row.line}>
                <div className={styles.rowHead}>
                  <span className="status-chip">{outcomeLabels[row.outcome]}</span>
                  <strong translate="no">{row.name || `Row ${row.line}`}</strong>
                </div>
                <p>{row.message}</p>
              </li>
            ))}
          </ul>
          <div className={styles.actions}>
            <button className="secondary-button" disabled={busy !== ""} onClick={() => void check()} type="button">Check the list again</button>
          </div>
        </section>
      )}
    </>
  );
}
