"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FieldError } from "@/components/field-error";
import { FormErrorSummary, useFormErrorSummary } from "@/components/form-error-summary";
import { SubmitButton } from "@/components/submit-button";
import { formatCents } from "@/modules/payments/format-cents";
import { centsToDollarsText, dollarsToCents } from "@/modules/club-ledger/domain";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  MADE_FORM_FEE_MAX_CENTS,
  MADE_FORM_FEE_MIN_CENTS,
  MADE_FORM_MAX_QUESTIONS,
  MADE_FORM_QUESTION_TYPES,
  isMadeFormChoiceType,
  madeFormQuestionTypeLabel,
  type MadeFormInput,
  type MadeFormQuestionType,
} from "@/modules/club-made-forms/domain";
import styles from "./club-made-form.module.css";

/** `prices` holds what a director typed beside each choice, by the choice's text, as dollars (#2100). */
type QuestionDraft = { label: string; type: MadeFormQuestionType; required: boolean; options: string; prices: Record<string, string> };
type Problems = Record<string, string>;

const toDrafts = (initial?: MadeFormInput): QuestionDraft[] =>
  (initial?.questions ?? []).map((question, index) => ({
    label: question.label,
    type: question.type,
    required: question.required,
    options: question.options.join("\n"),
    prices: Object.fromEntries((initial?.fee?.choices ?? []).filter((choice) => choice.question === index + 1).map((choice) => [choice.option, centsToDollarsText(choice.cents)])),
  }));

const optionsOf = (text: string) => text.split("\n").map((option) => option.trim()).filter(Boolean);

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
  const [chargeFee, setChargeFee] = useState(initial?.fee != null);
  const [fixedFee, setFixedFee] = useState(initial?.fee && initial.fee.fixedCents > 0 ? centsToDollarsText(initial.fee.fixedCents) : "");
  const [payerPaysCardFee, setPayerPaysCardFee] = useState(initial?.fee?.payerPaysCardFee ?? true);
  const [saving, setSaving] = useState(false);
  const [problems, setProblems] = useState<Problems>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const goToSend = useRef(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const saved = JSON.stringify({
    name: initial?.name ?? "",
    note: initial?.note ?? "",
    questions: toDrafts(initial),
    chargeFee: initial?.fee != null,
    fixedFee: initial?.fee && initial.fee.fixedCents > 0 ? centsToDollarsText(initial.fee.fixedCents) : "",
    payerPaysCardFee: initial?.fee?.payerPaysCardFee ?? true,
  });
  const dirty = !done && JSON.stringify({ name, note, questions, chargeFee, fixedFee, payerPaysCardFee }) !== saved;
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
    // The fee, in cents, from what was typed. The server checks every number again; this only turns dollars into cents.
    let fee: { fixedCents: number; choices: Array<{ question: number; option: string; cents: number }>; payerPaysCardFee: boolean } | null = null;
    if (!sample && chargeFee) {
      const fixedCents = fixedFee.trim() === "" ? 0 : dollarsToCents(fixedFee);
      const priced = questions.flatMap((question, index) => (isMadeFormChoiceType(question.type)
        ? optionsOf(question.options).flatMap((option) => (question.prices[option]?.trim() ? [{ question: index + 1, option, text: question.prices[option] }] : []))
        : []));
      const choices = priced.map((entry) => ({ question: entry.question, option: entry.option, cents: dollarsToCents(entry.text) }));
      const bad = fixedCents === null ? "fixed" : choices.some((choice) => choice.cents === null) ? "choice" : null;
      if (bad || (fixedCents ?? 0) + choices.length === 0 || ((fixedCents ?? 0) > 0 && (fixedCents ?? 0) < MADE_FORM_FEE_MIN_CENTS)) {
        const message = bad ? "Enter amounts like 15.00." : (fixedCents ?? 0) > 0 ? "The fixed amount must be at least $1.00." : "Enter a fixed amount or a price on a choice, or turn the fee off.";
        setProblems({ fee: message });
        showSummary([{ targetId: fieldId("fee"), message }]);
        setSaving(false);
        return;
      }
      fee = { fixedCents: fixedCents ?? 0, choices: choices.map((choice) => ({ ...choice, cents: choice.cents as number })), payerPaysCardFee };
    }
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
            options: isMadeFormChoiceType(question.type) ? optionsOf(question.options) : [],
          })),
          ...(sample ? {} : { fee }),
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
                {!sample && chargeFee && isMadeFormChoiceType(question.type) && optionsOf(question.options).length > 0 && (
                  <fieldset className={styles.prices}>
                    <legend>Price for each choice (optional)</legend>
                    {optionsOf(question.options).map((option, optionIndex) => (
                      <label className={styles.priceRow} key={`${optionIndex}-${option}`}>
                        <span translate="no">{option}</span>
                        <input
                          aria-label={`Price for ${option}, question ${index + 1}`}
                          inputMode="decimal"
                          onChange={(event) => setQuestion(index, { prices: { ...question.prices, [option]: event.target.value } })}
                          placeholder="No charge"
                          type="text"
                          value={question.prices[option] ?? ""}
                        />
                      </label>
                    ))}
                  </fieldset>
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
          <button className="secondary-button" onClick={() => setQuestions((current) => [...current, { label: "", type: "SHORT_TEXT", required: false, options: "", prices: {} }])} type="button">
            <Plus aria-hidden="true" size={14} /> Add a question
          </button>
        </div>
      )}

      {!sample && (
        <>
          <h2 id="made-form-fee-heading">Fee (optional)</h2>
          <label className="checkbox-label">
            <input checked={chargeFee} onChange={(event) => setChargeFee(event.target.checked)} type="checkbox" />
            Charge a fee on this form
          </label>
          {chargeFee && (
            <div className={styles.fee}>
              <p className={`field-help ${styles.help}`}>
                Set one fixed amount, a price on a choice (a camp-out $25, a shirt $12), or both. Prices go on Pick one or Pick several choices, so use Pick one for a yes or no question that costs money. The total is worked out on the server from the answers. The money goes to your club&apos;s own connected payment account: if your club has no approved card connection, families see the cost and you tick Paid yourself.
              </p>
              <label>Fixed amount (optional)
                <input aria-describedby={problems.fee ? errorId("fee") : undefined} aria-invalid={problems.fee ? true : undefined} id={fieldId("fee")} inputMode="decimal" onChange={(event) => setFixedFee(event.target.value)} placeholder="For example 15.00" type="text" value={fixedFee} />
                <small className="field-help">At least {formatCents(MADE_FORM_FEE_MIN_CENTS)} and at most {formatCents(MADE_FORM_FEE_MAX_CENTS)} in all. Prices on choices are entered under each pick question above.</small>
              </label>
              <FieldError id={errorId("fee")}>{problems.fee}</FieldError>
              <label className="checkbox-label">
                <input checked={payerPaysCardFee} onChange={(event) => setPayerPaysCardFee(event.target.checked)} type="checkbox" />
                The family pays the card fee. Your club receives the full price; the family sees the fee added before they pay.
              </label>
            </div>
          )}
        </>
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
