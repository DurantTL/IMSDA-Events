"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Eye, EyeOff, PencilLine, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
import { friendlyRequestError } from "@/modules/club-quizzes/domain";
import styles from "./club-quizzes.module.css";

/**
 * One thing the conference writes for clubs, a quiz (#1702) or a training course (#493): publish or hide, edit and
 * delete. No club's links, progress or results are ever shown here.
 */
export function ConferencePublishCard({ id, title, meta, published, url, editHref, deleteLabel, deleteWarning, headingId }: {
  id: string;
  title: string;
  meta: ReactNode;
  published: boolean;
  url: string;
  editHref: string;
  deleteLabel: string;
  deleteWarning: string;
  /** Where focus goes once the card is gone. */
  headingId: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });

  // The buttons lock while saving, which drops focus; put it back on Publish/Unpublish once they are enabled again.
  const returnFocus = useRef<string | null>(null);
  useEffect(() => {
    if (busy || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    restoreFocusAfterSave(target);
  }, [busy]);

  async function send(method: "PATCH" | "DELETE", body?: object) {
    setBusy(true);
    if (method === "PATCH") returnFocus.current = `publish-${id}`;
    setMessage({ tone: "success", text: "" });
    try {
      const response = await fetch(url, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      setConfirming(false);
      if (method === "PATCH") setMessage({ tone: "success", text: savedMessage(published ? "Clubs no longer see it." : "Clubs that have turned it on can now use it.") });
      router.refresh();
      if (method === "DELETE") window.setTimeout(() => document.getElementById(headingId)?.focus(), 150);
    } catch (caught) {
      setMessage({ tone: "error", text: notSavedMessage(friendlyRequestError(caught, "That could not be saved.")) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.card}>
      <h3 className={styles.cardTitle}>{title}</h3>
      <p className={styles.meta}>{meta}</p>
      <p className={styles.meta}><span className={published ? "status-chip green" : "status-chip"}>{published ? "Published" : "Draft"}</span></p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} id={`publish-${id}`} onClick={() => void send("PATCH", { published: !published })} type="button">
          {published ? <EyeOff aria-hidden="true" size={16} /> : <Eye aria-hidden="true" size={16} />} <span>{published ? "Unpublish" : "Publish"}</span><span className="sr-only">{` ${title}`}</span>
        </button>
        <Link className="secondary-button" href={editHref}>
          <PencilLine aria-hidden="true" size={16} /> Edit<span className="sr-only">{` ${title}`}</span>
        </Link>
        <button className="secondary-button" disabled={busy} onClick={() => { setMessage({ tone: "success", text: "" }); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${title}`}</span>
        </button>
      </div>
      <FormMessage alwaysMounted message={confirming ? "" : message.text} tone={message.tone} />
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel={deleteLabel}
        destructive
        error={message.tone === "error" ? message.text : ""}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void send("DELETE")}
        open={confirming}
        title={`Delete ${title}?`}
      >
        <p>{deleteWarning}</p>
      </ConfirmDialog>
    </li>
  );
}
