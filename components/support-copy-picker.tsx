"use client";

import { useEffect, useRef, useState } from "react";
import { EmailInput } from "@/components/email-input";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import styles from "@/components/problem-report-form.module.css";

export const AUTOMATIC_COPY: SupportCopyChoice = { choice: "", other: "", error: "" };
export const OTHER_ADULT = "other";

/** `choice` is "" (no change), "automatic", an address from the list, or `OTHER_ADULT`. */
export type SupportCopyChoice = { choice: string; other: string; error: string };

type Adult = { email: string; relation: string };
type List = { under18: boolean; adults: Adult[] };

const RELATION: Record<string, string> = { parent: "Parent", director: "Club director" };

const AUTOMATIC_TEXT = "Parent, or else club director";

/**
 * Lets the replier copy a different adult, for when the message is about a parent or director. `stored` is the adult
 * chosen on an earlier reply. The list is loaded only when opened.
 */
export function SupportCopyPicker({ id, value, onChange, stored }: { id: string; value: SupportCopyChoice; onChange: (next: SupportCopyChoice) => void; stored: string | null }) {
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const selectId = `support-copy-${id}`;
  const otherId = `support-copy-other-${id}`;
  const panel = useRef<HTMLDetailsElement>(null);

  // Every failed send opens the panel and puts focus on the field that needs fixing, even if it was closed again.
  useEffect(() => {
    if (!value.error || !panel.current) return;
    panel.current.open = true;
    document.getElementById(value.choice === OTHER_ADULT ? otherId : selectId)?.focus();
  }, [value, otherId, selectId]);

  async function load() {
    if (list) return;
    setFailed(false);
    try {
      const response = await fetch(`/api/admin/problem-reports/${encodeURIComponent(id)}/copy-adults`, { cache: "no-store" });
      if (!response.ok) throw new Error("copy adults");
      setList(await response.json() as List);
    } catch {
      setFailed(true);
    }
  }

  const current = value.choice === OTHER_ADULT ? value.other || "another adult"
    : value.choice === "automatic" ? AUTOMATIC_TEXT
      : value.choice || stored || AUTOMATIC_TEXT;

  return (
    <details
      className={styles.copyPicker}
      onToggle={(event) => { setOpen(event.currentTarget.open); if (event.currentTarget.open) void load(); }}
      open={open}
      ref={panel}
    >
      <summary>{`Copy goes to: ${current}. Change`}</summary>
      <div className={styles.label}>
        <label htmlFor={selectId}>Who gets the copy?</label>
        <select
          {...(value.error && value.choice !== OTHER_ADULT ? fieldErrorProps(`${selectId}-error`, value.error) : {})}
          id={selectId}
          onChange={(event) => onChange({ ...value, choice: event.target.value, error: "" })}
          value={value.choice}
        >
          <option value="">{stored ? `Same as before: ${stored}` : AUTOMATIC_TEXT}</option>
          {stored && <option value="automatic">{AUTOMATIC_TEXT}</option>}
          {list?.adults.filter((adult) => adult.email !== stored).map((adult) => <option key={adult.email} value={adult.email}>{`${RELATION[adult.relation] ?? "Adult"}: ${adult.email}`}</option>)}
          <option value={OTHER_ADULT}>Another adult</option>
        </select>
        {value.error && value.choice !== OTHER_ADULT && <FieldError id={`${selectId}-error`}>{value.error}</FieldError>}
        {!list && !failed && <span role="status">Loading the adults on file…</span>}
        {failed && <span role="status">The adults on file could not be loaded. You can still enter one.</span>}
        {list && !list.under18 && <span role="status">Nothing on file shows this sender is under 18, so a copy goes only if you choose an adult.</span>}
      </div>
      {value.choice === OTHER_ADULT && (
        <div className={styles.label}>
          <label htmlFor={otherId}>Adult&apos;s email</label>
          <EmailInput
            autoComplete="off"
            error={value.error}
            errorId={`${otherId}-error`}
            id={otherId}
            label="Adult's email"
            onValueChange={(other) => onChange({ ...value, other, error: "" })}
            value={value.other}
          />
        </div>
      )}
    </details>
  );
}
