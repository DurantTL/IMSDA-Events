"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Play } from "lucide-react";
import { ClubQuizQuestions } from "@/components/club-quiz-questions";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage, restoreFocusAfterSave } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatClock, friendlyRequestError, quizPlural, type QuizAnswer } from "@/modules/club-quizzes/domain";
import styles from "./club-quizzes.module.css";

/**
 * Taking a quiz from a shared link (#1702). The questions arrive only when the attempt starts, the answers are scored on
 * the server, and only the score comes back. The clock shown here is a courtesy: the server keeps the real one. No name
 * is shown or asked for.
 */

type Run = { questions: Array<{ prompt: string; choices: string[] }>; deadline: number | null };

export function PublicClubQuiz({ token, initialState, score: initialScore }: {
  token: string;
  initialState: "ready" | "running" | "finished" | "timedOut";
  score: { correct: number; total: number } | null;
}) {
  const [run, setRun] = useState<Run | null>(null);
  const [answers, setAnswers] = useState<QuizAnswer[]>([]);
  const [score, setScore] = useState(initialScore);
  const [over, setOver] = useState(initialState === "timedOut" ? "The time ran out, so nothing was scored. Ask your club director for a new link." : "");
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const answersRef = useRef(answers);
  const sending = useRef(false);
  const timeUpSent = useRef(false);
  const warned = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Where focus was when a request started: the controls lock while sending, so a failure puts it back.
  const focusOrigin = useRef("quiz-finish");
  const returnFocus = useRef<string | null>(null);
  useEffect(() => { answersRef.current = answers; }, [answers]);
  useUnsavedChangesGuard(run !== null && !score && !over && answers.some((answer) => answer !== null), "You are partway through this quiz. Leave this page and lose your answers?");
  const endpoint = `/api/public/quiz/${encodeURIComponent(token)}`;

  const send = useCallback(async (body: object) => {
    const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
    const result = await response.json().catch(() => ({})) as { error?: string; message?: string; correct?: number; total?: number; secondsRemaining?: number | null; questions?: Run["questions"] };
    if (result.error === "TIME_UP" || result.error === "USED" || result.error === "LINK_UNAVAILABLE") {
      setOver(result.message ?? "This link doesn't work.");
      return null;
    }
    if (!response.ok) throw new Error(result.message ?? "That could not be completed.");
    return result;
  }, [endpoint]);

  // After a failed request the controls are enabled again in the next render; only then can focus go back.
  useEffect(() => {
    if (busy || !returnFocus.current) return;
    const target = returnFocus.current;
    returnFocus.current = null;
    restoreFocusAfterSave(target);
  }, [busy]);

  async function start() {
    setBusy(true);
    setError("");
    try {
      const result = await send({ action: "start" });
      if (!result?.questions) return;
      const seconds = result.secondsRemaining ?? null;
      setAnswers(result.questions.map(() => null));
      setRemaining(seconds);
      setRun({ questions: result.questions, deadline: seconds === null ? null : Date.now() + seconds * 1000 });
    } catch (caught) {
      returnFocus.current = "quiz-start";
      setError(friendlyRequestError(caught, "That could not be started."));
    } finally {
      setBusy(false);
    }
  }

  const finish = useCallback(async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await send({ action: "submit", answers: answersRef.current });
      if (result && result.correct !== undefined && result.total !== undefined) setScore({ correct: result.correct, total: result.total });
    } catch (caught) {
      returnFocus.current = focusOrigin.current;
      setError(notSavedMessage(`${friendlyRequestError(caught, "That could not be scored.")} Your answers are still here.`));
    } finally {
      sending.current = false;
      setBusy(false);
      setAnnounce("");
    }
  }, [send]);

  const deadline = run?.deadline ?? null;
  useEffect(() => {
    if (deadline === null || score || over) return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemaining(left);
      if (left <= 60 && left > 0 && !warned.current) {
        warned.current = true;
        setAnnounce("1 minute left.");
      }
      if (left === 0 && !timeUpSent.current) {
        timeUpSent.current = true;
        setLocked(true);
        setConfirming(false);
        setAnnounce("Time is up. Sending your answers.");
        focusOrigin.current = "quiz-finish";
        void finish();
      }
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [deadline, score, over, finish]);

  const phase = score ? "done" : over ? "over" : run ? "running" : "ready";
  useEffect(() => {
    if (phase !== "ready") headingRef.current?.focus();
  }, [phase]);

  if (score) {
    return (
      <div className={styles.form}>
        <h2 className={styles.score} ref={headingRef} tabIndex={-1}>{`You got ${score.correct} of ${score.total} right (${Math.round((score.correct / score.total) * 100)}%)`}</h2>
        <p className="quiet-copy">Your score has been sent to your club director. You can close this page.</p>
      </div>
    );
  }
  if (over) {
    return (
      <div className={styles.form}>
        <h2 className={styles.runHeading} ref={headingRef} tabIndex={-1}>This quiz is over</h2>
        <p className="inline-notice">{over}</p>
      </div>
    );
  }
  if (!run) {
    return (
      <div className={styles.form}>
        <p className="quiet-copy">
          {initialState === "running"
            ? "You already started this quiz. Continue to answer it; any time limit kept running."
            : "You get one try with this link. A time limit starts when you press Start, and it keeps running if you leave the page."}
        </p>
        <div className={styles.actions}>
          <button aria-busy={busy || undefined} className="primary-button" disabled={busy} id="quiz-start" onClick={() => void start()} type="button">
            <Play aria-hidden="true" size={16} /> {busy ? "Starting…" : initialState === "running" ? "Continue the quiz" : "Start the quiz"}
          </button>
        </div>
        <FormMessage alwaysMounted message={error} tone="error" />
      </div>
    );
  }
  const blanks = answers.filter((answer) => answer === null).length;
  return (
    <form
      className={styles.form}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const active = document.activeElement;
        focusOrigin.current = active instanceof HTMLInputElement && active.id.startsWith("answer-") && !locked ? active.id : "quiz-finish";
        if (blanks > 0 && !locked) setConfirming(true);
        else void finish();
      }}
    >
      <h2 className={styles.runHeading} ref={headingRef} tabIndex={-1}>Answer each question</h2>
      {remaining !== null ? <p className={styles.timer} role="timer">{`Time left: ${formatClock(remaining)}`}</p> : null}
      <p className="sr-only" role="status">{announce}</p>
      <ClubQuizQuestions
        answers={answers}
        disabled={busy || locked}
        onPick={(index, choice) => setAnswers((current) => current.map((entry, entryIndex) => (entryIndex === index ? choice : entry)))}
        questions={run.questions}
      />
      <p className={styles.meta}>{`${run.questions.length - blanks} of ${run.questions.length} answered. A question left blank counts as not right.`}</p>
      <div className={styles.actions}>
        <SubmitButton id="quiz-finish" label={locked ? "Try sending again" : "Finish and score"} submitting={busy} submittingLabel="Scoring…" />
      </div>
      <FormMessage alwaysMounted message={error} tone="error" />
      <ConfirmDialog
        confirmLabel="Finish and score"
        onCancel={() => setConfirming(false)}
        onConfirm={() => { setConfirming(false); focusOrigin.current = "quiz-finish"; void finish(); }}
        open={confirming}
        title="Finish with blank answers?"
      >
        <p>{`${quizPlural(blanks, "question")} ${blanks === 1 ? "is" : "are"} blank and will count as not right.`}</p>
      </ConfirmDialog>
    </form>
  );
}
