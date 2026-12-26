"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SubmitButton } from "@/components/submit-button";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { REQUIREMENT_NOTE_MAX, type RequirementProgressItem, type RequirementProgressView } from "@/modules/requirement-progress/domain";
import styles from "./honor-requirement-progress.module.css";

type Problem = { message?: string; issues?: Array<{ message?: string }> };
const problemText = (body: Problem, fallback: string) => body.message ?? body.issues?.[0]?.message ?? fallback;

/**
 * Requirement tracking for one member's in-progress honor (#1689): each requirement with a tick (date, who signed off,
 * optional note), the percent complete, and, once every requirement is ticked, "Mark honor complete" for a director or
 * deputy (`canSignOff`), which records the honor through the honor record's own path; a registrar sees a plain note
 * instead. The signer of each tick is always the signed-in leader.
 */
export function HonorRequirementProgress({
  base,
  memberId,
  honorId,
  honorName,
  memberName,
  canSignOff,
  onChanged,
  onClose,
}: {
  /** `/api/attendee/clubs/<organizationId>` */
  base: string;
  memberId: string;
  honorId: string;
  honorName: string;
  memberName: string;
  /** A director or deputy: the "Mark honor complete" offer is shown only to them (the server checks again). */
  canSignOff: boolean;
  /** Called after the honor was marked complete, so the page can refresh the honor list. */
  onChanged: () => void;
  onClose: () => void;
}) {
  const url = `${base}/roster/${encodeURIComponent(memberId)}/honor-requirements/${encodeURIComponent(honorId)}`;
  const [view, setView] = useState<RequirementProgressView | null>(null);
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [date, setDate] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [unticking, setUnticking] = useState<RequirementProgressItem | null>(null);
  const [completing, setCompleting] = useState(false);
  const [switchingTo, setSwitchingTo] = useState<RequirementProgressItem | null>(null);
  const [completionDate, setCompletionDate] = useState("");
  const request = useRef(0);
  const confirming = Boolean(unticking) || completing || Boolean(switchingTo);
  const dialogRef = useAccessibleDialog<HTMLElement>(!confirming, onClose);
  // A typed note is unsaved work (B6); an open date alone is not.
  useUnsavedChangesGuard(openKey !== null && note.trim() !== "", "You have a requirement note you have not saved. Leave this page and discard it?");

  // The fetch itself sets no state; the caller applies the answer (an effect may not set state synchronously).
  async function fetchView(): Promise<{ view: RequirementProgressView } | { error: string }> {
    try {
      const response = await fetch(url, { cache: "no-store" });
      const body = await response.json().catch(() => ({})) as RequirementProgressView & Problem;
      if (!response.ok || !Array.isArray(body.sections)) return { error: problemText(body, "The requirements could not be loaded.") };
      return { view: body };
    } catch {
      return { error: "The requirements could not be loaded. Check your connection and try again." };
    }
  }

  function applyLoaded(mine: number, result: { view: RequirementProgressView } | { error: string }) {
    if (mine !== request.current) return;
    if ("error" in result) { setLoadError(result.error); return; }
    setView(result.view);
    setCompletionDate((current) => current || result.view.suggestedCompletionDate || "");
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps -- load once when the dialog opens; Retry loads again
  useEffect(() => { const mine = ++request.current; void fetchView().then((result) => applyLoaded(mine, result)); }, []);

  function retry() {
    setLoadError("");
    const mine = ++request.current;
    void fetchView().then((result) => applyLoaded(mine, result));
  }

  async function send(method: "POST" | "DELETE", body: unknown, target = url) {
    setSaving(true);
    setError("");
    setErrorKey(null);
    try {
      const response = await fetch(target, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({})) as RequirementProgressView & Problem;
      if (!response.ok) throw new Error(problemText(result, "That could not be saved."));
      setView(result);
      return true;
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be saved.");
      return false;
    } finally {
      setSaving(false);
    }
  }

  function startTick(item: RequirementProgressItem) {
    // A note typed on another requirement is not silently thrown away: ask first.
    if (openKey !== null && openKey !== item.key && note.trim() !== "") { setSwitchingTo(item); return; }
    openTick(item);
  }

  function openTick(item: RequirementProgressItem) {
    setOpenKey(item.key);
    setDate(view?.today ?? "");
    setNote("");
    setError("");
    setErrorKey(null);
  }

  async function saveTick(event: React.FormEvent<HTMLFormElement>, item: RequirementProgressItem) {
    event.preventDefault();
    const ok = await send("POST", { requirementKey: item.key, completedOn: date, note });
    if (ok) { setOpenKey(null); setNote(""); } else setErrorKey(item.key);
  }

  async function confirmUntick() {
    if (!unticking) return;
    const item = unticking;
    // A failure stays in the open dialog; success closes it.
    if (await send("DELETE", { requirementKey: item.key })) setUnticking(null);
  }

  async function confirmComplete() {
    if (await send("POST", { completionDate }, `${url}/complete`)) {
      setCompleting(false);
      onChanged();
    }
  }

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !confirming) onClose(); }} role="presentation">
      <section aria-labelledby="honor-requirements-title" aria-modal="true" className="modal-card" ref={dialogRef} role="dialog" tabIndex={-1}>
        <div className="modal-head">
          <div>
            <p className="public-registration-eyebrow">Requirements</p>
            <h2 id="honor-requirements-title" translate="no">{honorName} · {memberName}</h2>
          </div>
          <button aria-label="Close" className="icon-button modal-close-button" onClick={onClose} type="button"><X aria-hidden="true" size={18} /></button>
        </div>

        {loadError ? (
          <div className="form-stack">
            <p className="form-error" role="alert">{loadError}</p>
            <button className="secondary-button" onClick={retry} type="button">Retry</button>
          </div>
        ) : !view ? (
          <p className="public-manage-empty" role="status">Loading requirements…</p>
        ) : (
          <div className="form-stack">
            {error && errorKey === null && !confirming && <div className="inline-notice error" role="alert">{error}</div>}
            <div className={styles.summary}>
              <p className={styles.summaryLine}>{view.done} of {view.total} done · {view.percent}% complete</p>
              <progress aria-label={`${view.percent}% of the requirements are done`} className={styles.bar} max={view.total} value={view.done} />
            </div>

            {view.status === "COMPLETED" && <p className="field-help">This honor is already marked completed, so its requirements can&apos;t be changed.</p>}
            {view.canComplete && !canSignOff && <p className="field-help">A director or deputy marks the honor complete.</p>}
            {view.canComplete && canSignOff && (
              <div className={styles.complete}>
                <p className={styles.completeTitle}>Every requirement is ticked.</p>
                <label className={styles.field}>
                  Completion date
                  <input max={view.today} min={view.suggestedCompletionDate ?? undefined} onChange={(event) => setCompletionDate(event.target.value)} type="date" value={completionDate} />
                  <small>Defaults to the last tick. This records the honor as Completed in the member&apos;s honor history.</small>
                </label>
                <div className={styles.actions}>
                  <button className="primary-button" onClick={() => { setError(""); setErrorKey(null); setCompleting(true); }} type="button">Mark honor complete</button>
                </div>
              </div>
            )}

            {view.sections.map((section) => (
              <div key={section.title || "requirements"}>
                {section.title && <h3 className={styles.sectionTitle}>{section.title}</h3>}
                <ol className={styles.list} role="list">
                  {section.items.map((item) => (
                    <li className={item.tick ? `${styles.item} ${styles.done}` : styles.item} key={item.key}>
                      <p className={styles.text}><span className={styles.number}>{item.number}.</span> {item.text}</p>
                      {item.parts.length > 0 && (
                        <ul className={styles.parts}>
                          {item.parts.map((part) => (
                            <li className={part.depth === 2 ? styles.partDeep : undefined} key={part.label}>{part.label}. {part.text}</li>
                          ))}
                        </ul>
                      )}
                      {item.earlierTick && (
                        <p className={styles.status}>Ticked on {item.earlierTick.completedOn} under earlier wording of this requirement. It isn&apos;t counted; tick it again if it still applies.</p>
                      )}
                      {item.tick ? (
                        <>
                          <p className={styles.status}>Done {item.tick.completedOn} · signed off by <span translate="no">{item.tick.signedOffBy}</span></p>
                          {item.tick.note && <p className={styles.note}>{item.tick.note}</p>}
                          {view.status === "IN_PROGRESS" && (
                            <div className={styles.actions}>
                              <button aria-label={`Untick requirement ${item.number}`} className="secondary-button" onClick={() => { setError(""); setErrorKey(null); setUnticking(item); }} type="button">Untick</button>
                            </div>
                          )}
                        </>
                      ) : view.status === "IN_PROGRESS" && openKey !== item.key ? (
                        <div className={styles.actions}>
                          <button aria-label={`Tick off requirement ${item.number}`} className="secondary-button" onClick={() => startTick(item)} type="button">Tick off</button>
                        </div>
                      ) : null}
                      {openKey === item.key && (
                        <form className={styles.form} onSubmit={(event) => void saveTick(event, item)}>
                          <div className={styles.row}>
                            <label className={styles.field}>
                              Date done
                              <input max={view.today} min={view.suggestedCompletionDate ?? undefined} onChange={(event) => setDate(event.target.value)} required type="date" value={date} />
                            </label>
                            <label className={styles.field}>
                              Note (optional)
                              <input maxLength={REQUIREMENT_NOTE_MAX} onChange={(event) => setNote(event.target.value)} value={note} />
                              <small>No health details. It is signed off in your name.</small>
                            </label>
                          </div>
                          {error && errorKey === item.key && <p className={styles.fieldError} role="alert">{error}</p>}
                          <div className={styles.actions}>
                            <button className="secondary-button" onClick={() => { setOpenKey(null); setNote(""); setError(""); setErrorKey(null); }} type="button">Cancel</button>
                            <SubmitButton className="primary-button" disabled={!date} label="Tick off" submitting={saving} submittingLabel="Saving…" />
                          </div>
                        </form>
                      )}
                      {error && errorKey === item.key && openKey !== item.key && <p className={styles.fieldError} role="alert">{error}</p>}
                    </li>
                  ))}
                </ol>
              </div>
            ))}
            <div className="form-actions">
              <button className="secondary-button" onClick={onClose} type="button">Close</button>
            </div>
          </div>
        )}
      </section>

      <ConfirmDialog
        confirmLabel="Discard the note"
        destructive
        onCancel={() => setSwitchingTo(null)}
        onConfirm={() => { if (switchingTo) openTick(switchingTo); setSwitchingTo(null); }}
        open={Boolean(switchingTo)}
        title="Discard the note you typed?"
      >
        <p>You typed a note on another requirement that isn&apos;t saved yet. Opening this one discards it.</p>
      </ConfirmDialog>
      <ConfirmDialog
        busy={saving}
        busyLabel="Unticking…"
        confirmLabel="Untick"
        destructive
        error={unticking ? error : ""}
        onCancel={() => setUnticking(null)}
        onConfirm={() => void confirmUntick()}
        open={Boolean(unticking)}
        title={`Untick requirement ${unticking?.number ?? ""}?`}
      >
        <p>The tick, its date and its note are removed. The change is kept in the audit record. You can tick it again afterwards.</p>
      </ConfirmDialog>
      <ConfirmDialog
        busy={saving}
        busyLabel="Recording…"
        confirmLabel="Mark honor complete"
        error={completing ? error : ""}
        onCancel={() => setCompleting(false)}
        onConfirm={() => void confirmComplete()}
        open={completing}
        title={<>Mark <span translate="no">{honorName}</span> complete for <span translate="no">{memberName}</span>?</>}
      >
        <p>It is recorded as <strong>Completed</strong>{completionDate ? ` on ${completionDate}` : ""} in the member&apos;s honor history, and the in-progress entry is replaced (kept in the audit record). A wrong entry can be voided afterwards.</p>
      </ConfirmDialog>
    </div>
  );
}
