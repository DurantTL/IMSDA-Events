"use client";

import { useState, type Dispatch } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import {
  QUIZ_CHOICES_MAX,
  QUIZ_CHOICES_MIN,
  QUIZ_CHOICE_MAX,
  QUIZ_PROMPT_MAX,
  QUIZ_QUESTIONS_MAX,
  normalizeQuizText,
} from "@/modules/club-quizzes/domain";
import styles from "./club-quizzes.module.css";

/**
 * The multiple-choice questions of an editor (#1702), shared by club quizzes and training courses (#493): each question
 * has two to six choices and one marked right. The page around it owns the draft, the save and the focus after a change.
 */

type ChoiceDraft = { key: string; text: string };
export type QuestionDraft = { key: string; prompt: string; choices: ChoiceDraft[]; correct: number | null };

export const blankQuestionDraft = (key: string): QuestionDraft => ({ key, prompt: "", choices: Array.from({ length: 4 }, (_, index) => ({ key: `${key}c${index}`, text: "" })), correct: null });

/** Drafts for saved questions, keyed by place so the server and the browser render the same ids. */
export const questionDrafts = (questions: ReadonlyArray<{ prompt: string; choices: string[]; correctIndex: number }>): QuestionDraft[] =>
  questions.map((question, index) => ({
    key: `q${index}`, prompt: question.prompt, correct: question.correctIndex, choices: question.choices.map((text, choiceIndex) => ({ key: `q${index}c${choiceIndex}`, text })),
  }));

/** What makes two sets of drafts the same, without the keys that only identify rows on screen. */
export const questionSnapshot = (questions: readonly QuestionDraft[]) =>
  questions.map((question) => ({ prompt: question.prompt, choices: question.choices.map((choice) => choice.text), correct: question.correct }));

export const questionBody = (questions: readonly QuestionDraft[]) =>
  questions.map((question) => ({ prompt: question.prompt, choices: question.choices.map((choice) => choice.text), correctIndex: question.correct }));

/** What is wrong with the questions, by the field's id. */
export function questionProblems(questions: readonly QuestionDraft[]): Record<string, string> {
  const found: Record<string, string> = {};
  if (questions.length === 0) found["quiz-questions"] = "Add at least one question.";
  for (const question of questions) {
    if (!question.prompt.trim()) found[`q-${question.key}-prompt`] = "Enter the question.";
    for (const choice of question.choices) {
      if (!normalizeQuizText(choice.text)) found[`q-${question.key}-choice-${choice.key}`] = "Enter the choice, or remove it.";
    }
    if (question.correct === null) found[`q-${question.key}-correct`] = "Mark the right answer.";
  }
  return found;
}

/** The name the error summary gives one of those ids. */
export function questionFieldLabel(questions: readonly QuestionDraft[], id: string): string {
  if (id === "quiz-questions") return "Questions";
  const index = questions.findIndex((question) => id.startsWith(`q-${question.key}-`));
  const question = questions[index];
  const number = index + 1;
  if (id.endsWith("-prompt")) return `Question ${number}`;
  if (id.endsWith("-correct")) return `Question ${number}, right answer`;
  const choiceIndex = question ? question.choices.findIndex((choice) => id.endsWith(`-choice-${choice.key}`)) : -1;
  return `Question ${number}, choice ${choiceIndex + 1}`;
}

export function QuizQuestionList({ questions, errors, noun, nextKey, onChange, onRemoved, setFocusId }: {
  questions: QuestionDraft[];
  errors: Record<string, string>;
  /** "quiz" or "course", for the words. */
  noun: string;
  nextKey: () => string;
  onChange: (change: (questions: QuestionDraft[]) => QuestionDraft[], clearedId?: string) => void;
  /** After a row is removed the numbers in every message are out of date. */
  onRemoved: () => void;
  setFocusId: Dispatch<string>;
}) {
  const [removing, setRemoving] = useState<string | null>(null);
  const editQuestion = (key: string, change: (question: QuestionDraft) => QuestionDraft, clearedId?: string) =>
    onChange((current) => current.map((question) => (question.key === key ? change(question) : question)), clearedId);

  function removeChoice(question: QuestionDraft, choiceIndex: number) {
    const neighbor = question.choices[choiceIndex + 1] ?? question.choices[choiceIndex - 1];
    editQuestion(question.key, (current) => ({
      ...current,
      choices: current.choices.filter((_, index) => index !== choiceIndex),
      // The right answer follows its choice; removing it unmarks the answer.
      correct: current.correct === null ? null : current.correct === choiceIndex ? null : current.correct > choiceIndex ? current.correct - 1 : current.correct,
    }));
    onRemoved();
    setFocusId(neighbor ? `q-${question.key}-choice-${neighbor.key}` : `q-${question.key}-prompt`);
  }

  function removeQuestion(key: string) {
    const index = questions.findIndex((entry) => entry.key === key);
    const neighbor = questions[index + 1] ?? questions[index - 1];
    onChange((current) => current.filter((entry) => entry.key !== key));
    onRemoved();
    setFocusId(neighbor ? `q-${neighbor.key}-prompt` : "quiz-add-question");
  }

  const hasContent = (question: QuestionDraft) => question.prompt.trim() !== "" || question.choices.some((choice) => choice.text.trim() !== "");
  const removingNumber = removing === null ? 0 : questions.findIndex((entry) => entry.key === removing) + 1;

  return (
    <>
      <section aria-labelledby="quiz-questions-heading" className={styles.section} id="quiz-questions">
        <h3 className={styles.sectionTitle} id="quiz-questions-heading">{`Questions (${questions.length})`}</h3>
        <FieldError id="quiz-questions-error">{errors["quiz-questions"]}</FieldError>
        {questions.map((question, index) => {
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
                {questions.length > 1 ? (
                  <button className="secondary-button" onClick={() => (hasContent(question) ? setRemoving(question.key) : removeQuestion(question.key))} type="button">
                    <Trash2 aria-hidden="true" size={16} /> Remove question<span className="sr-only">{` ${number}`}</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
        {questions.length < QUIZ_QUESTIONS_MAX ? (
          <div className={styles.actions}>
            <button className="secondary-button" id="quiz-add-question" onClick={() => { const added = blankQuestionDraft(nextKey()); onChange((current) => [...current, added]); setFocusId(`q-${added.key}-prompt`); }} type="button">
              <Plus aria-hidden="true" size={16} /> Add a question
            </button>
          </div>
        ) : <p className={styles.meta}>{`A ${noun} can have at most ${QUIZ_QUESTIONS_MAX} questions.`}</p>}
      </section>
      <ConfirmDialog
        confirmLabel="Remove question"
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => { if (removing) removeQuestion(removing); setRemoving(null); }}
        open={removing !== null}
        title={`Remove question ${removingNumber}?`}
      >
        <p>{`The question and its choices are taken out of this ${noun}. Nothing changes for good until you save.`}</p>
      </ConfirmDialog>
    </>
  );
}
