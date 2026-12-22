"use client";

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatMasterGuideDate } from "@/modules/master-guide/domain";
import type { CandidateChecklist } from "@/modules/master-guide/repository";
import {
  checklistProgress,
  choiceDone,
  groupCount,
  isRequirementGroup,
  MASTER_GUIDE_INITIALS_MAX_LENGTH,
  masterGuideEdition,
  type ChecklistProgress,
  type ChecklistRecord,
  type MasterGuideEdition,
  type RequirementChoice,
  type RequirementLine,
} from "@/modules/master-guide/requirements";
import styles from "./master-guide-checklist.module.css";

/**
 * The requirement checklist of one Master Guide candidate (#1698): editable for the club's director and deputy, read-only
 * for approvers. Progress is information only and never blocks an approval. The routes check who may write.
 */

type Editing = {
  url: string;
  today: string;
  /** The initials typed last, to save retyping them down the list. */
  initials: string;
  setInitials: (value: string) => void;
};

type State = { recorded: Set<string>; records: Map<string, ChecklistRecord>; editing: Editing | null };

function stateOf(checklist: CandidateChecklist, editing: Editing | null): State {
  return {
    recorded: new Set(checklist.records.map((record) => record.itemKey)),
    records: new Map(checklist.records.map((record) => [record.itemKey, record])),
    editing,
  };
}

async function send(url: string, method: "PUT" | "DELETE", body: unknown) {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .catch(() => { throw new Error("Check your connection and try again."); });
  if (!response.ok) {
    const result = await response.json().catch(() => ({})) as { message?: string };
    throw new Error(result.message ?? "That could not be saved.");
  }
}

function Source({ edition }: { edition: MasterGuideEdition }) {
  return (
    <div>
      <p className={styles.source}>Source: {edition.cardName}, {edition.year} edition.</p>
      <a className={styles.sourceLink} href={edition.sourceUrl} rel="noreferrer" target="_blank">Open the official card (PDF)</a>
    </div>
  );
}

function ProgressBlock({ progress }: { progress: ChecklistProgress }) {
  return (
    <div className={styles.progress}>
      <label className={styles.progressLabel}>
        {progress.done} of {progress.total} requirements done
        <progress max={progress.total} value={progress.done} />
      </label>
      <ul className={styles.sectionCounts}>
        {progress.sections.map((section) => <li key={section.key}>{section.title}: {section.done} of {section.total}</li>)}
      </ul>
    </div>
  );
}

function Missing({ progress }: { progress: ChecklistProgress }) {
  if (progress.missing.length === 0) return <p className={styles.done}>Every requirement is recorded.</p>;
  return (
    <div>
      <p className={styles.missingTitle}>Not recorded yet (requirement numbers):</p>
      <ul className={styles.sectionCounts}>
        {progress.missing.map((entry) => <li key={entry.section}>{entry.section}: {entry.labels.join(", ")}</li>)}
      </ul>
    </div>
  );
}

/** A card label as printed: "1)" keeps its bracket, the rest get a full stop. */
function printedLabel(label: string) {
  return label.endsWith(")") ? label : `${label}.`;
}

function Line({ line, label, state }: { line: RequirementLine; label: string; state: State }) {
  const router = useRouter();
  const record = state.records.get(line.key);
  const { editing } = state;
  const buttonId = useId();
  const [open, setOpen] = useState(false);
  const [completedOn, setCompletedOn] = useState("");
  const [initials, setInitials] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "clear">("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState("");
  const [initialsError, setInitialsError] = useState("");
  const initialsId = useId();
  const initialsErrorId = useId();
  const [clearError, setClearError] = useState("");
  const [notice, setNotice] = useState("");
  const startDate = record?.completedOn ?? editing?.today ?? "";
  const startInitials = record?.initials ?? editing?.initials ?? "";
  useUnsavedChangesGuard(open && (completedOn !== startDate || initials !== startInitials), "You have an unsaved checklist item. Leave this page and discard it?");

  function begin() {
    setCompletedOn(startDate);
    setInitials(startInitials);
    setError("");
    setInitialsError("");
    setNotice("");
    setOpen(true);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!editing) return;
    setError("");
    // `required` lets spaces through, so say it here, on the field.
    if (!initials.trim()) {
      setInitialsError("Enter initials.");
      document.getElementById(initialsId)?.focus();
      return;
    }
    setInitialsError("");
    setBusy("save");
    try {
      await send(editing.url, "PUT", { itemKey: line.key, completedOn, initials });
      editing.setInitials(initials);
      setOpen(false);
      setNotice(savedMessage());
      restoreFocusAfterSave(buttonId);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy("");
    }
  }

  async function clear() {
    if (!editing) return;
    setBusy("clear");
    setClearError("");
    try {
      await send(editing.url, "DELETE", { itemKey: line.key });
      setConfirmClear(false);
      setOpen(false);
      setNotice(savedMessage("The item was cleared."));
      restoreFocusAfterSave(buttonId);
      router.refresh();
    } catch (caught) {
      setClearError(caught instanceof Error ? caught.message : "That could not be saved.");
    } finally {
      setBusy("");
    }
  }

  const name = `${label} ${line.text}`;
  return (
    <div className={styles.line}>
      <p className={styles.text}><span className={styles.number}>{printedLabel(line.label)}</span> {line.text}</p>
      <div className={styles.lineStatus}>
        {record
          ? <p className={styles.done}>Done {formatMasterGuideDate(record.completedOn)}, initials <span translate="no">{record.initials}</span></p>
          : <p className={styles.open}>Not recorded</p>}
        {editing && !open && (
          <button aria-label={`${record ? "Change" : "Record"}: ${name}`} className="secondary-button" id={buttonId} onClick={begin} type="button">
            {record ? "Change" : "Record"}
          </button>
        )}
      </div>
      {editing && open && (
        <form className={styles.form} onSubmit={save}>
          <label className={styles.field}>Date
            <input autoFocus max={editing.today} onChange={(event) => setCompletedOn(event.target.value)} required type="date" value={completedOn} />
          </label>
          <label className={styles.field}>Initials
            <input aria-describedby={initialsError ? initialsErrorId : undefined} aria-invalid={initialsError ? true : undefined} autoCapitalize="characters" autoComplete="off" id={initialsId} maxLength={MASTER_GUIDE_INITIALS_MAX_LENGTH} onChange={(event) => { setInitials(event.target.value); setInitialsError(""); }} required type="text" value={initials} />
          </label>
          {initialsError && <p className={styles.fieldError} id={initialsErrorId} role="alert">{initialsError}</p>}
          <div className={styles.actions}>
            <SubmitButton label="Save" submitting={busy === "save"} submittingLabel="Saving…" />
            <button className="secondary-button" disabled={busy !== ""} onClick={() => { setOpen(false); restoreFocusAfterSave(buttonId); }} type="button">Cancel</button>
            {record && <button className="secondary-button" disabled={busy !== ""} onClick={() => { setClearError(""); setConfirmClear(true); }} type="button">Clear item</button>}
          </div>
        </form>
      )}
      {(error || notice) && <FormMessage message={error || notice} tone={error ? "error" : "success"} />}
      {editing && (
        <ConfirmDialog
          busy={busy === "clear"}
          busyLabel="Clearing…"
          confirmLabel="Clear item"
          destructive
          error={clearError}
          onCancel={() => setConfirmClear(false)}
          onConfirm={() => void clear()}
          open={confirmClear}
          title="Clear this checklist item?"
        >
          <p>{line.text}</p>
          <p>Its date and initials are removed. You can record it again.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function Choice({ choice, label, state }: { choice: RequirementChoice; label: string; state: State }) {
  if (!isRequirementGroup(choice)) return <Line label={label} line={choice} state={state} />;
  const count = groupCount(choice, state.recorded);
  return (
    <div className={styles.group}>
      <p className={styles.text}><span className={styles.number}>{printedLabel(choice.label)}</span> {choice.text}</p>
      <p className={choiceDone(choice, state.recorded) ? styles.done : styles.open}>
        {choiceDone(choice, state.recorded) ? "Done: " : ""}{Math.min(count, choice.need)} of {choice.need} needed
      </p>
      <ul className={styles.options}>
        {choice.options.map((option) => <li key={option.key}><Choice choice={option} label={option.label.endsWith(")") ? `${label} ${option.label}` : `${label}${option.label}`} state={state} /></li>)}
      </ul>
    </div>
  );
}

function Sections({ edition, state }: { edition: MasterGuideEdition; state: State }) {
  return edition.sections.map((section) => (
    <section className={styles.section} key={section.key}>
      <h3 className={styles.heading}>{section.title}</h3>
      <ul className={styles.requirements}>
        {section.requirements.map((requirement) => (
          <li className={styles.requirement} key={requirement.key}>
            <Choice choice={requirement} label={`${section.short} ${requirement.label}`} state={state} />
          </li>
        ))}
      </ul>
    </section>
  ));
}

/** The club's own checklist page. */
export function MasterGuideChecklist({ organizationId, candidateId, checklist, editable, today }: {
  organizationId: string;
  candidateId: string;
  checklist: CandidateChecklist;
  editable: boolean;
  today: string;
}) {
  const [initials, setInitials] = useState("");
  const edition = masterGuideEdition(checklist.edition);
  if (!edition) return <p className={styles.open}>This checklist&apos;s requirement card could not be shown. Ask the conference office.</p>;
  const url = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/master-guide/${encodeURIComponent(candidateId)}/checklist`;
  const state = stateOf(checklist, editable ? { url, today, initials, setInitials } : null);
  return (
    <div className={styles.checklist}>
      <Source edition={edition} />
      <ProgressBlock progress={checklistProgress(edition.id, state.recorded)} />
      {!editable && <p className={styles.open}>The conference has approved this candidate, so the checklist can no longer change.</p>}
      <Sections edition={edition} state={state} />
      {edition.information.map((block) => (
        <section className={styles.section} key={block.title}>
          <h3 className={styles.heading}>{block.title}</h3>
          <p className={styles.open}>{block.intro ?? "For information. Nothing is recorded here."}</p>
          <ol className={styles.information}>{block.items.map((item) => <li key={item}>{item}</li>)}</ol>
        </section>
      ))}
    </div>
  );
}

/** What an approver sees on a candidate's card: the count, and on opening it what is missing and every line. Read-only. */
export function MasterGuideChecklistSummary({ checklist, name }: { checklist: CandidateChecklist; name: string }) {
  const edition = masterGuideEdition(checklist.edition);
  if (!edition) return null;
  const state = stateOf(checklist, null);
  const progress = checklistProgress(edition.id, state.recorded);
  return (
    <details className={styles.summary}>
      <summary>Requirement checklist: {progress.done} of {progress.total} done<span className="sr-only"> for {name}</span></summary>
      <div className={styles.checklist}>
        <Source edition={edition} />
        <Missing progress={progress} />
        <Sections edition={edition} state={state} />
      </div>
    </details>
  );
}
