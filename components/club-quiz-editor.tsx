"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  blankQuestionDraft,
  questionBody,
  questionDrafts,
  questionFieldLabel,
  questionProblems,
  questionSnapshot,
  QuizQuestionList,
  type QuestionDraft,
} from "@/components/quiz-question-list";
import {
  QUIZ_TIME_LIMIT_MAX,
  QUIZ_TIME_LIMIT_MIN,
  QUIZ_TITLE_MAX,
  normalizeQuizText,
  friendlyRequestError,
} from "@/modules/club-quizzes/domain";
import type { ClubQuizEdit } from "@/modules/club-quizzes/repository";
import styles from "./club-quizzes.module.css";

/**
 * The quiz editor (#1702): a title, an optional time limit and the questions, saved together. Each question has two to six
 * choices and one marked right. The club writes every word; nothing here is prefilled with quiz text. The route checks the
 * role and the feature again and records the save. Staff use the same editor for conference quizzes.
 */

type Draft = { title: string; limited: boolean; minutes: string; questions: QuestionDraft[] };

/** What makes two drafts the same, without the keys that only identify rows on screen. */
const snapshot = (draft: Draft) => JSON.stringify({
  title: draft.title,
  limited: draft.limited,
  minutes: draft.limited ? draft.minutes : "",
  questions: questionSnapshot(draft.questions),
});

function parseMinutes(value: string): number | null {
  const text = value.trim();
  if (!/^\d{1,3}$/.test(text)) return null;
  const minutes = Number(text);
  return minutes >= QUIZ_TIME_LIMIT_MIN && minutes <= QUIZ_TIME_LIMIT_MAX ? minutes : null;
}

export function ClubQuizEditor({ organizationId, quiz }: {
  /** Null for a conference quiz, written by staff. */
  organizationId: string | null;
  quiz: ClubQuizEdit | null;
}) {
  const router = useRouter();
  // Rows added on this page get keys from the counter, only ever read in event handlers; the first rows are keyed by place
  // so the server and the browser render the same ids.
  const counter = useRef(0);
  const nextKey = () => `n${counter.current++}`;
  const [draft, setDraft] = useState<Draft>(() => quiz
    ? {
      title: quiz.title,
      limited: quiz.timeLimitMinutes !== null,
      minutes: quiz.timeLimitMinutes === null ? "" : String(quiz.timeLimitMinutes),
      questions: questionDrafts(quiz.questions),
    }
    : { title: "", limited: false, minutes: "", questions: [blankQuestionDraft("q0")] });
  const [baseline, setBaseline] = useState(() => snapshot(draft));
  const [version, setVersion] = useState(quiz?.version ?? "");
  // Where focus goes once the next render has removed or added a row; only read after a change to the draft.
  const focusRef = useRef<string | null>(null);
  // Where focus returns once a save has ended and the fields are enabled again (read in an effect, after that render).
  const returnFocusRef = useRef<string | null>(null);
  const setFocusId = (id: string) => { focusRef.current = id; };
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const dirty = snapshot(draft) !== baseline;
  const allowNavigation = useUnsavedChangesGuard(dirty, "You have unsaved changes to this quiz. Leave this page and discard them?");
  useEffect(() => {
    const target = focusRef.current;
    if (!target) return;
    focusRef.current = null;
    document.getElementById(target)?.focus();
  }, [draft]);
  useEffect(() => {
    if (busy || !returnFocusRef.current) return;
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    restoreFocusAfterSave(target);
  }, [busy]);
  const apiBase = organizationId === null ? "/api/admin/club-quizzes" : `/api/attendee/clubs/${encodeURIComponent(organizationId)}/quizzes`;
  const listHref = organizationId === null ? "/admin/club-quizzes" : `/account/clubs/${encodeURIComponent(organizationId)}/quizzes`;

  function edit(change: (current: Draft) => Draft, clearedId?: string) {
    setDraft(change);
    setSaved("");
    if (clearedId) {
      setErrors((current) => {
        if (!(clearedId in current)) return current;
        const rest = { ...current };
        delete rest[clearedId];
        return rest;
      });
      clearSummaryField(clearedId);
    }
  }
  /** After a row is removed the numbers in every message are out of date, so the messages are cleared; Save finds them again. */
  function clearMessages() {
    setErrors({});
    clearSummary();
  }

  function validate(): Record<string, string> {
    const found: Record<string, string> = {};
    if (!normalizeQuizText(draft.title)) found["quiz-title"] = "Enter a title.";
    if (draft.limited && parseMinutes(draft.minutes) === null) found["quiz-minutes"] = `Enter a whole number of minutes from ${QUIZ_TIME_LIMIT_MIN} to ${QUIZ_TIME_LIMIT_MAX}.`;
    Object.assign(found, questionProblems(draft.questions));
    return found;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    clearSummary();
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      const items: ErrorSummaryItem[] = [];
      const labelFor = (id: string): string => {
        if (id === "quiz-title") return "Title";
        if (id === "quiz-minutes") return "Time limit";
        return questionFieldLabel(draft.questions, id);
      };
      for (const [targetId, message] of Object.entries(found)) items.push({ targetId, message: summaryMessage(labelFor(targetId), message) });
      showSummary(items);
      return;
    }
    const body = {
      title: draft.title,
      timeLimitMinutes: draft.limited ? parseMinutes(draft.minutes) : null,
      questions: questionBody(draft.questions),
      ...(quiz ? { version } : {}),
    };
    // Focus is lost when the fields lock: Enter in a field returns there, the Save button returns to the button.
    const active = document.activeElement;
    const returnTo = (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.id ? active.id : "quiz-save";
    setBusy(true);
    try {
      const response = await fetch(quiz ? `${apiBase}/${encodeURIComponent(quiz.id)}` : apiBase, {
        method: quiz ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; version?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      setBaseline(snapshot(draft));
      if (quiz) {
        if (result.version) setVersion(result.version);
        setSaved(savedMessage());
        router.refresh();
      } else {
        // Only a new quiz leaves the page after saving, so only then is leaving allowed without asking.
        allowNavigation();
        router.push(listHref);
      }
    } catch (caught) {
      setError(notSavedMessage(friendlyRequestError(caught, "That could not be saved.")));
    } finally {
      setBusy(false);
      returnFocusRef.current = returnTo;
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
      <fieldset className={styles.lock} disabled={busy}>
      <div className={styles.field}>
        <label htmlFor="quiz-title">Quiz title</label>
        <input id="quiz-title" {...fieldErrorProps("quiz-title-error", errors["quiz-title"])} maxLength={QUIZ_TITLE_MAX} onChange={(event) => edit((current) => ({ ...current, title: event.target.value }), "quiz-title")} value={draft.title} />
        <FieldError id="quiz-title-error">{errors["quiz-title"]}</FieldError>
      </div>
      <div className={styles.timeLimit}>
        <label className={styles.check} htmlFor="quiz-limited">
          <input checked={draft.limited} id="quiz-limited" onChange={(event) => edit((current) => ({ ...current, limited: event.target.checked }), "quiz-minutes")} type="checkbox" />
          Set a time limit
        </label>
        {draft.limited ? (
          <div className={`${styles.field} ${styles.minutes}`}>
            <label htmlFor="quiz-minutes">Minutes</label>
            <input id="quiz-minutes" {...fieldErrorProps("quiz-minutes-error", errors["quiz-minutes"])} inputMode="numeric" onChange={(event) => edit((current) => ({ ...current, minutes: event.target.value }), "quiz-minutes")} value={draft.minutes} />
            <FieldError id="quiz-minutes-error">{errors["quiz-minutes"]}</FieldError>
          </div>
        ) : null}
      </div>

      <QuizQuestionList
        errors={errors}
        nextKey={nextKey}
        noun="quiz"
        onChange={(change, clearedId) => edit((current) => ({ ...current, questions: change(current.questions) }), clearedId)}
        onRemoved={clearMessages}
        questions={draft.questions}
        setFocusId={setFocusId}
      />

      </fieldset>
      <div className={styles.actions}>
        <SubmitButton id="quiz-save" label={quiz ? "Save quiz" : "Create quiz"} submitting={busy} submittingLabel="Saving…" />
        <Link className="secondary-button" href={listHref}>Back to quizzes</Link>
      </div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
    </form>
  );
}
