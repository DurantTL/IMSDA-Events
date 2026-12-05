"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FieldError } from "@/components/field-error";
import { FormErrorSummary, useFormErrorSummary } from "@/components/form-error-summary";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  MADE_FORM_MAX_QUESTIONS,
  MADE_FORM_QUESTION_TYPES,
  isMadeFormChoiceType,
  madeFormQuestionTypeLabel,
  type MadeFormInput,
  type MadeFormQuestionType,
} from "@/modules/club-made-forms/domain";
import styles from "./club-made-form.module.css";

type QuestionDraft = { label: string; type: MadeFormQuestionType; required: boolean; options: string };
type Problems = Record<string, string>;

const toDrafts = (initial?: MadeFormInput): QuestionDraft[] =>
  (initial?.questions ?? []).map((question) => ({ label: question.label, type: question.type, required: question.required, options: question.options.join("\n") }));

const fieldId = (key: string) => `made-form-${key}`;
const errorId = (key: string) => `made-form-${key}-error`;

/**
 * A director's club-made form (#2098): a name, a note to families and a list of questions to add, edit, move and remove.
 * Birth-date, medical, insurance and ID-number questions are refused by the server; its message lands beside the
 * question. New forms and drafts only: a form that has been sent is locked.
 */
export function ClubMadeFormBuilder({ organizationId, formsHref, formId, initial, sample }: {
  organizationId: string;
  formsHref: string;
  formId?: string;
  initial?: MadeFormInput;
  /** Sample mode (#2099): a system administrator edits a conference sample with the same builder and the same rules. */
  sample?: { apiBase: string; doneHref: string };
}) {
  const router = useRouter();
  const [name, setName] = useState(initial?.name ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [questions, setQuestions] = useState<QuestionDraft[]>(toDrafts(initial));
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const goToSend = useRef(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const saved = JSON.stringify({ name: initial?.name ?? "", note: initial?.note ?? "", questions: toDrafts(initial) });
  const dirty = !done && JSON.stringify({ name, note, questions }) !== saved;
  const allowNavigation = useUnsavedChangesGuard(dirty, "You have not saved this form yet. Leave this page and discard your changes?");

  const setQuestion = (index: number, patch: Partial<QuestionDraft>) => setQuestions((current) => current.map((question, at) => (at === index ? { ...question, ...patch } : question)));
  const move = (index: number, by: -1 | 1) => setQuestions((current) => {
    const next = [...current];
    const [item] = next.splice(index, 1);
    next.splice(index + by, 0, item);
    return next;
  });

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setProblems({});
    clearSummary();
    const base = sample ? sample.apiBase : `/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/made`;
    try {
      const response = await fetch(formId ? `${base}/${encodeURIComponent(formId)}` : base, {
        method: formId ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          note,
          questions: questions.map((question) => ({
            label: question.label,
            type: question.type,
            required: question.required,
            options: isMadeFormChoiceType(question.type) ? question.options.split("\n").map((option) => option.trim()).filter(Boolean) : [],
          })),
        }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; issues?: Array<{ key: string; message: string }>; form?: { id: string } };
      if (!response.ok || !result.form) {
        const issues = result.issues ?? [];
        if (issues.length > 0) {
          setProblems(Object.fromEntries(issues.map((issue) => [issue.key, issue.message])));
          showSummary(issues.map((issue) => ({ targetId: fieldId(issue.key.replace(":", "-")), message: issue.message })));
        } else {
          setError(result.message ?? "The form could not be saved.");
        }
        return;
      }
      setDone(true);
      allowNavigation();
      router.push(sample ? sample.doneHref : `${formsHref}/made/${encodeURIComponent(result.form.id)}${goToSend.current ? "#made-form-send-heading" : ""}`);
    } catch {
      setError("The form could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="public-manage-card form-stack" noValidate onSubmit={save}>
      {summaryItems.length > 0 && <FormErrorSummary action="saving" items={summaryItems} ref={summaryRef} />}
      <h2>Form details</h2>
      <label>Form name
        <input aria-describedby={problems.name ? errorId("name") : undefined} aria-invalid={problems.name ? true : undefined} id={fieldId("name")} maxLength={80} onChange={(event) => setName(event.target.value)} required value={name} />
        <FieldError id={errorId("name")}>{problems.name}</FieldError>
      </label>
      <label>Note to families
        <textarea className={styles.textarea} id={fieldId("note")} maxLength={500} onChange={(event) => setNote(event.target.value)} value={note} />
        <small className="field-help">Parents see this above the questions. A cost note works here, for example &ldquo;Camp-out fee: $15, bring it to the next meeting.&rdquo;</small>
        <FieldError id={errorId("note")}>{problems.note}</FieldError>
      </label>

      <h2 id="made-form-questions" tabIndex={-1}>Questions</h2>
      <p className={`field-help ${styles.help}`}>
        Up to {MADE_FORM_MAX_QUESTIONS} questions. Questions can&apos;t ask for birth dates or ages, medical, allergy, medicine or diet details, or insurance, social security, ID or card numbers: the conference&apos;s health forms and the roster already cover those.
      </p>
      <FieldError id={errorId("questions")}>{problems.questions}</FieldError>
      <ol className={styles.questions}>
        {questions.map((question, index) => {
          const key = `question:${index + 1}`;
          const id = fieldId(`question-${index + 1}`);
          return (
            <li key={index}>
              <fieldset className={styles.question}>
                <legend className={styles.questionHeading}>Question {index + 1}</legend>
                <label>Question
                  <input aria-describedby={problems[key] ? errorId(`question-${index + 1}`) : undefined} aria-invalid={problems[key] ? true : undefined} id={id} maxLength={120} onChange={(event) => setQuestion(index, { label: event.target.value })} required value={question.label} />
                  <FieldError id={errorId(`question-${index + 1}`)}>{problems[key]}</FieldError>
                </label>
                <div className={styles.questionRow}>
                  <label>Answer type
                    <select onChange={(event) => setQuestion(index, { type: event.target.value as MadeFormQuestionType })} value={question.type}>
                      {MADE_FORM_QUESTION_TYPES.map((type) => <option key={type} value={type}>{madeFormQuestionTypeLabel[type]}</option>)}
                    </select>
                  </label>
                  <label className="checkbox-label">
                    <input checked={question.required} onChange={(event) => setQuestion(index, { required: event.target.checked })} type="checkbox" />
                    Parent must answer
                  </label>
                </div>
                {isMadeFormChoiceType(question.type) && (
                  <label>Choices, one per line (2 to 12)
                    <textarea className={styles.textarea} onChange={(event) => setQuestion(index, { options: event.target.value })} value={question.options} />
                  </label>
                )}
                <div className={styles.questionTools}>
                  <button className="secondary-button" disabled={index === 0} onClick={() => move(index, -1)} type="button">
                    <ArrowUp aria-hidden="true" size={14} /> Move up<span className="sr-only"> question {index + 1}</span>
                  </button>
                  <button className="secondary-button" disabled={index === questions.length - 1} onClick={() => move(index, 1)} type="button">
                    <ArrowDown aria-hidden="true" size={14} /> Move down<span className="sr-only"> question {index + 1}</span>
                  </button>
                  <button className="text-button" onClick={() => setQuestions((current) => current.filter((_, at) => at !== index))} type="button">
                    <Trash2 aria-hidden="true" size={14} /> Remove question {index + 1}
                  </button>
                </div>
              </fieldset>
            </li>
          );
        })}
      </ol>
      {questions.length < MADE_FORM_MAX_QUESTIONS && (
        <div>
          <button className="secondary-button" onClick={() => setQuestions((current) => [...current, { label: "", type: "SHORT_TEXT", required: false, options: "" }])} type="button">
            <Plus aria-hidden="true" size={14} /> Add a question
          </button>
        </div>
      )}

      {error && <div className="inline-notice error" role="alert">{error}</div>}
      <div className="intro-actions">
        {sample ? (
          <SubmitButton className="primary-button" label="Save sample" submitting={saving} submittingLabel="Saving…" />
        ) : (
          <>
            <SubmitButton className="secondary-button" label="Save draft" onClick={() => { goToSend.current = false; }} submitting={saving} submittingLabel="Saving…" />
            <SubmitButton className="primary-button" label="Save and choose families" onClick={() => { goToSend.current = true; }} submitting={saving} submittingLabel="Saving…" />
          </>
        )}
      </div>
    </form>
  );
}
