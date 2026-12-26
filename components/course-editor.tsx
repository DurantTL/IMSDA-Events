"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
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
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { friendlyRequestError, normalizeQuizText } from "@/modules/club-quizzes/domain";
import type { CourseEdit } from "@/modules/training-courses/conference";
import {
  COURSE_TITLE_MAX,
  LESSONS_MAX,
  LESSON_BODY_MAX,
  LESSON_TITLE_MAX,
  PASS_PERCENT_MAX,
  PASS_PERCENT_MIN,
  VALID_MONTHS_MAX,
  VALID_MONTHS_MIN,
} from "@/modules/training-courses/domain";
import styles from "./club-quizzes.module.css";

/**
 * The training course editor (#493), for conference staff: a title, a pass mark, an optional validity in months, the
 * lessons and the final quiz, saved together. Nothing is prefilled with training text. The route checks the role again
 * and records the save.
 */

type LessonDraft = { key: string; title: string; body: string };
type Draft = { title: string; passPercent: string; validMonths: string; lessons: LessonDraft[]; questions: QuestionDraft[] };

const snapshot = (draft: Draft) => JSON.stringify({
  title: draft.title,
  passPercent: draft.passPercent,
  validMonths: draft.validMonths,
  lessons: draft.lessons.map((lesson) => ({ title: lesson.title, body: lesson.body })),
  questions: questionSnapshot(draft.questions),
});

/** A whole number in range, or null. */
function wholeNumber(value: string, min: number, max: number): number | null {
  const text = value.trim();
  if (!/^\d{1,3}$/.test(text)) return null;
  const number = Number(text);
  return number >= min && number <= max ? number : null;
}

export function CourseEditor({ course }: { course: CourseEdit | null }) {
  const router = useRouter();
  const counter = useRef(0);
  const nextKey = () => `n${counter.current++}`;
  const [draft, setDraft] = useState<Draft>(() => course
    ? {
      title: course.title,
      passPercent: String(course.passPercent),
      validMonths: course.validMonths === null ? "" : String(course.validMonths),
      lessons: course.lessons.map((lesson, index) => ({ key: `l${index}`, ...lesson })),
      questions: questionDrafts(course.questions),
    }
    : { title: "", passPercent: "80", validMonths: "", lessons: [{ key: "l0", title: "", body: "" }], questions: [blankQuestionDraft("q0")] });
  const [baseline, setBaseline] = useState(() => snapshot(draft));
  const [version, setVersion] = useState(course?.version ?? "");
  const [removing, setRemoving] = useState<string | null>(null);
  const focusRef = useRef<string | null>(null);
  const returnFocusRef = useRef<string | null>(null);
  const setFocusId = (id: string) => { focusRef.current = id; };
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const allowNavigation = useUnsavedChangesGuard(snapshot(draft) !== baseline, "You have unsaved changes to this course. Leave this page and discard them?");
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
  const listHref = "/admin/club-courses";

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
  const editLesson = (key: string, change: Partial<LessonDraft>, clearedId: string) =>
    edit((current) => ({ ...current, lessons: current.lessons.map((lesson) => (lesson.key === key ? { ...lesson, ...change } : lesson)) }), clearedId);

  function clearMessages() {
    setErrors({});
    clearSummary();
  }

  function removeLesson(key: string) {
    const index = draft.lessons.findIndex((lesson) => lesson.key === key);
    const neighbor = draft.lessons[index + 1] ?? draft.lessons[index - 1];
    edit((current) => ({ ...current, lessons: current.lessons.filter((lesson) => lesson.key !== key) }));
    clearMessages();
    setFocusId(neighbor ? `lesson-${neighbor.key}-title` : "course-add-lesson");
  }

  const removingNumber = removing === null ? 0 : draft.lessons.findIndex((lesson) => lesson.key === removing) + 1;

  function validate(): Record<string, string> {
    const found: Record<string, string> = {};
    if (!normalizeQuizText(draft.title)) found["course-title"] = "Enter a title.";
    if (wholeNumber(draft.passPercent, PASS_PERCENT_MIN, PASS_PERCENT_MAX) === null) found["course-pass"] = `Enter a pass mark from ${PASS_PERCENT_MIN} to ${PASS_PERCENT_MAX} percent.`;
    if (draft.validMonths.trim() && wholeNumber(draft.validMonths, VALID_MONTHS_MIN, VALID_MONTHS_MAX) === null) found["course-months"] = `Enter a whole number of months from ${VALID_MONTHS_MIN} to ${VALID_MONTHS_MAX}, or leave it blank.`;
    for (const lesson of draft.lessons) {
      if (!normalizeQuizText(lesson.title)) found[`lesson-${lesson.key}-title`] = "Enter a lesson title.";
      if (!lesson.body.trim()) found[`lesson-${lesson.key}-body`] = "Enter the lesson text.";
    }
    Object.assign(found, questionProblems(draft.questions));
    return found;
  }

  function labelFor(id: string): string {
    if (id === "course-title") return "Course title";
    if (id === "course-pass") return "Pass mark (percent)";
    if (id === "course-months") return "Valid for months (optional)";
    const number = draft.lessons.findIndex((lesson) => id.startsWith(`lesson-${lesson.key}-`)) + 1;
    if (number > 0) return `Lesson ${id.endsWith("-title") ? "title" : "text"} for lesson ${number}`;
    return questionFieldLabel(draft.questions, id);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    clearSummary();
    const found = validate();
    setErrors(found);
    if (Object.keys(found).length > 0) {
      const items: ErrorSummaryItem[] = Object.entries(found).map(([targetId, message]) => ({ targetId, message: summaryMessage(labelFor(targetId), message) }));
      showSummary(items);
      return;
    }
    const body = {
      title: draft.title,
      passPercent: wholeNumber(draft.passPercent, PASS_PERCENT_MIN, PASS_PERCENT_MAX),
      validMonths: draft.validMonths.trim() ? wholeNumber(draft.validMonths, VALID_MONTHS_MIN, VALID_MONTHS_MAX) : null,
      lessons: draft.lessons.map((lesson) => ({ title: lesson.title, body: lesson.body })),
      questions: questionBody(draft.questions),
      ...(course ? { version } : {}),
    };
    const active = document.activeElement;
    const returnTo = (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && active.id ? active.id : "course-save";
    setBusy(true);
    try {
      const response = await fetch(course ? `/api/admin/club-courses/${encodeURIComponent(course.id)}` : "/api/admin/club-courses", {
        method: course ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; version?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      setBaseline(snapshot(draft));
      if (course) {
        if (result.version) setVersion(result.version);
        setSaved(savedMessage());
        router.refresh();
      } else {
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
          <label htmlFor="course-title">Course title</label>
          <input id="course-title" {...fieldErrorProps("course-title-error", errors["course-title"])} maxLength={COURSE_TITLE_MAX} onChange={(event) => edit((current) => ({ ...current, title: event.target.value }), "course-title")} value={draft.title} />
          <FieldError id="course-title-error">{errors["course-title"]}</FieldError>
        </div>
        <div className={styles.timeLimit}>
          <div className={`${styles.field} ${styles.minutes}`}>
            <label htmlFor="course-pass">Pass mark (percent)</label>
            <input id="course-pass" {...fieldErrorProps("course-pass-error", errors["course-pass"])} inputMode="numeric" onChange={(event) => edit((current) => ({ ...current, passPercent: event.target.value }), "course-pass")} value={draft.passPercent} />
            <FieldError id="course-pass-error">{errors["course-pass"]}</FieldError>
          </div>
          <div className={`${styles.field} ${styles.months}`}>
            <label htmlFor="course-months">Valid for months (optional)</label>
            <input id="course-months" {...fieldErrorProps("course-months-error", errors["course-months"])} inputMode="numeric" onChange={(event) => edit((current) => ({ ...current, validMonths: event.target.value }), "course-months")} value={draft.validMonths} />
            <FieldError id="course-months-error">{errors["course-months"]}</FieldError>
          </div>
        </div>

        <section aria-labelledby="course-lessons-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="course-lessons-heading">{`Lessons (${draft.lessons.length})`}</h3>
          <p className={styles.meta}>Plain text. A line starting with ## is a heading, - makes a list, **bold** and _italic_ work, and [words](https://address) makes a link. Nothing can be uploaded.</p>
          {draft.lessons.map((lesson, index) => {
            const number = index + 1;
            const titleId = `lesson-${lesson.key}-title`;
            const bodyId = `lesson-${lesson.key}-body`;
            return (
              <div className={styles.question} key={lesson.key}>
                <h4 className={styles.questionTitle}>{`Lesson ${number}`}</h4>
                <div className={styles.field}>
                  <label htmlFor={titleId}>Lesson title<span className="sr-only">{` for lesson ${number}`}</span></label>
                  <input id={titleId} {...fieldErrorProps(`${titleId}-error`, errors[titleId])} maxLength={LESSON_TITLE_MAX} onChange={(event) => editLesson(lesson.key, { title: event.target.value }, titleId)} value={lesson.title} />
                  <FieldError id={`${titleId}-error`}>{errors[titleId]}</FieldError>
                </div>
                <div className={styles.field}>
                  <label htmlFor={bodyId}>Lesson text<span className="sr-only">{` for lesson ${number}`}</span></label>
                  <textarea className={styles.lessonInput} id={bodyId} {...fieldErrorProps(`${bodyId}-error`, errors[bodyId])} maxLength={LESSON_BODY_MAX} onChange={(event) => editLesson(lesson.key, { body: event.target.value }, bodyId)} value={lesson.body} />
                  <FieldError id={`${bodyId}-error`}>{errors[bodyId]}</FieldError>
                </div>
                {draft.lessons.length > 1 ? (
                  <div className={styles.actions}>
                    <button className="secondary-button" onClick={() => (lesson.title.trim() || lesson.body.trim() ? setRemoving(lesson.key) : removeLesson(lesson.key))} type="button">
                      <Trash2 aria-hidden="true" size={16} /> Remove lesson<span className="sr-only">{` ${number}`}</span>
                    </button>
                  </div>
                ) : null}
              </div>
            );
          })}
          {draft.lessons.length < LESSONS_MAX ? (
            <div className={styles.actions}>
              <button className="secondary-button" id="course-add-lesson" onClick={() => { const key = nextKey(); edit((current) => ({ ...current, lessons: [...current.lessons, { key, title: "", body: "" }] })); setFocusId(`lesson-${key}-title`); }} type="button">
                <Plus aria-hidden="true" size={16} /> Add a lesson
              </button>
            </div>
          ) : <p className={styles.meta}>{`A course can have at most ${LESSONS_MAX} lessons.`}</p>}
        </section>

        <QuizQuestionList
          errors={errors}
          nextKey={nextKey}
          noun="course"
          onChange={(change, clearedId) => edit((current) => ({ ...current, questions: change(current.questions) }), clearedId)}
          onRemoved={clearMessages}
          questions={draft.questions}
          setFocusId={setFocusId}
        />
      </fieldset>
      <div className={styles.actions}>
        <SubmitButton id="course-save" label={course ? "Save course" : "Create draft course"} submitting={busy} submittingLabel="Saving…" />
        <Link className="secondary-button" href={listHref}>Back to courses</Link>
      </div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
      <ConfirmDialog
        confirmLabel="Remove lesson"
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) removeLesson(removing); setRemoving(null); }}
        open={removing !== null}
        title={`Remove lesson ${removingNumber}?`}
      >
        <p>The lesson is taken out of this course. Nothing changes for good until you save.</p>
      </ConfirmDialog>
    </form>
  );
}
