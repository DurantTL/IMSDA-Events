"use client";

import { useRouter } from "next/navigation";
import { useState, type ChangeEvent } from "react";
import { FileUp } from "lucide-react";
import { cardCell } from "@/components/table-card-labels";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { postJson } from "@/lib/post-json";
import { MAX_IMPORT_ROWS, type ImportStatus, type PreviewRow } from "@/modules/constituency-session/shared";
import styles from "@/components/constituency-session.module.css";

type Preview = { counts: Record<ImportStatus, number>; digest: string; rows: PreviewRow[] };

const SHOWN_ROWS = 300;

const STATUS_WORDS: Record<ImportStatus, string> = {
  NEW: "New",
  UPDATED: "Updated",
  UNCHANGED: "Unchanged",
  PROBLEM: "Problem",
};
const STATUS_TONE: Record<ImportStatus, string> = { NEW: "green", UPDATED: "gold", UNCHANGED: "gold", PROBLEM: "coral" };

/**
 * The delegate CSV import (#2047). Choose a file, preview what it would do (counts of new, updated, unchanged and problem
 * rows, with the reason for each problem), and confirm. Nothing is saved until Confirm; a second import of the same file
 * updates the rows it matches and adds no duplicates. Nothing is emailed.
 */
export function ConstituencyImport({ eventId }: { eventId: string }) {
  const router = useRouter();
  const endpoint = `/api/events/${encodeURIComponent(eventId)}/constituency/delegates/import`;
  const [csv, setCsv] = useState("");
  const [fileName, setFileName] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function chooseFile(changeEvent: ChangeEvent<HTMLInputElement>) {
    const file = changeEvent.target.files?.[0];
    setPreview(null);
    setDone("");
    setError("");
    if (!file) return;
    setFileName(file.name);
    setCsv(await file.text());
  }

  async function runPreview() {
    setBusy(true);
    setError("");
    setDone("");
    const result = await postJson(endpoint, { mode: "preview", csv }, "The file could not be read.");
    setBusy(false);
    if (!result.ok) {
      setPreview(null);
      setError(String(result.body.message ?? "The file could not be read. Nothing was saved."));
      return;
    }
    setPreview(result.body.preview as Preview);
  }

  async function confirm() {
    if (!preview) return;
    setBusy(true);
    setError("");
    const result = await postJson(endpoint, { mode: "confirm", csv, digest: preview.digest }, "The import could not be completed.");
    setBusy(false);
    if (!result.ok) {
      setError(String(result.body.message ?? "The import could not be completed. Nothing was saved."));
      // The list changed under the preview: ask for a fresh one.
      setPreview(null);
      return;
    }
    const saved = result.body.result as { created: number; updated: number; unchanged: number; skipped: number };
    setDone(`${saved.created} new, ${saved.updated} updated, ${saved.unchanged} unchanged, ${saved.skipped} skipped.`);
    setPreview(null);
    setCsv("");
    setFileName("");
    router.refresh();
  }

  const changes = preview ? preview.counts.NEW + preview.counts.UPDATED : 0;
  const listed = preview ? [...preview.rows.filter((row) => row.status === "PROBLEM"), ...preview.rows.filter((row) => row.status !== "PROBLEM" && row.status !== "UNCHANGED")] : [];

  return (
    <section aria-labelledby="constituency-import-title" className="panel form-stack">
      <div className="section-heading">
        <div>
          <h2 id="constituency-import-title"><FileUp aria-hidden="true" size={16} /> Import the delegate list</h2>
          <p className="field-help">
            A CSV with a <strong>name</strong> column (or <strong>first name</strong> and <strong>last name</strong>), <strong>church</strong> and <strong>type</strong>
            (regular, at large, alternate or observer). Optional: <strong>area</strong>, <strong>email</strong> and <strong>alternate for</strong> (the regular delegate an alternate stands in for).
            Up to {MAX_IMPORT_ROWS.toLocaleString("en-US")} rows. You see everything before anything is saved. Importing again updates the delegates it matches
            (by email, or by name and church) and never adds a second copy. A blank area or email in the file keeps what is already saved.
          </p>
        </div>
      </div>
      <label>
        CSV file
        <input accept=".csv,text/csv" onChange={(changeEvent) => void chooseFile(changeEvent)} type="file" />
        {fileName && <span className="field-help">{fileName}</span>}
      </label>
      <div className="intro-actions">
        <button className={`secondary-button ${styles.previewButton}`} disabled={busy || csv.trim() === ""} onClick={() => void runPreview()} type="button">
          {busy && !preview ? "Reading…" : "Preview"}
        </button>
      </div>
      {error && <FormMessage message={notSavedMessage(error)} tone="error" />}
      {done && <FormMessage message={savedMessage(done)} tone="success" />}
      {preview && (
        <div aria-label="Import preview" className="form-stack">
          <p role="status">
            <strong>{preview.counts.NEW}</strong> new, <strong>{preview.counts.UPDATED}</strong> updated, <strong>{preview.counts.UNCHANGED}</strong> unchanged,
            {" "}<strong>{preview.counts.PROBLEM}</strong> with a problem. Nothing has been saved yet. Rows with a problem are skipped.
          </p>
          {listed.length > 0 && (
            <div className={`report-table-wrap ${styles.previewScroll}`}>
              <table className="report-table table-cards" role="table">
                <caption className="sr-only">Rows that are new, updated or have a problem</caption>
                <thead role="rowgroup">
                  <tr role="row"><th role="columnheader" scope="col">Line</th><th role="columnheader" scope="col">Name</th><th role="columnheader" scope="col">Church</th><th role="columnheader" scope="col">Type</th><th role="columnheader" scope="col">Result</th></tr>
                </thead>
                <tbody role="rowgroup">
                  {listed.slice(0, SHOWN_ROWS).map((row) => (
                    <tr key={row.line} role="row">
                      <th role="rowheader" scope="row">Line {row.line}</th>
                      <td {...cardCell("Name")} translate="no">{row.name || "Not read"}</td>
                      <td {...cardCell("Church")} translate="no">{row.church || "Not read"}</td>
                      <td {...cardCell("Type")}>{row.type || "Not read"}</td>
                      <td {...cardCell("Result")}>
                        <span className={`status-chip ${STATUS_TONE[row.status]}`}>{STATUS_WORDS[row.status]}</span>
                        {row.reasons.length > 0 && <span className={styles.help}> {row.reasons.join(" ")}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {listed.length > SHOWN_ROWS && <p className="field-help">The first {SHOWN_ROWS} of the {listed.length} rows that change or have a problem are listed. The counts above cover every row.</p>}
          <div className="intro-actions">
            <button className="primary-button" disabled={busy || changes === 0} onClick={() => void confirm()} type="button">
              {busy ? "Saving…" : `Save ${changes} ${changes === 1 ? "delegate" : "delegates"}`}
            </button>
            <button className="text-button" disabled={busy} onClick={() => setPreview(null)} type="button">Cancel</button>
          </div>
          {changes === 0 && <p className="field-help">Every row is already on the list as it is, or has a problem to fix in the file first.</p>}
        </div>
      )}
    </section>
  );
}
