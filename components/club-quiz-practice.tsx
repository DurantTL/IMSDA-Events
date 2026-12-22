"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage, restoreFocusAfterSave } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatClock, friendlyRequestError, quizPlural, secondsLeft, timeLimitLabel, type QuizAnswer, type QuizScore } from "@/modules/club-quizzes/domain";
import type { ClubQuizPractice } from "@/modules/club-quizzes/repository";
import styles from "./club-quizzes.module.css";

/**
 * A practice run (#1702): the questions on one page, an optional countdown, automatic scoring on the server and the result
 * at the end. Practice only: the score is shown and never stored, nothing is tied to a person, and nothing counts toward
 * any result. When the time runs out the answers given so far are sent once; if that fails the answers stay locked and
 * a button sends them again. The run carries the quiz's version, so a quiz changed meanwhile is refused, never mis-scored.
 */

type Phase = "ready" | "running" | "done";

export function ClubQuizPracticeRun({ organizationId, quiz }: { organizationId: string; quiz: ClubQuizPractice }) {
  const [phase, setPhase] = useState<Phase>("ready");
  const [answers, setAnswers] = useState<QuizAnswer[]>(() => quiz.questions.map(() => null));
  const [score, setScore] = useState<QuizScore | null>(null);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirmingBlank, setConfirmingBlank] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const startedAt = useRef(0);
  const timeUpSent = useRef(false);
  const sending = useRef(false);
  const returnFocus = useRef<string | null>(null);
  const focusOrigin = useRef("quiz-finish");
  const warned = useRef(false);
  const answersRef = useRef(answers);
  const resultRef = useRef<HTMLHeadingElement>(null);
  const runHeadingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { answersRef.current = answers; }, [answers]);
  useUnsavedChangesGuard(phase === "running" && answers.some((answer) => answer !== null), "You are partway through a practice run. Leave this page and lose your answers?");
  const listHref = `/account/clubs/${encodeURIComponent(organizationId)}/quizzes`;
  const endpoint = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/quizzes/${encodeURIComponent(quiz.id)}/practice`;
  const blanks = answers.filter((answer) => answer === null).length;

  const finish = useCallback(async () => {
    // One send at a time: time running out while a manual send is in flight must not send a second copy.
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    let failed = false;
    let changed = false;
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers: answersRef.current, version: quiz.version }) });
      const result = await response.json().catch(() => ({})) as { message?: string; result?: QuizScore };
      if (response.status === 409) {
        changed = true;
        setStale(true);
        throw new Error(result.message ?? "This quiz changed. Reload the page and start again.");
      }
      if (!response.ok || !result.result) throw new Error(result.message ?? "That could not be scored.");
      setScore(result.result);
      setPhase("done");
      setAnnounce("");
    } catch (caught) {
      failed = true;
      const reason = friendlyRequestError(caught, "That could not be scored.");
      setError(notSavedMessage(changed ? reason : `${reason} Your answers are still here.`));
      setAnnounce("");
    } finally {
      sending.current = false;
      setBusy(false);
      // The button or radio that was focused is disabled while sending; put focus back where the person was.
      returnFocus.current = failed ? focusOrigin.current : null;
    }
  }, [endpoint, quiz.version]);

  // After a failed send the controls are enabled again in the next render; only then can focus go back.
  useEffect(() => {
    if (busy || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    restoreFocusAfterSave(target);
  }, [busy]);

  const timeLimit = quiz.timeLimitMinutes;
  useEffect(() => {
    if (phase !== "running" || timeLimit === null || locked) return;
    const tick = () => {
      const left = secondsLeft(timeLimit, startedAt.current, Date.now());
      setRemaining(left);
      if (left <= 60 && left > 0 && !warned.current) {
        warned.current = true;
        setAnnounce("1 minute left.");
      }
      if (left === 0 && !timeUpSent.current) {
        // Once per run: the answers are locked, and a failed send is retried by hand, never by the clock.
        timeUpSent.current = true;
        setLocked(true);
        setConfirmingBlank(false);
        focusOrigin.current = "quiz-finish";
        setAnnounce("Time is up. Scoring your answers.");
        void finish();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [phase, timeLimit, locked, finish]);

  useEffect(() => {
    if (phase === "done") resultRef.current?.focus();
    if (phase === "running") runHeadingRef.current?.focus();
  }, [phase]);

  function start() {
    startedAt.current = Date.now();
    timeUpSent.current = false;
    warned.current = false;
    setAnswers(quiz.questions.map(() => null));
    setScore(null);
    setError("");
    setAnnounce("");
    setLocked(false);
    setStale(false);
    setConfirmingBlank(false);
    setRemaining(timeLimit === null ? null : timeLimit * 60);
    setPhase("running");
  }

  if (phase === "ready") {
    return (
      <div className={styles.form}>
        <p className={styles.meta}>{`${quizPlural(quiz.questions.length, "question")}. ${timeLimitLabel(quiz.timeLimitMinutes)}.`}</p>
        <p className="quiet-copy">This is practice only. Your score is shown at the end and is not saved. It does not count toward the Pathfinder Bible Experience or any result.</p>
        <div className={styles.actions}>
          <button className="primary-button" onClick={start} type="button"><Play aria-hidden="true" size={16} /> Start practice</button>
          <Link className="secondary-button" href={listHref}>Back to quizzes</Link>
        </div>
      </div>
    );
  }

  if (phase === "done" && score) {
    return (
      <div className={styles.form}>
        <h3 className={styles.score} ref={resultRef} tabIndex={-1}>{`You got ${score.correct} of ${score.total} right (${score.percent}%)`}</h3>
        <p className="quiet-copy">Practice only: this score was not saved and does not count toward any result.</p>
        <ol className={styles.review}>
          {quiz.questions.map((question, index) => {
            const result = score.results[index];
            if (!result) return null;
            return (
              <li className={styles.reviewItem} key={`${index}-${question.prompt}`}>
                <p className={styles.reviewPrompt}>{`${index + 1}. ${question.prompt}`}</p>
                <p className={styles.reviewLine}>
                  <span className={result.correct ? "status-chip green" : "status-chip coral"}>{result.correct ? "Right" : result.chosenIndex === null ? "Left blank" : "Not right"}</span>
                </p>
                <p className={styles.reviewLine}>{`Your answer: ${result.chosenIndex === null ? "none" : (question.choices[result.chosenIndex] ?? "none")}`}</p>
                {result.correct ? null : <p className={styles.reviewLine}>{`Right answer: ${question.choices[result.correctIndex] ?? ""}`}</p>}
              </li>
            );
          })}
        </ol>
        <div className={styles.actions}>
          <button className="primary-button" onClick={start} type="button"><RotateCcw aria-hidden="true" size={16} /> Practice again</button>
          <Link className="secondary-button" href={listHref}>Back to quizzes</Link>
        </div>
      </div>
    );
  }

  const frozen = busy || locked;
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const active = document.activeElement;
        focusOrigin.current = active instanceof HTMLInputElement && active.id.startsWith("answer-") && !locked ? active.id : "quiz-finish";
        // Finishing with blanks asks first; after time is up there is nothing left to decide, so it just sends again.
        if (blanks > 0 && !locked) setConfirmingBlank(true);
        else void finish();
      }}
    >
      <h3 className={styles.runHeading} ref={runHeadingRef} tabIndex={-1}>Answer each question</h3>
      {remaining !== null ? <p className={styles.timer} role="timer">{`Time left: ${formatClock(remaining)}`}</p> : null}
      <p className="sr-only" role="status">{announce}</p>
      {quiz.questions.map((question, index) => (
        <fieldset className={`${styles.question} ${styles.answerList}`} disabled={frozen} key={`${index}-${question.prompt}`}>
          <legend>{`${index + 1}. ${question.prompt}`}</legend>
          {question.choices.map((choice, choiceIndex) => (
            <label className={styles.answer} key={choiceIndex}>
              <input
                checked={answers[index] === choiceIndex}
                id={`answer-${index}-${choiceIndex}`}
                name={`answer-${index}`}
                onChange={() => setAnswers((current) => current.map((entry, entryIndex) => (entryIndex === index ? choiceIndex : entry)))}
                type="radio"
                value={choiceIndex}
              />
              <span>{choice}</span>
            </label>
          ))}
        </fieldset>
      ))}
      <p className={styles.meta}>{`${quiz.questions.length - blanks} of ${quiz.questions.length} answered. A question left blank counts as not right.`}</p>
      <div className={styles.actions}>
        {stale
          ? <button className="primary-button" id="quiz-finish" onClick={() => window.location.reload()} type="button"><RotateCcw aria-hidden="true" size={16} /> Reload the page</button>
          : <SubmitButton id="quiz-finish" label={locked ? "Try scoring again" : "Finish and score"} submitting={busy} submittingLabel="Scoring…" />}
      </div>
      <FormMessage alwaysMounted message={error} tone="error" />
      <ConfirmDialog
        confirmLabel="Finish and score"
        onCancel={() => setConfirmingBlank(false)}
        onConfirm={() => { setConfirmingBlank(false); focusOrigin.current = "quiz-finish"; void finish(); }}
        open={confirmingBlank}
        title="Finish with blank answers?"
      >
        <p>{`${quizPlural(blanks, "question")} ${blanks === 1 ? "is" : "are"} blank and will count as not right.`}</p>
      </ConfirmDialog>
    </form>
  );
}
