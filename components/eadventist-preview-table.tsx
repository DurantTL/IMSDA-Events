"use client";

import { cardCell } from "@/components/table-card-labels";
import styles from "@/components/organization-pages.module.css";
import { disbandedNotice, NEW_RECORD, organizationKindLabels } from "@/modules/organizations/eadventist-import";
import type { ImportPreview } from "@/modules/organizations/eadventist-import-repository";

const actionLabels = { NEW: "New", UPDATED: "Updated", UNCHANGED: "Unchanged", SKIPPED: "Skipped" } as const;
const actionTone = { NEW: "green", UPDATED: "purple", UNCHANGED: "", SKIPPED: "gold" } as const;

/** The list of organizations a file (#649) or a fetch (#246) would add or update, with match choices. */
export function EadventistPreviewTable({ preview, saved, busy, onChoose }: {
  preview: ImportPreview;
  saved: boolean;
  busy: boolean;
  onChoose: (eadventistId: string, value: string) => void;
}) {
  return (
    <>
    <p className={styles.note}>
      {preview.counts.new} new, {preview.counts.updated} updated, {preview.counts.unchanged} unchanged, {preview.counts.skipped} skipped. {preview.counts.flagged} with a disbanded date on file to review.
      {" "}Church map locations: {preview.locationCounts.created} to create, {preview.locationCounts.updated} to update (town, state and ZIP only; hand-set locations are never changed).
    </p>
    {preview.rejected.length > 0 && (
      <div className="inline-notice" role="status">
        <strong>{preview.rejected.length} {preview.rejected.length === 1 ? "row was" : "rows were"} not read:</strong>
        <ul>
          {preview.rejected.map((row) => <li key={row.line}>Row {row.line}{row.name ? ` (${row.name})` : ""}: {row.reason}</li>)}
        </ul>
      </div>
    )}
    <div className="report-table-wrap">
      <table className="report-table table-cards table-cards-wide" role="table">
        <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Row</th><th role="columnheader" scope="col">Name</th><th role="columnheader" scope="col">Kind</th><th role="columnheader" scope="col">{saved ? "What was saved" : "Proposed change"}</th></tr></thead>
        <tbody role="rowgroup">
          {preview.items.map((item) => (
            <tr key={item.line} role="row">
              <td {...cardCell("Row")}>{item.line}</td>
              <th className="org-cell-name" role="rowheader" scope="row" translate="no">{item.name}</th>
              <td {...cardCell("Kind")}>{organizationKindLabels[item.kind]}</td>
              <td {...cardCell(saved ? "What was saved" : "Proposed change")}>
                <span className={`status-chip ${actionTone[item.action]}`}>{actionLabels[item.action]}</span>
                {(item.possibleMatches.length > 0 || item.needsChoice) && <span className="status-chip gold">{item.needsChoice ? "Possible match — choose" : "Possible match"}</span>}
                <span className={styles.cellNotes}>
                  {item.notes.map((note) => <span key={note}>{note}</span>)}
                </span>
                {(item.possibleMatches.length > 0 || item.needsChoice) && !saved && (
                  <select
                    aria-label={`Possible match for ${item.name}`}
                    className={styles.matchSelect}
                    disabled={busy}
                    onChange={(event) => onChoose(item.eadventistId, event.target.value)}
                    value={item.selectedMatch ?? ""}
                  >
                    {item.selectedMatch === null && <option value="">Choose…</option>}
                    {item.possibleMatches.map((match) => <option key={match.id} value={match.id}>Link to {match.name}</option>)}
                    <option value={NEW_RECORD}>Create new</option>
                  </select>
                )}
                <span className={styles.cellNotes}>
                  {item.locationAction && <span>{item.locationAction === "CREATE" ? (saved ? "Map location was created." : "Map location will be created.") : (saved ? "Map location was updated." : "Map location will be updated.")}</span>}
                  {item.disbandedOn && <span>{disbandedNotice(item.disbandedOn, true)}</span>}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}
