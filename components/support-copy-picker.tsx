"use client";

import { useState } from "react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import styles from "@/components/problem-report-form.module.css";

export const AUTOMATIC_COPY: SupportCopyChoice = { choice: "", other: "", error: "" };
export const OTHER_ADULT = "other";

/** `choice` is "" (parent, else club director), an address from the list, or `OTHER_ADULT`. */
export type SupportCopyChoice = { choice: string; other: string; error: string };

type Adult = { email: string; relation: string };
type List = { under18: boolean; adults: Adult[] };

const RELATION: Record<string, string> = { parent: "Parent", director: "Club director" };

/** Lets the replier copy a different adult, for when the message is about a parent or director. Loaded only when opened. */
export function SupportCopyPicker({ id, value, onChange }: { id: string; value: SupportCopyChoice; onChange: (next: SupportCopyChoice) => void }) {
  const [list, setList] = useState<List | null>(null);
  const [failed, setFailed] = useState(false);
  const selectId = `support-copy-${id}`;
  const otherId = `support-copy-other-${id}`;

  async function load() {
    if (list) return;
    setFailed(false);
    try {
      const response = await fetch(`/api/admin/problem-reports/${encodeURIComponent(id)}/copy-adults`);
      if (!response.ok) throw new Error("copy adults");
      setList(await response.json() as List);
    } catch {
      setFailed(true);
    }
  }

  return (
    <details className={styles.copyPicker} onToggle={(event) => { if (event.currentTarget.open) void load(); }}>
      <summary>Copy a different adult</summary>
      <div className={styles.label}>
        <label htmlFor={selectId}>Who gets the copy?</label>
        <select id={selectId} onChange={(event) => onChange({ ...value, choice: event.target.value, error: "" })} value={value.choice}>
          <option value="">Parent, or else club director</option>
          {list?.adults.map((adult) => <option key={adult.email} value={adult.email}>{`${RELATION[adult.relation] ?? "Adult"}: ${adult.email}`}</option>)}
          <option value={OTHER_ADULT}>Another adult</option>
        </select>
        {failed && <span role="status">The adults on file could not be loaded. You can still enter one.</span>}
        {list && !list.under18 && <span role="status">Nothing on file shows this sender is under 18, so a copy goes only if you choose an adult.</span>}
      </div>
      {value.choice === OTHER_ADULT && (
        <div className={styles.label}>
          <label htmlFor={otherId}>Adult&apos;s email</label>
          <input
            {...fieldErrorProps(`${otherId}-error`, value.error)}
            autoComplete="off"
            id={otherId}
            maxLength={254}
            onChange={(event) => onChange({ ...value, other: event.target.value, error: "" })}
            type="email"
            value={value.other}
          />
          <FieldError id={`${otherId}-error`}>{value.error}</FieldError>
        </div>
      )}
    </details>
  );
}
