"use client";

import type { QuizAnswer } from "@/modules/club-quizzes/domain";
import styles from "./club-quizzes.module.css";

/** The questions of a quiz being taken (#1702), one radio group each: the same for a practice run and a shared link. */
export function ClubQuizQuestions({ questions, answers, disabled, onPick }: {
  questions: ReadonlyArray<{ prompt: string; choices: string[] }>;
  answers: readonly QuizAnswer[];
  disabled: boolean;
  onPick: (question: number, choice: number) => void;
}) {
  return (
    <>
      {questions.map((question, index) => (
        <fieldset className={`${styles.question} ${styles.answerList}`} disabled={disabled} key={`${index}-${question.prompt}`}>
          <legend>{`${index + 1}. ${question.prompt}`}</legend>
          {question.choices.map((choice, choiceIndex) => (
            <label className={styles.answer} key={choiceIndex}>
              <input
                checked={answers[index] === choiceIndex}
                id={`answer-${index}-${choiceIndex}`}
                name={`answer-${index}`}
                onChange={() => onPick(index, choiceIndex)}
                type="radio"
                value={choiceIndex}
              />
              <span>{choice}</span>
            </label>
          ))}
        </fieldset>
      ))}
    </>
  );
}
