"use client";

import { useEffect, useRef, useState } from "react";
import { BookOpen, Check } from "lucide-react";
import { ClubQuizQuestions } from "@/components/club-quiz-questions";
import { FormMessage, restoreFocusAfterSave } from "@/components/form-message";
import { SafeMarkdown } from "@/components/safe-markdown";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { friendlyRequestError, quizPlural, type QuizAnswer } from "@/modules/club-quizzes/domain";
import { courseDateText } from "@/modules/training-courses/domain";
import type { PublicCourseView } from "@/modules/training-courses/public";
import styles from "./club-quizzes.module.css";

/**
 * Taking a course from its private link (#493): read the lessons, then take the quiz, trying again until it is passed.
 * The server scores and sends back only the score; no right answer and no name ever reaches this page.
 */

type Quiz = { version: string; questions: Array<{ prompt: string; choices: string[] }> };
type Reply = { error?: string; message?: string; title?: string; body?: string; version?: string; questions?: Quiz["questions"]; correct?: number; total?: number; passed?: boolean };

export function PublicCourse({ token, view }: { token: string; view: PublicCourseView }) {
  const [opened, setOpened] = useState(() => view.lessons.map((lesson) => lesson.opened));
  const [lesson, setLesson] = useState<{ position: number; title: string; body: string } | null>(null);
  const [quiz, setQuiz] = useState<Quiz | null>(null);
  const [answers, setAnswers] = useState<QuizAnswer[]>([]);
  const [outcome, setOutcome] = useState<{ correct: number; total: number; passed: boolean } | null>(null);
  const [passed, setPassed] = useState(view.passedOn !== null);
  const [over, setOver] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Where focus goes once the next render shows it (a heading), or returns after a failed request (a button).
  const focusNext = useRef<{ id: string; control: boolean } | null>(null);
  useEffect(() => {
    if (busy || !focusNext.current) return;
    const { id, control } = focusNext.current;
    focusNext.current = null;
    if (control) restoreFocusAfterSave(id);
    else document.getElementById(id)?.focus();
  }, [busy, lesson, quiz, outcome, over]);
  useUnsavedChangesGuard(quiz !== null && answers.some((answer) => answer !== null), "You are partway through this quiz. Leave this page and lose your answers?");

  async function send(body: object, returnTo: string): Promise<Reply | null> {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/public/course/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
      const result = await response.json().catch(() => ({})) as Reply;
      if (result.error === "LINK_UNAVAILABLE") {
        focusNext.current = { id: "course-over", control: false };
        setOver(result.message ?? "This link doesn't work.");
        return null;
      }
      if (!response.ok) throw new Error(result.message ?? "That could not be completed.");
      return result;
    } catch (caught) {
      focusNext.current = { id: returnTo, control: true };
      setError(friendlyRequestError(caught, "That could not be completed."));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function read(position: number) {
    const result = await send({ action: "lesson", position }, `lesson-open-${position}`);
    if (!result?.body || !result.title) return;
    focusNext.current = { id: "lesson-heading", control: false };
    setLesson({ position, title: result.title, body: result.body });
    setOpened((current) => current.map((entry, index) => entry || index === position));
  }

  async function startQuiz() {
    const result = await send({ action: "quiz" }, "course-quiz-start");
    if (!result?.questions || !result.version) return;
    focusNext.current = { id: "course-quiz-heading", control: false };
    setOutcome(null);
    setAnswers(result.questions.map(() => null));
    setQuiz({ version: result.version, questions: result.questions });
  }

  async function finish() {
    if (!quiz) return;
    const result = await send({ action: "submit", answers, version: quiz.version }, "course-quiz-finish");
    if (!result || result.correct === undefined || result.total === undefined) return;
    focusNext.current = { id: "course-result", control: false };
    setOutcome({ correct: result.correct, total: result.total, passed: Boolean(result.passed) });
    if (result.passed) setPassed(true);
    setQuiz(null);
    setAnswers([]);
  }

  if (over) {
    return (
      <div className={styles.form}>
        <h2 className={styles.runHeading} id="course-over" tabIndex={-1}>This link no longer works</h2>
        <p className="inline-notice">{over}</p>
      </div>
    );
  }

  const percent = outcome ? Math.floor((outcome.correct / outcome.total) * 100) : 0;
  return (
    <div className={styles.form}>
      <section aria-labelledby="course-lessons" className={styles.section}>
        <h2 className={styles.runHeading} id="course-lessons">Lessons</h2>
        <ol className={styles.lessonList}>
          {view.lessons.map((entry, position) => (
            <li key={position}>
              <button aria-current={lesson?.position === position ? "true" : undefined} className={`secondary-button ${styles.lessonButton}`} disabled={busy} id={`lesson-open-${position}`} onClick={() => void read(position)} type="button">
                {opened[position] ? <Check aria-hidden="true" size={16} /> : <BookOpen aria-hidden="true" size={16} />}
                {`Lesson ${position + 1}: ${entry.title}`}
                {opened[position] ? <span className="sr-only"> (opened)</span> : null}
              </button>
            </li>
          ))}
        </ol>
        {lesson ? (
          <article aria-labelledby="lesson-heading" className={styles.question}>
            <h3 className={styles.questionTitle} id="lesson-heading" tabIndex={-1}>{lesson.title}</h3>
            <SafeMarkdown className={styles.lessonBody} headingTags={["h4", "h5"]} source={lesson.body} />
          </article>
        ) : null}
      </section>

      <section aria-labelledby="course-quiz-title" className={styles.section}>
        <h2 className={styles.runHeading} id="course-quiz-title">Quiz</h2>
        {outcome ? (
          <p className={styles.score} id="course-result" tabIndex={-1}>
            {outcome.passed ? `You passed with ${outcome.correct} of ${outcome.total} right (${percent}%).` : `You got ${outcome.correct} of ${outcome.total} right (${percent}%). You need ${view.passPercent}% to pass.`}
          </p>
        ) : passed ? (
          <p className={styles.score}>{view.passedOn ? `You passed this course on ${courseDateText(view.passedOn)}.` : "You passed this course."}</p>
        ) : null}
        {passed ? <p className="quiet-copy">Your club director can see that you passed. You can close this page.</p> : quiz ? (
          <form className={styles.form} noValidate onSubmit={(event) => { event.preventDefault(); void finish(); }}>
            <h3 className={styles.questionTitle} id="course-quiz-heading" tabIndex={-1}>Answer each question</h3>
            <ClubQuizQuestions answers={answers} disabled={busy} onPick={(index, choice) => setAnswers((current) => current.map((entry, entryIndex) => (entryIndex === index ? choice : entry)))} questions={quiz.questions} />
            <p className={styles.meta}>{`${answers.filter((answer) => answer !== null).length} of ${quiz.questions.length} answered. A question left blank counts as not right.`}</p>
            <div className={styles.actions}>
              <SubmitButton id="course-quiz-finish" label="Finish and score" submitting={busy} submittingLabel="Scoring…" />
            </div>
          </form>
        ) : (
          <>
            <p className="quiet-copy">{`${quizPlural(view.questionCount, "question")}. You need ${view.passPercent}% to pass, and you can try as often as you need.`}</p>
            <div className={styles.actions}>
              <button className="primary-button" disabled={busy} id="course-quiz-start" onClick={() => void startQuiz()} type="button">{outcome ? "Try the quiz again" : "Take the quiz"}</button>
            </div>
          </>
        )}
      </section>
      <FormMessage alwaysMounted message={error} tone="error" />
    </div>
  );
}
