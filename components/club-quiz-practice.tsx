"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Play, RotateCcw } from "lucide-react";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatClock, quizPlural, secondsLeft, timeLimitLabel, type QuizAnswer, type QuizScore } from "@/modules/club-quizzes/domain";
import type { ClubQuizPractice } from "@/modules/club-quizzes/repository";
import styles from "./club-quizzes.module.css";

/**
 * A practice run (#1702): the questions on one page, an optional countdown, automatic scoring on the server and the result
 * at the end. Practice only: the score is shown and never stored, nothing is tied to a person, and nothing counts toward
 * any result. When the time runs out the answers given so far are scored.
 */

type Phase = "ready" | "running" | "done";

export function ClubQuizPracticeRun({ organizationId, quiz }: { organizationId: string; quiz: ClubQuizPractice }) {
  const [phase, setPhase] = useState<Phase>("ready");
  const [answers, setAnswers] = useState<QuizAnswer[]>(() => quiz.questions.map(() => null));
  const [score, setScore] = useState<QuizScore | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const startedAt = useRef(0);
  const sentRef = useRef(false);
  const answersRef = useRef(answers);
  const resultRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { answersRef.current = answers; }, [answers]);
  useUnsavedChangesGuard(phase === "running" && answers.some((answer) => answer !== null), "You are partway through a practice run. Leave this page and lose your answers?");
  const listHref = `/account/clubs/${encodeURIComponent(organizationId)}/quizzes`;
  const endpoint = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/quizzes/${encodeURIComponent(quiz.id)}/practice`;

  const finish = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ answers: answersRef.current }) });
      const result = await response.json().catch(() => ({})) as { message?: string; result?: QuizScore };
      if (!response.ok || !result.result) throw new Error(result.message ?? "That could not be scored.");
      setScore(result.result);
      setPhase("done");
      setAnnounce("");
    } catch (caught) {
      sentRef.current = false;
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be scored. Your answers are still here, so try again."));
    } finally {
      setBusy(false);
    }
  }, [endpoint]);

  useEffect(() => {
    if (phase !== "running" || quiz.timeLimitMinutes === null) return;
    const limit = quiz.timeLimitMinutes;
    const tick = () => {
      const left = secondsLeft(limit, startedAt.current, Date.now());
      setRemaining(left);
      if (left === 60) setAnnounce("1 minute left.");
      if (left === 0 && !sentRef.current) {
        sentRef.current = true;
        setAnnounce("Time is up. Scoring your answers.");
        void finish();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [phase, quiz.timeLimitMinutes, finish]);

  useEffect(() => {
    if (phase === "done") resultRef.current?.focus();
  }, [phase]);

  function start() {
    startedAt.current = Date.now();
    sentRef.current = false;
    setAnswers(quiz.questions.map(() => null));
    setScore(null);
    setError("");
    setAnnounce("");
    setRemaining(quiz.timeLimitMinutes === null ? null : quiz.timeLimitMinutes * 60);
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

  return (
    <form className={styles.form} noValidate onSubmit={(event) => { event.preventDefault(); sentRef.current = true; void finish(); }}>
      {remaining !== null ? <p className={styles.timer} role="timer">{`Time left: ${formatClock(remaining)}`}</p> : null}
      <p className="sr-only" role="status">{announce}</p>
      {quiz.questions.map((question, index) => (
        <fieldset className={`${styles.question} ${styles.answerList}`} key={`${index}-${question.prompt}`}>
          <legend>{`${index + 1}. ${question.prompt}`}</legend>
          {question.choices.map((choice, choiceIndex) => (
            <label className={styles.answer} key={choiceIndex}>
              <input
                checked={answers[index] === choiceIndex}
                disabled={busy}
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
      <p className={styles.meta}>{`${answers.filter((answer) => answer !== null).length} of ${quiz.questions.length} answered. A question left blank counts as not right.`}</p>
      <div className={styles.actions}>
        <SubmitButton label="Finish and score" submitting={busy} submittingLabel="Scoring…" />
      </div>
      <FormMessage alwaysMounted message={error} tone="error" />
    </form>
  );
}
