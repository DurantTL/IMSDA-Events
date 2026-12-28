"use client";

import { useEffect, useRef, useState } from "react";
import { FormMessage, savedMessage } from "@/components/form-message";
import { sendJson } from "@/components/use-field-errors";
import { MAX_GROUP_CSV_CHARS, type FillPreview, type GroupTypeView, type ImportPreview, type PlannedMove } from "@/modules/attendee-groups/domain";
import styles from "@/components/attendee-groups.module.css";

type Preview = ({ source: "fill" } & FillPreview) | ({ source: "import" } & ImportPreview);

const people = (count: number) => (count === 1 ? "1 person" : `${count} people`);

function MoveList({ moves }: { moves: PlannedMove[] }) {
  const groups = [...new Set(moves.map((move) => move.groupName))].sort((left, right) => left.localeCompare(right, "en-US"));
  return groups.map((group) => (
    <div className={styles.planGroup} key={group}>
      <h3 translate="no">{group}</h3>
      <ul className={styles.roster}>
        {moves.filter((move) => move.groupName === group).map((move) => (
          <li key={move.attendeeId}>
            <strong translate="no">{move.name}</strong>, <span translate="no">{move.confirmationCode}</span>
            {move.fromGroupName && <>, moves from <span translate="no">{move.fromGroupName}</span></>}
          </li>
        ))}
      </ul>
    </div>
  ));
}

function summary(preview: Preview) {
  const rows = (count: number) => (count === 1 ? "1 row" : `${count} rows`);
  return [
    preview.moves.length === 0 ? "Nothing to apply." : `${people(preview.moves.length)} would be placed.`,
    preview.source === "fill" && preview.unplaced.length > 0 ? `${people(preview.unplaced.length)} would stay without a group.` : "",
    preview.source === "fill" && preview.remaining > 0 ? `${people(preview.remaining)} more ${preview.remaining === 1 ? "is" : "are"} left for another run: apply this preview, then preview again.` : "",
    preview.source === "fill" ? preview.reserved.join(" ") : "",
    preview.source === "import" && preview.problems.length > 0 ? `${rows(preview.problems.length)} will not be imported.` : "",
    preview.source === "import" && preview.unchanged > 0 ? `${rows(preview.unchanged)} ${preview.unchanged === 1 ? "changes" : "change"} nothing.` : "",
  ].filter(Boolean).join(" ");
}

/** Filling groups and importing from a CSV (#89). Each shows a preview first; nothing changes until staff apply it. */
export function AttendeeGroupFill({ base, type, hasGroups, onApplied }: { base: string; type: GroupTypeView; hasGroups: boolean; onApplied: () => Promise<void> }) {
  const url = `${base}/types/${encodeURIComponent(type.id)}`;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"" | "fill" | "import" | "apply">("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  const file = useRef<HTMLInputElement>(null);
  const fillButton = useRef<HTMLButtonElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const applyButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // A disabled or removed button drops focus to the page, so it is put somewhere once the work is done.
  const focusNext = useRef<React.RefObject<HTMLElement | null> | null>(null);
  useEffect(() => {
    if (busy !== "" || !focusNext.current) return;
    focusNext.current.current?.focus();
    focusNext.current = null;
  }, [busy, preview]);
  const fail = (text: string) => setMessage({ tone: "error", text });

  async function fill() {
    setBusy("fill");
    setPreview(null);
    setMessage({ tone: "success", text: "" });
    try {
      const response = await fetch(`${url}/fill`, { cache: "no-store" });
      const body = await response.json() as FillPreview & { message?: string };
      focusNext.current = response.ok ? heading : fillButton;
      if (response.ok) setPreview({ source: "fill", ...body });
      else fail(body.message ?? "The preview could not be made. Try again.");
    } catch {
      focusNext.current = fillButton;
      fail("The preview could not be made. Check your connection and try again.");
    }
    setBusy("");
  }

  async function importFile(chosen: File) {
    setPreview(null);
    setMessage({ tone: "success", text: "" });
    if (chosen.size > MAX_GROUP_CSV_CHARS) { fail("That file is too large. Split it into smaller files."); return; }
    setBusy("import");
    const result = await sendJson<ImportPreview>(`${url}/import`, "POST", { csv: await chosen.text() });
    focusNext.current = "error" in result ? importButton : heading;
    if ("error" in result) fail(result.reason ?? "The file could not be read. Check your connection and try again.");
    else setPreview({ source: "import", ...result.data });
    setBusy("");
  }

  async function apply() {
    if (!preview) return;
    setBusy("apply");
    const moves = preview.moves.map(({ attendeeId, groupId, fromGroupId }) => ({ attendeeId, groupId, fromGroupId }));
    const result = await sendJson(`${url}/apply`, "POST", { moves });
    focusNext.current = "error" in result ? applyButton : fillButton;
    if ("error" in result) fail(result.error);
    else {
      setPreview(null);
      setMessage({ tone: "success", text: savedMessage(`${people(moves.length)} placed.`) });
      await onApplied();
    }
    setBusy("");
  }

  function close() {
    setPreview(null);
    fillButton.current?.focus();
  }

  return (
    <section aria-labelledby="attendee-group-fill-heading" className="panel page-stack">
      <h2 id="attendee-group-fill-heading">Fill or import: <span translate="no">{type.name}</span></h2>
      {!hasGroups ? <p className={styles.muted}>Add a group above before you can fill or import.</p> : (
        <>
          <p className={styles.muted}>Both show a preview first. Nothing changes until you apply it.</p>
          <div className={styles.toolbar}>
            <button className="secondary-button" disabled={busy !== ""} onClick={() => void fill()} ref={fillButton} type="button">{busy === "fill" ? "Working…" : "Preview filling groups"}</button>
            <button className="secondary-button" disabled={busy !== ""} onClick={() => file.current?.click()} ref={importButton} type="button">{busy === "import" ? "Reading…" : "Import from CSV"}</button>
            <input accept=".csv,text/csv" aria-label="CSV file to import" className="sr-only" onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ""; if (chosen) void importFile(chosen); }} ref={file} tabIndex={-1} type="file" />
          </div>
          <p className={styles.muted}>A CSV needs the columns Registration code, First name, Last name and Group. The download on Lists for all groups has them.</p>
          {preview && <h3 className={styles.previewHeading} ref={heading} tabIndex={-1}>Preview</h3>}
          {/* Always mounted, so a new preview is announced. */}
          <p className={styles.muted} role="status">{preview ? summary(preview) : ""}</p>
          {preview && (
            <div className={styles.stack}>
              <MoveList moves={preview.moves} />
              {preview.source === "fill" && preview.unplaced.length > 0 && (
                <div className={styles.planGroup}>
                  <h3>Not placed</h3>
                  <ul className={styles.roster}>
                    {preview.unplaced.map((row) => <li key={row.attendeeId}><strong translate="no">{row.name}</strong>, <span translate="no">{row.confirmationCode}</span>. {row.reason}</li>)}
                  </ul>
                </div>
              )}
              {preview.source === "fill" && preview.unmet.length > 0 && (
                <div className={styles.planGroup}>
                  <h3>Preferences not met</h3>
                  <ul className={styles.roster}>
                    {preview.unmet.map((text) => <li key={text} translate="no">{text}</li>)}
                  </ul>
                </div>
              )}
              {preview.source === "import" && preview.problems.length > 0 && (
                <div className={styles.planGroup}>
                  <h3>Rows with problems</h3>
                  <ul className={styles.roster}>
                    {preview.problems.map((row) => <li key={row.row}>Row {row.row}, <strong translate="no">{row.name}</strong>. {row.reason}</li>)}
                  </ul>
                </div>
              )}
              <div className={styles.actions}>
                {preview.moves.length > 0 && <button className="primary-button" disabled={busy !== ""} onClick={() => void apply()} ref={applyButton} type="button">{busy === "apply" ? "Saving…" : `Apply to ${people(preview.moves.length)}`}</button>}
                <button className="secondary-button" disabled={busy !== ""} onClick={close} type="button">Close preview</button>
              </div>
            </div>
          )}
        </>
      )}
      <FormMessage alwaysMounted message={message.text} tone={message.tone} />
    </section>
  );
}
