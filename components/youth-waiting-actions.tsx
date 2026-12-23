"use client";

import { useState } from "react";
import { EmailInput } from "@/components/email-input";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import styles from "./youth-account.module.css";

/** Asks the parent again, at the same address or a corrected one. */
export function YouthWaitingActions({ parentEmail }: { parentEmail: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [address, setAddress] = useState(parentEmail);
  const [sentAddress, setSentAddress] = useState(parentEmail);
  useUnsavedChangesGuard(address !== sentAddress);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/attendee/youth/parent-email", { parentEmail: address.trim() });
      if (!response.ok) throw new Error((response.body as { message?: string } | null)?.message ?? "The email could not be sent.");
      setSentAddress(address);
      setNotice("Sent. Only the link in the newest email works.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The email could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={`auth-form ${styles.stack}`} onSubmit={submit}>
      <label>
        Parent or guardian email
        <EmailInput autoComplete="off" label="Parent or guardian email" maxLength={254} name="parentEmail" onValueChange={setAddress} required value={address} />
      </label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      <button className="primary-button full-button" disabled={busy} type="submit">{busy ? "Sending…" : "Send the email again"}</button>
    </form>
  );
}
