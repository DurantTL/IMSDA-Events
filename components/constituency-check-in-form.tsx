"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { ATTENDANCE_MODES, CLICKER_MAX, CLICKER_MIN, attendanceModeLabels, delegateTypeLabels, type AttendanceMode, type DelegateType } from "@/modules/constituency-session/shared";
import styles from "@/components/constituency-session.module.css";

export type SeatChoice = { id: string; name: string };

/**
 * Confirm one delegate's check-in (#2047, slice 2): in person or virtual (virtual only when the event allows it), an optional
 * clicker number, and, for an alternate, whose seat they take. The server checks every rule again and refuses anyone who is not a
 * system administrator, so this form only saves typing. Checking in twice changes nothing: the server answers "already".
 */
export function ConstituencyCheckInForm({ eventId, delegateId, name, church, type, virtualAllowed, seats, defaultSeatId, listHref }: {
  eventId: string;
  delegateId: string;
  name: string;
  church: string;
  type: DelegateType;
  virtualAllowed: boolean;
  seats: SeatChoice[];
  defaultSeatId: string;
  listHref: string;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<AttendanceMode>("IN_PERSON");
  const [clicker, setClicker] = useState("");
  const [seatId, setSeatId] = useState(seats.some((seat) => seat.id === defaultSeatId) ? defaultSeatId : "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [clickerError, setClickerError] = useState("");
  const [done, setDone] = useState(false);
  const startSeatId = seats.some((seat) => seat.id === defaultSeatId) ? defaultSeatId : "";
  const dirty = !done && (mode !== "IN_PERSON" || clicker.trim() !== "" || seatId !== startSeatId);
  useUnsavedChangesGuard(dirty && !busy, "This check-in has not been confirmed. Leave and discard it?");

  async function confirmCheckIn(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setClickerError("");
    const result = await submitJson(`/api/events/${encodeURIComponent(eventId)}/constituency/check-in`, {
      delegateId,
      mode,
      clickerNumber: clicker.trim() === "" ? null : clicker.trim(),
      standsInForId: type === "ALTERNATE" && seatId ? seatId : null,
    }, { method: "POST", fallbackMessage: "The check-in could not be saved." });
    setBusy(false);
    if (!result.ok) {
      const reason = String(result.body.message ?? "Try again.");
      if (result.body.error === "CLICKER_IN_USE" || result.body.error === "INVALID_CLICKER" || result.body.field === "clickerNumber") setClickerError(reason);
      else setMessage(notSavedMessage(reason));
      return;
    }
    setDone(true);
    router.push(`${listHref}${listHref.includes("?") ? "&" : "?"}saved=${result.body.alreadyCheckedIn ? (result.body.clickerIgnored ? "already-clicker" : "already") : "checked-in"}`);
    router.refresh();
  }

  const clickerHelpId = "checkin-clicker-help";
  return (
    <form className={`panel ${styles.stack}`} data-testid="constituency-check-in-form" noValidate onSubmit={confirmCheckIn}>
      <h2>Check in <span translate="no">{name}</span></h2>
      <p className={styles.note}><span translate="no">{church}</span>. {delegateTypeLabels[type]}.</p>
      <fieldset className={styles.fieldset}>
        <legend>Attendance</legend>
        {ATTENDANCE_MODES.filter((value) => value === "IN_PERSON" || virtualAllowed).map((value) => (
          <label className={styles.choice} key={value}>
            <input checked={mode === value} disabled={busy} name="attendance" onChange={() => setMode(value)} type="radio" value={value} />
            {attendanceModeLabels[value]}
          </label>
        ))}
        {!virtualAllowed && <p className={styles.help}>Virtual attendance is off for this meeting. Turn it on in the session settings on the quorum page.</p>}
      </fieldset>
      <label className={styles.field} htmlFor="checkin-clicker">Clicker number (optional)
        <input
          aria-describedby={clickerError ? `${clickerHelpId} checkin-clicker-error` : clickerHelpId}
          aria-invalid={clickerError ? true : undefined}
          autoComplete="off"
          disabled={busy}
          id="checkin-clicker"
          inputMode="numeric"
          maxLength={4}
          onChange={(event) => { setClicker(event.target.value); setClickerError(""); }}
          value={clicker}
        />
        <span className={styles.help} id={clickerHelpId}>The number on the voting keypad handed out, from {CLICKER_MIN} to {CLICKER_MAX}. Each number goes to one delegate. A clicker number can only be changed by undoing the check-in and checking in again.</span>
        {clickerError && <small className="field-error-message" id="checkin-clicker-error">{clickerError}</small>}
      </label>
      {type === "ALTERNATE" && (
        <label className={styles.field} htmlFor="checkin-seat">In place of
          <select disabled={busy} id="checkin-seat" onChange={(event) => setSeatId(event.target.value)} value={seatId}>
            <option value="">No one: not counted toward the quorum</option>
            {seats.map((seat) => <option key={seat.id} value={seat.id}>{seat.name}</option>)}
          </select>
          <span className={styles.help}>An alternate takes the seat of an absent regular delegate from the same church. The seat counts once.</span>
        </label>
      )}
      <div className={styles.row}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Checking in…" : "Confirm check-in"}</button>
        <a className="secondary-button" href={listHref}>Cancel</a>
      </div>
      {message && <FormMessage message={message} tone="error" />}
    </form>
  );
}
