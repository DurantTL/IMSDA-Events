"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import styles from "./block-builder.module.css";

/** Starts a block email draft (#2190), for staff or for one club: a name, then the builder opens. Nothing is sent. */
export function NewBlockDraftForm({ apiBase = "/api/admin/message-drafts", openBase = "/admin/clubs/message-builder", nameHelp = "Only staff see this name. It is never put in an email." }: { apiBase?: string; openBase?: string; nameHelp?: string } = {}) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(apiBase, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      const body = (await response.json().catch(() => ({}))) as { id?: string; message?: string };
      if (!response.ok || !body.id) {
        setError(body.message ?? "The draft could not be started. Try again.");
        setBusy(false);
        return;
      }
      router.push(`${openBase}/${encodeURIComponent(body.id)}`);
    } catch {
      setError("The draft could not be started. Check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className={styles.newForm} onSubmit={submit}>
      <label className={styles.field}>
        Name for the draft
        <input maxLength={120} name="title" onChange={(event) => setTitle(event.target.value)} placeholder="Winter Camporee reminder" required value={title} />
        <span className={styles.help}>{nameHelp}</span>
      </label>
      <div>
        <button className="primary-button" disabled={busy || title.trim().length === 0} type="submit">{busy ? "Starting…" : "Start a draft"}</button>
      </div>
      {error && <p className={`${styles.status} ${styles.statusError}`} role="alert">{error}</p>}
    </form>
  );
}
