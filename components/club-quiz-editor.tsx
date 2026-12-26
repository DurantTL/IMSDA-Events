"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  QUIZ_CHOICES_MAX,
  QUIZ_CHOICES_MIN,
  QUIZ_CHOICE_MAX,
  QUIZ_PROMPT_MAX,
  QUIZ_QUESTIONS_MAX,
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

type ChoiceDraft = { key: string; text: string };
type QuestionDraft = { key: string; prompt: string; choices: ChoiceDraft[]; correct: number | null };
type Draft = { title: string; limited: boolean; minutes: string; questions: QuestionDraft[] };

/** What makes two drafts the same, without the keys that only identify rows on screen. */
const snapshot = (draft: Draft) => JSON.stringify({
  title: draft.title,
  limited: draft.limited,
  minutes: draft.limited ? draft.minutes : "",
  questions: draft.questions.map((question) => ({ prompt: question.prompt, choices: question.choices.map((choice) => choice.text), correct: question.correct })),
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
  const blankQuestion = (key: string): QuestionDraft => ({ key, prompt: "", choices: Array.from({ length: 4 }, (_, index) => ({ key: `${key}c${index}`, text: "" })), correct: null });
  const [draft, setDraft] = useState<Draft>(() => quiz
    ? {
      title: quiz.title,
      limited: quiz.timeLimitMinutes !== null,
      minutes: quiz.timeLimitMinutes === null ? "" : String(quiz.timeLimitMinutes),
      questions: quiz.questions.map((question, index) => ({
        key: `q${index}`, prompt: question.prompt, correct: question.correctIndex, choices: question.choices.map((text, choiceIndex) => ({ key: `q${index}c${choiceIndex}`, text })),
      })),
    }
    : { title: "", limited: false, minutes: "", questions: [blankQuestion("q0")] });
  const [baseline, setBaseline] = useState(() => snapshot(draft));
  const [version, setVersion] = useState(quiz?.version ?? "");
  const [removing, setRemoving] = useState<string | null>(null);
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
  const editQuestion = (key: string, change: (question: QuestionDraft) => QuestionDraft, clearedId?: string) =>
    edit((current) => ({ ...current, questions: current.questions.map((question) => (question.key === key ? change(question) : question)) }), clearedId);

  /** After a row is removed the numbers in every message are out of date, so the messages are cleared; Save finds them again. */
  function clearMessages() {
    setErrors({});
    clearSummary();
  }

  function removeChoice(question: QuestionDraft, choiceIndex: number) {
    const neighbor = question.choices[choiceIndex + 1] ?? question.choices[choiceIndex - 1];
    editQuestion(question.key, (current) => ({
      ...current,
      choices: current.choices.filter((_, index) => index !== choiceIndex),
      // The right answer follows its choice; removing it unmarks the answer.
      correct: current.correct === null ? null : current.correct === choiceIndex ? null : current.correct > choiceIndex ? current.correct - 1 : current.correct,
    }));
    clearMessages();
    setFocusId(neighbor ? `q-${question.key}-choice-${neighbor.key}` : `q-${question.key}-prompt`);
  }

  function removeQuestion(key: string) {
    const index = draft.questions.findIndex((entry) => entry.key === key);
    const neighbor = draft.questions[index + 1] ?? draft.questions[index - 1];
    edit((current) => ({ ...current, questions: current.questions.filter((entry) => entry.key !== key) }));
    clearMessages();
    setFocusId(neighbor ? `q-${neighbor.key}-prompt` : "quiz-add-question");
  }

  const hasContent = (question: QuestionDraft) => question.prompt.trim() !== "" || question.choices.some((choice) => choice.text.trim() !== "");
  const removingNumber = removing === null ? 0 : draft.questions.findIndex((entry) => entry.key === removing) + 1;

  function validate(): Record<string, string> {
    const found: Record<string, string> = {};
    if (!normalizeQuizText(draft.title)) found["quiz-title"] = "Enter a title.";
    if (draft.limited && parseMinutes(draft.minutes) === null) found["quiz-minutes"] = `Enter a whole number of minutes from ${QUIZ_TIME_LIMIT_MIN} to ${QUIZ_TIME_LIMIT_MAX}.`;
    if (draft.questions.length === 0) found["quiz-questions"] = "Add at least one question.";
    for (const question of draft.questions) {
      if (!question.prompt.trim()) found[`q-${question.key}-prompt`] = "Enter the question.";
      for (const choice of question.choices) {
        if (!normalizeQuizText(choice.text)) found[`q-${question.key}-choice-${choice.key}`] = "Enter the choice, or remove it.";
      }
      if (question.correct === null) found[`q-${question.key}-correct`] = "Mark the right answer.";
    }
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
        if (id === "quiz-questions") return "Questions";
        const index = draft.questions.findIndex((question) => id.startsWith(`q-${question.key}-`));
        const question = draft.questions[index];
        const number = index + 1;
        if (id.endsWith("-prompt")) return `Question ${number}`;
        if (id.endsWith("-correct")) return `Question ${number}, right answer`;
        const choiceIndex = question ? question.choices.findIndex((choice) => id.endsWith(`-choice-${choice.key}`)) : -1;
        return `Question ${number}, choice ${choiceIndex + 1}`;
      };
      for (const [targetId, message] of Object.entries(found)) items.push({ targetId, message: summaryMessage(labelFor(targetId), message) });
      showSummary(items);
      return;
    }
    const body = {
      title: draft.title,
      timeLimitMinutes: draft.limited ? parseMinutes(draft.minutes) : null,
      questions: draft.questions.map((question) => ({ prompt: question.prompt, choices: question.choices.map((choice) => choice.text), correctIndex: question.correct })),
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

      <section aria-labelledby="quiz-questions-heading" className={styles.section} id="quiz-questions">
        <h3 className={styles.sectionTitle} id="quiz-questions-heading">{`Questions (${draft.questions.length})`}</h3>
        <FieldError id="quiz-questions-error">{errors["quiz-questions"]}</FieldError>
        {draft.questions.map((question, index) => {
          const number = index + 1;
          const promptId = `q-${question.key}-prompt`;
          const correctId = `q-${question.key}-correct`;
          return (
            <div className={styles.question} key={question.key}>
              <h4 className={styles.questionTitle}>{`Question ${number}`}</h4>
              <div className={styles.field}>
                <label htmlFor={promptId}>Question text<span className="sr-only">{` for question ${number}`}</span></label>
                <textarea id={promptId} {...fieldErrorProps(`${promptId}-error`, errors[promptId])} maxLength={QUIZ_PROMPT_MAX} onChange={(event) => editQuestion(question.key, (current) => ({ ...current, prompt: event.target.value }), promptId)} value={question.prompt} />
                <FieldError id={`${promptId}-error`}>{errors[promptId]}</FieldError>
              </div>
              <fieldset className={styles.choices} id={correctId}>
                <legend>{`Choices for question ${number}. Mark the right one.`}</legend>
                {question.choices.map((choice, choiceIndex) => {
                  const choiceId = `q-${question.key}-choice-${choice.key}`;
                  return (
                    <div className={styles.choice} key={choice.key}>
                      <label className={styles.pick}>
                        <input
                          checked={question.correct === choiceIndex}
                          name={`correct-${question.key}`}
                          onChange={() => editQuestion(question.key, (current) => ({ ...current, correct: choiceIndex }), correctId)}
                          type="radio"
                          value={choiceIndex}
                        />
                        Right<span className="sr-only">{` answer: choice ${choiceIndex + 1} of question ${number}`}</span>
                      </label>
                      <div className={styles.field}>
                        <label htmlFor={choiceId}>{`Choice ${choiceIndex + 1}`}<span className="sr-only">{` of question ${number}`}</span></label>
                        <input id={choiceId} {...fieldErrorProps(`${choiceId}-error`, errors[choiceId])} maxLength={QUIZ_CHOICE_MAX} onChange={(event) => editQuestion(question.key, (current) => ({ ...current, choices: current.choices.map((entry) => (entry.key === choice.key ? { ...entry, text: event.target.value } : entry)) }), choiceId)} value={choice.text} />
                        <FieldError id={`${choiceId}-error`}>{errors[choiceId]}</FieldError>
                      </div>
                      {question.choices.length > QUIZ_CHOICES_MIN ? (
                        <button
                          className="secondary-button"
                          onClick={() => removeChoice(question, choiceIndex)}
                          type="button"
                        >
                          <Trash2 aria-hidden="true" size={16} /> Remove<span className="sr-only">{` choice ${choiceIndex + 1} of question ${number}`}</span>
                        </button>
                      ) : null}
                    </div>
                  );
                })}
                <FieldError id={`${correctId}-error`}>{errors[correctId]}</FieldError>
              </fieldset>
              <div className={styles.actions}>
                {question.choices.length < QUIZ_CHOICES_MAX ? (
                  <button className="secondary-button" onClick={() => editQuestion(question.key, (current) => ({ ...current, choices: [...current.choices, { key: nextKey(), text: "" }] }))} type="button">
                    <Plus aria-hidden="true" size={16} /> Add a choice<span className="sr-only">{` to question ${number}`}</span>
                  </button>
                ) : null}
                {draft.questions.length > 1 ? (
                  <button className="secondary-button" onClick={() => (hasContent(question) ? setRemoving(question.key) : removeQuestion(question.key))} type="button">
                    <Trash2 aria-hidden="true" size={16} /> Remove question<span className="sr-only">{` ${number}`}</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
        {draft.questions.length < QUIZ_QUESTIONS_MAX ? (
          <div className={styles.actions}>
            <button className="secondary-button" id="quiz-add-question" onClick={() => { const added = blankQuestion(nextKey()); edit((current) => ({ ...current, questions: [...current.questions, added] })); setFocusId(`q-${added.key}-prompt`); }} type="button">
              <Plus aria-hidden="true" size={16} /> Add a question
            </button>
          </div>
        ) : <p className={styles.meta}>{`A quiz can have at most ${QUIZ_QUESTIONS_MAX} questions.`}</p>}
      </section>

      </fieldset>
      <div className={styles.actions}>
        <SubmitButton id="quiz-save" label={quiz ? "Save quiz" : "Create quiz"} submitting={busy} submittingLabel="Saving…" />
        <Link className="secondary-button" href={listHref}>Back to quizzes</Link>
      </div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
      <ConfirmDialog
        confirmLabel="Remove question"
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) removeQuestion(removing); setRemoving(null); }}
        open={removing !== null}
        title={`Remove question ${removingNumber}?`}
      >
        <p>The question and its choices are taken out of this quiz. Nothing changes for good until you save.</p>
      </ConfirmDialog>
    </form>
  );
}
