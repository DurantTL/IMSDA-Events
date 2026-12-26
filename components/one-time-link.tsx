"use client";

import { useState } from "react";
import { Copy } from "lucide-react";
import styles from "./club-quizzes.module.css";

/** A new private link's address, shown once (only its hash is stored), with a copy button. Quiz and course links use it. */
export function OneTimeLink({ id, label, note, url }: { id: string; label: string; note: string; url: string }) {
  const [copied, setCopied] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("Link copied.");
    } catch {
      setCopied("Select the link and copy it yourself.");
    }
  }
  return (
    <div className={styles.question}>
      <div className={styles.field}>
        <label htmlFor={id}>{label}</label>
        <input id={id} onFocus={(event) => event.currentTarget.select()} readOnly translate="no" value={url} />
      </div>
      <p className={styles.meta}>{note}</p>
      <div className={styles.actions}>
        <button className="secondary-button" onClick={() => void copy()} type="button"><Copy aria-hidden="true" size={16} /> Copy link</button>
        <span className={styles.meta} role="status">{copied}</span>
      </div>
    </div>
  );
}
