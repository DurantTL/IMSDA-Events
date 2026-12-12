"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { ExportLink } from "@/components/export-link";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { MAJOR_FRACTION_MAX, MAJOR_FRACTION_MIN, QUORUM_PERCENT_MAX, QUORUM_PERCENT_MIN, RESET_CONFIRMATION } from "@/modules/constituency-session/shared";
import styles from "@/components/constituency-session.module.css";

function useAfterSave(listHref: string) {
  const router = useRouter();
  return (kind: string) => {
    router.push(`${listHref}${listHref.includes("?") ? "&" : "?"}saved=${kind}`);
    router.refresh();
  };
}

/** The quorum percent and whether virtual attendance counts (#2047, slice 2). The server checks both again and refuses anyone who is not a system administrator. */
export function ConstituencySettingsForm({ eventId, quorumPercent, virtualAllowed, majorFractionFrom, listHref }: { eventId: string; quorumPercent: number; virtualAllowed: boolean; majorFractionFrom: number | null; listHref: string }) {
  const done = useAfterSave(listHref);
  const [percent, setPercent] = useState(String(quorumPercent));
  const [virtual, setVirtual] = useState(virtualAllowed);
  const savedFraction = majorFractionFrom === null ? "" : String(majorFractionFrom);
  const [fraction, setFraction] = useState(savedFraction);
  const [fractionError, setFractionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [percentError, setPercentError] = useState("");
  const [saved, setSaved] = useState(false);
  useUnsavedChangesGuard(!saved && !busy && (percent !== String(quorumPercent) || virtual !== virtualAllowed || fraction.trim() !== savedFraction), "The session settings have not been saved. Leave and discard the changes?");

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    setPercentError("");
    setFractionError("");
    if (!/^\d{1,3}$/.test(percent.trim()) || Number(percent) < QUORUM_PERCENT_MIN || Number(percent) > QUORUM_PERCENT_MAX) {
      setPercentError(`Enter a whole percent from ${QUORUM_PERCENT_MIN} to ${QUORUM_PERCENT_MAX}.`);
      return;
    }
    const fractionText = fraction.trim();
    if (fractionText !== "" && (!/^\d{1,2}$/.test(fractionText) || Number(fractionText) < MAJOR_FRACTION_MIN || Number(fractionText) > MAJOR_FRACTION_MAX)) {
      setFractionError(`Enter a whole number from ${MAJOR_FRACTION_MIN} to ${MAJOR_FRACTION_MAX}, or leave it blank.`);
      return;
    }
    setBusy(true);
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/settings`, { quorumPercent: Number(percent), virtualAllowed: virtual, majorFractionFrom: fractionText === "" ? null : Number(fractionText) }, { method: "PATCH", fallbackMessage: "The settings could not be saved." });
    setBusy(false);
    if (!result.ok) {
      const reason = String(result.body.message ?? "Try Save again.");
      if (result.body.field === "quorumPercent") setPercentError(reason);
      else if (result.body.field === "majorFractionFrom") setFractionError(reason);
      else setMessage(notSavedMessage(reason));
      return;
    }
    setSaved(true);
    done("settings");
  }

  return (
    <form className={`panel ${styles.stack}`} noValidate onSubmit={save}>
      <h2>Session settings</h2>
      <div className={styles.formGrid}>
        <label className={styles.field} htmlFor="session-quorum-percent">Quorum (percent of regular delegates)
          <input aria-describedby={percentError ? "session-quorum-percent-help session-quorum-percent-error" : "session-quorum-percent-help"} aria-invalid={percentError ? true : undefined} autoComplete="off" disabled={busy} id="session-quorum-percent" inputMode="numeric" maxLength={3} onChange={(event) => { setPercent(event.target.value); setPercentError(""); }} value={percent} />
          <span className={styles.help} id="session-quorum-percent-help">The Bylaws set 51. Delegates at large never count toward it.</span>
          {percentError && <small className="field-error-message" id="session-quorum-percent-error">{percentError}</small>}
        </label>
        <label className={styles.field} htmlFor="session-major-fraction">Members left over that add a delegate (optional)
          <input aria-describedby={fractionError ? "session-major-fraction-help session-major-fraction-error" : "session-major-fraction-help"} aria-invalid={fractionError ? true : undefined} autoComplete="off" disabled={busy} id="session-major-fraction" inputMode="numeric" maxLength={2} onChange={(event) => { setFraction(event.target.value); setFractionError(""); }} value={fraction} />
          <span className={styles.help} id="session-major-fraction-help">Each church gets 1 delegate plus 1 for every 25 members. Enter how many of the last 25 count as a major fraction ({MAJOR_FRACTION_MIN} to {MAJOR_FRACTION_MAX}). Leave it blank until the conference decides: a leftover then adds no delegate.</span>
          {fractionError && <small className="field-error-message" id="session-major-fraction-error">{fractionError}</small>}
        </label>
        <label className={styles.choice} htmlFor="session-virtual">
          <input checked={virtual} disabled={busy} id="session-virtual" onChange={(event) => setVirtual(event.target.checked)} type="checkbox" />
          Virtual attendance counts as present (only when the Executive Committee has authorized it)
        </label>
      </div>
      <div className={styles.row}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save settings"}</button>
      </div>
      {message && <FormMessage message={message} tone="error" />}
    </form>
  );
}

/** Declares the meeting open, once. It asks first, because only the dry-run reset takes it back. */
export function ConstituencyDeclareOpen({ eventId, listHref, present, seatsNeeded, quorumMet }: { eventId: string; listHref: string; present: number; seatsNeeded: number; quorumMet: boolean }) {
  const done = useAfterSave(listHref);
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function declare() {
    if (!(await confirm({ title: "Declare the meeting open", body: `${quorumMet ? `The quorum is met: ${present} regular delegates are present and ${seatsNeeded} are needed.` : `The quorum is NOT met: ${present} regular delegates are present and ${seatsNeeded} are needed.`} The time and who declared it are recorded, and the quorum line then reads "declared by the meeting". Only the dry-run reset takes this back.`, confirmLabel: "Declare the meeting open" }))) return;
    setBusy(true);
    setMessage("");
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/open`, {}, { method: "POST", fallbackMessage: "The meeting could not be declared open." });
    setBusy(false);
    if (!result.ok) {
      setMessage(notSavedMessage(String(result.body.message ?? "Try again.")));
      return;
    }
    done("opened");
  }

  return (
    <div className={styles.stack}>
      <button className="primary-button" disabled={busy} onClick={() => void declare()} type="button">{busy ? "Recording…" : "Meeting declared open"}</button>
      {message && <FormMessage message={message} tone="error" />}
      {confirmDialog}
    </div>
  );
}

/** The dry-run reset: clears every check-in and the declared-open moment after the word is typed. */
export function ConstituencyResetForm({ eventId, listHref, meetingOpen, exportHref }: { eventId: string; listHref: string; meetingOpen: boolean; exportHref: string }) {
  const done = useAfterSave(listHref);
  const [word, setWord] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [finished, setFinished] = useState(false);
  useUnsavedChangesGuard(!finished && !busy && word.trim() !== "", "The reset word has been typed but nothing has been reset. Leave and discard it?");

  async function reset(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/reset`, { confirmation: word }, { method: "POST", fallbackMessage: "The check-ins could not be reset." });
    setBusy(false);
    if (!result.ok) {
      setMessage(notSavedMessage(String(result.body.message ?? "Try again.")));
      return;
    }
    setFinished(true);
    done("reset");
  }

  return (
    <form className={`panel ${styles.stack}`} noValidate onSubmit={reset}>
      <h2>Reset for a dry run</h2>
      {meetingOpen && (
        <p className="inline-notice error" role="alert">
          The meeting has already been declared open. Download the checked-in list first: <ExportLink href={exportHref}>Download checked-in CSV</ExportLink>. A reset cannot be undone.
        </p>
      )}
      <p className={styles.note}>Clears every check-in, clicker number, seat swap and the declared-open moment, so the list is ready to practise on again. The delegate list is not changed. The reset is recorded, with counts only.</p>
      <label className={styles.field} htmlFor="session-reset-word">Type {RESET_CONFIRMATION} to confirm
        <input autoComplete="off" disabled={busy} id="session-reset-word" maxLength={20} onChange={(event) => setWord(event.target.value)} value={word} />
      </label>
      <div className={styles.row}>
        <button className="secondary-button" disabled={busy || word.trim().toUpperCase() !== RESET_CONFIRMATION} type="submit">{busy ? "Resetting…" : "Reset all check-ins"}</button>
      </div>
      {message && <FormMessage message={message} tone="error" />}
    </form>
  );
}
