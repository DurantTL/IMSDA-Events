"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EadventistPreviewTable } from "@/components/eadventist-preview-table";
import { savedMessage } from "@/components/form-message";
import { cardCell } from "@/components/table-card-labels";
import styles from "@/components/organization-pages.module.css";
import type { EadventistListName } from "@/modules/organizations/eadventist-sync";
import type { SyncListState, SyncReview } from "@/modules/organizations/eadventist-sync-repository";

const titles: Record<EadventistListName, string> = { ORGANIZATIONS: "Churches and schools", OFFICERS: "Church and school officers" };
const officerLabels = { NEW: "New", UPDATED: "Updated", REMOVED: "Removed" } as const;
const officerTone = { NEW: "green", UPDATED: "purple", REMOVED: "gold" } as const;

/**
 * Fetch a list from eAdventist, review what saving it would change, then save or
 * discard it (#246). `initialReview` starts on a reviewed list (render tests).
 */
export function EadventistSyncWorkspace({ lists, initialReview }: { lists: SyncListState[]; initialReview?: { id: string; review: SyncReview } }) {
  const router = useRouter();
  const [open, setOpen] = useState<{ id: string; review: SyncReview } | null>(initialReview ?? null);
  const [saved, setSaved] = useState(false);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  // What is waiting on a yes: removing officers, discarding, or replacing a waiting list.
  const [confirming, setConfirming] = useState<{ title: string; body: string; label: string; act: () => void } | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function call<T>(body: Record<string, unknown>): Promise<T> {
    const response = await fetch("/api/admin/organizations/eadventist-sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({})) as T & { message?: string; error?: string };
    if (!response.ok) throw Object.assign(new Error(result.message ?? "That didn't work. Try again."), { code: result.error });
    return result;
  }

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await work();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work. Try again.");
    } finally {
      setBusy(false);
      router.refresh();
    }
  }

  async function show(id: string, chosen: Record<string, string>) {
    const next = await call<SyncReview>({ action: "review", id, choices: chosen });
    // Kept only once the review that used them succeeds, so Save sends what is on screen.
    setChoices(chosen);
    setOpen({ id, review: next });
    setSaved(false);
  }

  const fetchList = (list: EadventistListName) => run(async () => {
    const { id } = await call<{ id: string }>({ action: "fetch", list });
    await show(id, {});
  });

  const askToFetch = (entry: SyncListState) => {
    if (!entry.waiting) return void fetchList(entry.list);
    setConfirming({
      title: "Replace the waiting list?",
      body: "The list waiting for review will be discarded without being saved. Fetching uses one of this hour's requests.",
      label: "Discard it and fetch",
      act: () => { setOpen(null); void fetchList(entry.list); },
    });
  };

  const save = () => run(async () => {
    if (!open) return;
    setSaving(true);
    try {
      const review = await call<SyncReview>({ action: "save", id: open.id, version: open.review.version, choices });
      setOpen({ id: open.id, review });
      setSaved(true);
      setMessage(savedMessage());
    } catch (caught) {
      // The directory moved on: show the new changes under the message, ready to check and save.
      if ((caught as { code?: string }).code === "CHANGED") await show(open.id, choices);
      throw caught;
    } finally {
      setSaving(false);
    }
  });

  const askToSave = () => {
    const plan = open?.review.list === "OFFICERS" ? open.review.plan : null;
    if (!plan || plan.counts.removed === 0) return void save();
    const many = plan.counts.removed * 2 > plan.stored ? " That is more than half of the officers on file, so check the list is complete before you go on." : "";
    setConfirming({
      title: `Remove ${plan.counts.removed} officer${plan.counts.removed === 1 ? "" : "s"}?`,
      body: `Saving deletes ${plan.counts.removed} of the ${plan.stored} officers on file because this list no longer has them.${many}`,
      label: "Save and remove",
      act: () => void save(),
    });
  };

  const askToDiscard = (id: string) => setConfirming({
    title: "Discard this list?",
    body: "Nothing from it is saved. Getting it again uses one of this hour's requests.",
    label: "Discard list",
    act: () => void run(async () => {
      await call({ action: "discard", id });
      setOpen((current) => (current?.id === id ? null : current));
      setMessage("Discarded. Nothing was saved.");
    }),
  });

  const review = open?.review;
  const changes = !review ? 0 : review.list === "OFFICERS" ? review.plan.changes.length : review.preview.counts.new + review.preview.counts.updated;
  const waitingChoices = review?.list === "ORGANIZATIONS" ? review.preview.needsChoice : 0;

  return (
    <>
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {message && <div className="inline-notice" role="status">{message}</div>}
      {lists.map((entry) => (
        <section aria-labelledby={`eadventist-${entry.list}`} className="panel" key={entry.list}>
          <h2 className={styles.panelTitle} id={`eadventist-${entry.list}`}>{titles[entry.list]}</h2>
          <p className={styles.note}>
            {entry.unavailable ?? `${entry.requestsLeft} of 4 requests left this hour.`}
            {entry.waiting ? " A fetched list is waiting for review." : ""}
          </p>
          <div className="form-actions">
            <button className="secondary-button" disabled={busy || Boolean(entry.unavailable) || entry.requestsLeft === 0} onClick={() => askToFetch(entry)} type="button">
              Fetch {titles[entry.list].toLowerCase()}
            </button>
            {entry.waiting && entry.waiting.id !== open?.id && (
              <button className="secondary-button" disabled={busy} onClick={() => void run(() => show(entry.waiting!.id, {}))} type="button">
                Review the waiting {titles[entry.list].toLowerCase()} list
              </button>
            )}
            {/* A list that can't be reviewed (a wrong conference code) can still be thrown away. */}
            {entry.waiting && entry.waiting.id !== open?.id && (
              <button className="secondary-button" disabled={busy} onClick={() => askToDiscard(entry.waiting!.id)} type="button">
                Discard the waiting {titles[entry.list].toLowerCase()} list
              </button>
            )}
          </div>
        </section>
      ))}
      {open && review && (
        <section aria-labelledby="eadventist-review" className="panel">
          <h2 className={styles.panelTitle} id="eadventist-review">{saved ? "What was saved" : `Review ${titles[review.list].toLowerCase()} before saving`}</h2>
          <p className={styles.statusLine}>
            <strong>{saved ? savedMessage() : "Nothing is saved yet. These are proposed changes."}</strong>
            {waitingChoices > 0 && <strong> {waitingChoices} possible {waitingChoices === 1 ? "match needs" : "matches need"} a choice before you can save.</strong>}
            {!saved && changes === 0 && waitingChoices === 0 && <span> There is nothing new or changed to save.</span>}
          </p>
          {review.list === "ORGANIZATIONS" ? (
            <EadventistPreviewTable
              busy={busy}
              onChoose={(eadventistId, value) => void run(() => show(open.id, { ...choices, [eadventistId]: value }))}
              preview={review.preview}
              saved={saved}
            />
          ) : (
            <>
              <p className={styles.note}>
                {review.plan.counts.new} new, {review.plan.counts.updated} updated, {review.plan.counts.removed} removed, {review.plan.counts.unchanged} unchanged.
                {review.plan.counts.unmatched > 0 && ` ${review.plan.counts.unmatched} left out because their church or school isn't in the directory yet.`}
                {review.dropped > 0 && ` ${review.dropped} row${review.dropped === 1 ? "" : "s"} from eAdventist had no church, position or name and could not be read, so an officer in one may show as removed.`}
                {" "}Saving officers creates no accounts and gives no one access.
              </p>
              <div className="report-table-wrap">
                <table className="report-table table-cards table-cards-wide" role="table">
                  <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Name</th><th role="columnheader" scope="col">Church or school</th><th role="columnheader" scope="col">Position</th><th role="columnheader" scope="col">Contact</th><th role="columnheader" scope="col">{saved ? "What was saved" : "Proposed change"}</th></tr></thead>
                  <tbody role="rowgroup">
                    {review.plan.changes.map((change, index) => (
                      <tr key={change.officerId ?? `new-${index}`} role="row">
                        <th className="org-cell-name" role="rowheader" scope="row" translate="no">{change.name}</th>
                        <td {...cardCell("Church or school")} translate="no">{change.organizationName}</td>
                        <td {...cardCell("Position")}>{change.position}</td>
                        <td {...cardCell("Contact")}>{[change.email, change.mobile].filter(Boolean).join(", ") || "None"}</td>
                        <td {...cardCell(saved ? "What was saved" : "Proposed change")}><span className={`status-chip ${officerTone[change.action]}`}>{officerLabels[change.action]}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          <div className="form-actions">
            {saved ? (
              <button className="secondary-button" onClick={() => setOpen(null)} type="button">Close</button>
            ) : (
              <>
                <button className="secondary-button" disabled={busy} onClick={() => askToDiscard(open.id)} type="button">Discard</button>
                <button className="primary-button" disabled={busy || changes === 0 || waitingChoices > 0} onClick={askToSave} type="button">
                  {saving ? "Saving…" : `Save ${changes} change${changes === 1 ? "" : "s"}`}
                </button>
              </>
            )}
          </div>
        </section>
      )}
      <ConfirmDialog
        confirmLabel={confirming?.label ?? ""}
        destructive
        onCancel={() => setConfirming(null)}
        onConfirm={() => { const act = confirming?.act; setConfirming(null); act?.(); }}
        open={confirming !== null}
        title={confirming?.title ?? ""}
      >
        <p>{confirming?.body}</p>
      </ConfirmDialog>
    </>
  );
}
