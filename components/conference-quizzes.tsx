"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Eye, EyeOff, PencilLine, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
import { friendlyRequestError, quizPlural, timeLimitLabel } from "@/modules/club-quizzes/domain";
import type { ConferenceQuizSummary } from "@/modules/club-quizzes/conference";
import styles from "./club-quizzes.module.css";

/** The conference's quizzes (#1702): publish or hide, edit and delete. No club's links or results are ever shown here. */
function ConferenceQuizCard({ quiz }: { quiz: ConferenceQuizSummary }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  const url = `/api/admin/club-quizzes/${encodeURIComponent(quiz.id)}`;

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
    if (method === "PATCH") returnFocus.current = `publish-${quiz.id}`;
    setMessage({ tone: "success", text: "" });
    try {
      const response = await fetch(url, { method, ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      setConfirming(false);
      if (method === "PATCH") setMessage({ tone: "success", text: savedMessage(quiz.published ? "Clubs no longer see it." : "Clubs with quizzes on can now use it.") });
      router.refresh();
      if (method === "DELETE") window.setTimeout(() => document.getElementById("conference-quizzes-heading")?.focus(), 150);
    } catch (caught) {
      setMessage({ tone: "error", text: notSavedMessage(friendlyRequestError(caught, "That could not be saved.")) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.card}>
      <h3 className={styles.cardTitle}>{quiz.title}</h3>
      <p className={styles.meta}>{`${quizPlural(quiz.questionCount, "question")}. ${timeLimitLabel(quiz.timeLimitMinutes)}.`}</p>
      <p className={styles.meta}><span className={quiz.published ? "status-chip green" : "status-chip"}>{quiz.published ? "Published" : "Draft"}</span></p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} id={`publish-${quiz.id}`} onClick={() => void send("PATCH", { published: !quiz.published })} type="button">
          {quiz.published ? <EyeOff aria-hidden="true" size={16} /> : <Eye aria-hidden="true" size={16} />} {quiz.published ? "Unpublish" : "Publish"}<span className="sr-only">{` ${quiz.title}`}</span>
        </button>
        <Link className="secondary-button" href={`/admin/club-quizzes/${encodeURIComponent(quiz.id)}`}>
          <PencilLine aria-hidden="true" size={16} /> Edit<span className="sr-only">{` ${quiz.title}`}</span>
        </Link>
        <button className="secondary-button" disabled={busy} onClick={() => { setMessage({ tone: "success", text: "" }); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${quiz.title}`}</span>
        </button>
      </div>
      <FormMessage alwaysMounted message={confirming ? "" : message.text} tone={message.tone} />
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete quiz"
        destructive
        error={message.tone === "error" ? message.text : ""}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void send("DELETE")}
        open={confirming}
        title={`Delete ${quiz.title}?`}
      >
        <p>This deletes the quiz and its questions, and every club&apos;s links and results for it. To only hide it from clubs, unpublish it instead.</p>
      </ConfirmDialog>
    </li>
  );
}

export function ConferenceQuizzes({ quizzes }: { quizzes: ConferenceQuizSummary[] }) {
  return (
    <section aria-labelledby="conference-quizzes-heading" className={styles.section}>
      <h2 className={styles.sectionTitle} id="conference-quizzes-heading" tabIndex={-1}>{`Quizzes (${quizzes.length})`}</h2>
      {quizzes.length === 0
        ? <p className="inline-notice">No conference quizzes yet. Choose New quiz to write the first one, then publish it for clubs.</p>
        : <ul className={styles.list}>{quizzes.map((quiz) => <ConferenceQuizCard key={quiz.id} quiz={quiz} />)}</ul>}
    </section>
  );
}
