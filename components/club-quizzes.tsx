"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ListChecks, PencilLine, Share2, Play, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { QUIZZES_PER_CLUB_MAX, friendlyRequestError, quizPlural, timeLimitLabel } from "@/modules/club-quizzes/domain";
import type { ClubQuizList, ClubQuizSummary } from "@/modules/club-quizzes/repository";
import styles from "./club-quizzes.module.css";

/**
 * The quizzes page (#1702): the club's quizzes, each with Practice, Edit and Delete, and the conference's published ones
 * with Practice. A director or deputy also gets "Links and results". A practice run saves nothing. The routes check the role and the feature again and record every change.
 */

function QuizCard({ base, page, quiz, own, share }: { base: string; page: string; quiz: ClubQuizSummary; own: boolean; share: boolean }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${base}/${encodeURIComponent(quiz.id)}`, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be deleted.");
      setConfirming(false);
      router.refresh();
      // The card is going away, so focus moves to the list's heading, which stays.
      window.setTimeout(() => document.getElementById("quizzes-list-heading")?.focus(), 150);
    } catch (caught) {
      setError(notSavedMessage(friendlyRequestError(caught, "That could not be deleted.")));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={styles.card}>
      <h4 className={styles.cardTitle}>{quiz.title}</h4>
      <p className={styles.meta}>{`${quizPlural(quiz.questionCount, "question")}. ${timeLimitLabel(quiz.timeLimitMinutes)}.`}</p>
      {quiz.withdrawn ? <p className={styles.meta}>The conference has withdrawn this quiz. Its links no longer open; its results are still here.</p> : null}
      <div className={`${styles.actions} ${styles.noPrint}`}>
        {quiz.withdrawn ? null : (
          <Link className="primary-button" href={`${page}/${encodeURIComponent(quiz.id)}/practice`}>
            <Play aria-hidden="true" size={16} /> Practice<span className="sr-only">{` ${quiz.title}`}</span>
          </Link>
        )}
        {share ? (
          <Link className="secondary-button" href={`${page}/${encodeURIComponent(quiz.id)}/results`}>
            <Share2 aria-hidden="true" size={16} /> Links and results<span className="sr-only">{` for ${quiz.title}`}</span>
          </Link>
        ) : null}
        {own ? (
          <>
            <Link className="secondary-button" href={`${page}/${encodeURIComponent(quiz.id)}`}>
              <PencilLine aria-hidden="true" size={16} /> Edit<span className="sr-only">{` ${quiz.title}`}</span>
            </Link>
            <button className="secondary-button" disabled={busy} onClick={() => { setError(""); setConfirming(true); }} type="button">
              <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${quiz.title}`}</span>
            </button>
          </>
        ) : null}
      </div>
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete quiz"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void remove()}
        open={confirming}
        title={`Delete ${quiz.title}?`}
      >
        <p>This deletes the quiz, all of its questions, and its links and results. The change is recorded.</p>
      </ConfirmDialog>
    </li>
  );
}

export function ClubQuizzes({ organizationId, list, canShare }: { organizationId: string; list: ClubQuizList; canShare: boolean }) {
  const page = `/account/clubs/${encodeURIComponent(organizationId)}/quizzes`;
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/quizzes`;
  const full = list.quizzes.length >= QUIZZES_PER_CLUB_MAX;
  // A withdrawn quiz has only its links and results left, so it is listed only for someone who may open those.
  const conference = list.conference.filter((quiz) => canShare || !quiz.withdrawn);
  return (
    <>
      <section aria-labelledby="quizzes-new-heading" className={`${styles.section} ${styles.noPrint}`}>
        <h3 className={styles.sectionTitle} id="quizzes-new-heading">Write a quiz</h3>
        {full ? (
          <FormMessage alwaysMounted message={`A club can keep at most ${QUIZZES_PER_CLUB_MAX} quizzes. Delete one to write another.`} tone="error" />
        ) : (
          <div className={styles.actions}>
            <Link className="primary-button" href={`${page}/new`}><Plus aria-hidden="true" size={16} /> New quiz</Link>
          </div>
        )}
      </section>
      <section aria-labelledby="quizzes-list-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="quizzes-list-heading" tabIndex={-1}>{`Quizzes (${list.quizzes.length})`}</h3>
        {list.quizzes.length === 0
          ? <p className="inline-notice"><ListChecks aria-hidden="true" size={16} /> No quizzes yet. Choose New quiz above to write your first one.</p>
          : <ul className={styles.list}>{list.quizzes.map((quiz) => <QuizCard base={base} key={quiz.id} own page={page} quiz={quiz} share={canShare} />)}</ul>}
      </section>
      {conference.length > 0 ? (
        <section aria-labelledby="quizzes-conference-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="quizzes-conference-heading">{`From the conference (${conference.length})`}</h3>
          <ul className={styles.list}>{conference.map((quiz) => <QuizCard base={base} key={quiz.id} own={false} page={page} quiz={quiz} share={canShare} />)}</ul>
        </section>
      ) : null}
    </>
  );
}
