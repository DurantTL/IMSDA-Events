"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, FileUp } from "lucide-react";
import { EadventistPreviewTable } from "@/components/eadventist-preview-table";
import { HEADER_ACTION_ID, useRegisterOrganizationAction } from "@/components/organization-header-action";
import styles from "@/components/organization-pages.module.css";
import type { ImportPreview } from "@/modules/organizations/eadventist-import-repository";


type ApiError = { message?: string; issues?: Array<{ message?: string }> };

/**
 * Admin upload for the eAdventist organizations export (#649): choose the CSV,
 * review what it would add, update, leave alone, or flag, then save. The file
 * stays in this page's memory and is sent again on save, so the server plans
 * the save from the database as it is then. `initialPreview` starts on an
 * already-read file (render tests). The page header's one filled button chooses
 * the file, and becomes Save once a preview is ready (#1592); it stays focusable
 * and holds clicks back while reading, saving or waiting on a match choice.
 */
export function EadventistImportWorkspace({ initialPreview }: { initialPreview?: ImportPreview }) {
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(initialPreview ?? null);
  const [saved, setSaved] = useState(false);
  // "Possible match" choices: OrganizationID to a stored organization id, or "NEW".
  const [choices, setChoices] = useState<Record<string, string>>({});
  // Which call is running: "check" re-reads the preview (nothing is saved), "save" is the confirming call.
  const [running, setRunning] = useState<"check" | "save" | null>(null);
  const busy = running !== null;
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  async function send(text: string, confirm: boolean, chosen: Record<string, string> = choices) {
    setRunning(confirm ? "save" : "check");
    setError("");
    try {
      const response = await fetch("/api/admin/organizations/eadventist-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv: text, confirm, choices: chosen }),
      });
      const result = await response.json().catch(() => ({})) as ImportPreview & ApiError;
      if (!response.ok || !result.items) throw new Error(result.message ?? result.issues?.[0]?.message ?? "That file couldn't be read.");
      setPreview(result);
      setSaved(confirm);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That file couldn't be read.");
    } finally {
      setRunning(null);
    }
  }

  async function readFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv") && !file.type.toLowerCase().startsWith("text/")) {
      setError("Choose a .csv file.");
      return;
    }
    const text = await file.text();
    setCsv(text);
    setSaved(false);
    setChoices({});
    await send(text, false, {});
  }

  const counts = preview?.counts;
  const changes = counts ? counts.new + counts.updated : 0;
  const waiting = preview?.needsChoice ?? 0;

  // The header button's label and what it does follow the step: choose a file, then save what was reviewed.
  const reviewing = Boolean(preview && counts && !saved);
  const saveLabel = `Save ${changes} change${changes === 1 ? "" : "s"}`;
  const latest = useRef<() => void>(() => {});
  // The latest handler is kept in an effect, so the stable `run` the header button calls is never stale.
  useEffect(() => {
    latest.current = () => {
      if (reviewing) { if (csv && changes > 0 && waiting === 0) void send(csv, true); }
      else fileInput.current?.click();
    };
  });
  const run = useCallback(() => latest.current(), []);
  const registerAction = useRegisterOrganizationAction();
  const blocked = reviewing && (!csv || changes === 0 || waiting > 0);
  const label = reviewing ? saveLabel : "Choose CSV file";
  const busyLabel = running === "save" ? "Saving…" : reviewing ? "Checking…" : "Reading…";
  useEffect(() => {
    registerAction({ run, busy, blocked, label, busyLabel });
    return () => registerAction(null);
  }, [registerAction, run, busy, blocked, label, busyLabel]);

  return (
    <section className="panel" aria-labelledby="eadventist-import-title">
      <h2 className={styles.panelTitle} id="eadventist-import-title">{preview && counts ? (saved ? "What was saved" : "Review before saving") : "Choose the file"}</h2>
      <p className={styles.note}>
        Nothing is saved until you review the list and choose Save. Records are matched by their eAdventist OrganizationID, so uploading a newer
        file updates them instead of adding copies. Whether a record is active is never changed by an upload; use the directory list for that.
      </p>
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {/* Always mounted, so the header's Choose CSV file button can open the chooser; hidden once a file is being reviewed. */}
      <label className="club-import-upload" hidden={Boolean(preview)}>
        <FileUp aria-hidden="true" size={24} />
        <strong>{busy ? "Reading…" : "Choose the eAdventist organizations CSV"}</strong>
        <input accept=".csv,text/csv" className="sr-only" disabled={busy} onChange={readFile} ref={fileInput} type="file" />
      </label>
      {preview && counts && (
        <>
          <p className={styles.statusLine} data-testid="eadventist-import-summary">
            {saved
              ? <><CheckCircle2 aria-hidden="true" size={14} /> <strong>Saved.</strong> These changes are now in the directory.</>
              : <strong>Nothing is saved yet. These are proposed changes.</strong>}
            {waiting > 0 && <strong>{waiting} possible {waiting === 1 ? "match needs" : "matches need"} a choice before you can save. </strong>}
            {!saved && changes === 0 && waiting === 0 && <span>There is nothing new or changed to save.</span>}
          </p>
          <EadventistPreviewTable
            busy={busy}
            onChoose={(eadventistId, value) => {
              const next = { ...choices, [eadventistId]: value };
              setChoices(next);
              if (csv) void send(csv, false, next);
            }}
            preview={preview}
            saved={saved}
          />
          <div className="form-actions">
            <button className="secondary-button" disabled={busy} onClick={() => { setPreview(null); setCsv(null); setSaved(false); setChoices({}); }} type="button">
              {saved ? "Upload another file" : "Cancel"}
            </button>
            {!saved && (
              <p className={styles.note}>
                Save is at the top of the page.{" "}
                <button className={`text-button ${styles.textButton}`} onClick={() => document.getElementById(HEADER_ACTION_ID)?.focus()} type="button">Go to Save</button>
              </p>
            )}
          </div>
        </>
      )}
    </section>
  );
}
