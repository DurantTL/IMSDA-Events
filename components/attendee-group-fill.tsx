"use client";

import { useRef, useState } from "react";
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

/** Filling groups and importing from a CSV (#89). Each shows a preview first; nothing changes until staff apply it. */
export function AttendeeGroupFill({ base, type, hasGroups, onApplied }: { base: string; type: GroupTypeView; hasGroups: boolean; onApplied: () => Promise<void> }) {
  const url = `${base}/types/${encodeURIComponent(type.id)}`;
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState<"" | "fill" | "import" | "apply">("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  const file = useRef<HTMLInputElement>(null);
  const fail = (text: string) => setMessage({ tone: "error", text });

  async function fill() {
    setBusy("fill");
    setPreview(null);
    setMessage({ tone: "success", text: "" });
    try {
      const response = await fetch(`${url}/fill`, { cache: "no-store" });
      const body = await response.json() as FillPreview & { message?: string };
      if (response.ok) setPreview({ source: "fill", ...body });
      else fail(body.message ?? "The preview could not be made. Try again.");
    } catch {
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
    if ("error" in result) fail(result.reason ?? "The file could not be read. Check your connection and try again.");
    else setPreview({ source: "import", ...result.data });
    setBusy("");
  }

  async function apply() {
    if (!preview) return;
    setBusy("apply");
    const moves = preview.moves.map(({ attendeeId, groupId, fromGroupId }) => ({ attendeeId, groupId, fromGroupId }));
    const result = await sendJson(`${url}/apply`, "POST", { moves });
    if ("error" in result) fail(result.error);
    else {
      setPreview(null);
      setMessage({ tone: "success", text: savedMessage(`${people(moves.length)} placed.`) });
      await onApplied();
    }
    setBusy("");
  }

  return (
    <section aria-labelledby="attendee-group-fill-heading" className="panel page-stack">
      <h2 id="attendee-group-fill-heading">Fill or import: <span translate="no">{type.name}</span></h2>
      {!hasGroups ? <p className={styles.muted}>Add a group above before you can fill or import.</p> : (
        <>
          <p className={styles.muted}>Both show a preview first. Nothing changes until you apply it.</p>
          <div className={styles.toolbar}>
            <button className="secondary-button" disabled={busy !== ""} onClick={() => void fill()} type="button">{busy === "fill" ? "Working…" : "Preview filling groups"}</button>
            <button className="secondary-button" disabled={busy !== ""} onClick={() => file.current?.click()} type="button">{busy === "import" ? "Reading…" : "Import from CSV"}</button>
            <input accept=".csv,text/csv" className="sr-only" onChange={(event) => { const chosen = event.target.files?.[0]; event.target.value = ""; if (chosen) void importFile(chosen); }} ref={file} tabIndex={-1} type="file" />
          </div>
          <p className={styles.muted}>A CSV needs the columns Registration code, First name, Last name and Group. The download on Lists for all groups has them.</p>
          {preview && (
            <div aria-label="Preview" className={styles.stack} role="region">
              <p role="status">
                {preview.moves.length === 0 ? "Nothing to apply." : `${people(preview.moves.length)} would be placed.`}
                {preview.source === "fill" && preview.unplaced.length > 0 && ` ${people(preview.unplaced.length)} would stay without a group.`}
                {preview.source === "import" && preview.problems.length > 0 && ` ${preview.problems.length === 1 ? "1 row" : `${preview.problems.length} rows`} will not be imported.`}
                {preview.source === "import" && preview.unchanged > 0 && ` ${preview.unchanged === 1 ? "1 row changes" : `${preview.unchanged} rows change`} nothing.`}
              </p>
              <MoveList moves={preview.moves} />
              {preview.source === "fill" && preview.unplaced.length > 0 && (
                <div className={styles.planGroup}>
                  <h3>Not placed</h3>
                  <ul className={styles.roster}>
                    {preview.unplaced.map((row) => <li key={row.attendeeId}><strong translate="no">{row.name}</strong>, <span translate="no">{row.confirmationCode}</span>. {row.reason}</li>)}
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
                {preview.moves.length > 0 && <button className="primary-button" disabled={busy !== ""} onClick={() => void apply()} type="button">{busy === "apply" ? "Saving…" : `Apply to ${people(preview.moves.length)}`}</button>}
                <button className="secondary-button" disabled={busy !== ""} onClick={() => setPreview(null)} type="button">Close preview</button>
              </div>
            </div>
          )}
        </>
      )}
      <FormMessage alwaysMounted message={message.text} tone={message.tone} />
    </section>
  );
}
