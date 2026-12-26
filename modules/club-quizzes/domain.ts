/**
 * Optional club quizzes (#1702), pure. A club switches quizzes on in Club settings (feature `club-quizzes`, off by
 * default); the club's director and deputy then write multiple-choice quizzes with an optional time limit, practice them,
 * and send one-try links to a roster member or unit (`share.ts`). The conference can publish quizzes too
 * (`conference.ts`). A practice run is never saved; a link's score is. Nothing counts toward a Pathfinder Bible
 * Experience (PBE) result or any other result. The questions are the writer's own words; nothing here ships quiz text.
 */

import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

export const CLUB_QUIZZES_FEATURE_KEY = "club-quizzes" as const;
export const CLUB_QUIZZES_PATH = "quizzes";

export const QUIZ_TITLE_MAX = 80;
export const QUIZ_PROMPT_MAX = 500;
export const QUIZ_CHOICE_MAX = 200;
export const QUIZ_CHOICES_MIN = 2;
export const QUIZ_CHOICES_MAX = 6;
export const QUIZ_QUESTIONS_MIN = 1;
export const QUIZ_QUESTIONS_MAX = 100;
export const QUIZ_TIME_LIMIT_MIN = 1;
export const QUIZ_TIME_LIMIT_MAX = 180;
export const QUIZZES_PER_CLUB_MAX = 50;

/** Who may write and practice quizzes: the club's director and deputy, the same people who edit the club profile. */
export function canManageClubQuizzes(capabilities: Pick<ClubCapabilities, "editProfile">): boolean {
  return capabilities.editProfile;
}

/** Collapses runs of spaces and line breaks and trims, for a title or a choice. */
export function normalizeQuizText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Like `normalizeQuizText` but keeps line breaks (for a question): spaces and tabs collapse, and at most one blank line is left. */
export function normalizeQuizPrompt(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export const quizPlural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** "12 minutes", "1 minute", or "No time limit". */
export function timeLimitLabel(minutes: number | null): string {
  return minutes === null ? "No time limit" : quizPlural(minutes, "minute");
}

/** A practice answer for one question: the index of the choice picked, or null when it was left blank. */
export type QuizAnswer = number | null;

export type QuizQuestionResult = { chosenIndex: QuizAnswer; correctIndex: number; correct: boolean };
export type QuizScore = { correct: number; total: number; percent: number; results: QuizQuestionResult[] };

/**
 * Scores a practice run from the questions' stored answers. A blank answer is wrong. The percent is rounded to a whole
 * number. Returns null when the answers don't line up with the questions (a different count, or a pick that is not one
 * of the question's choices), so a made-up request is refused rather than scored.
 */
export function scoreQuiz(questions: ReadonlyArray<{ choiceCount: number; correctIndex: number }>, answers: readonly QuizAnswer[]): QuizScore | null {
  if (questions.length === 0 || answers.length !== questions.length) return null;
  const results: QuizQuestionResult[] = [];
  for (const [index, question] of questions.entries()) {
    const chosen = answers[index] ?? null;
    if (chosen !== null && (!Number.isInteger(chosen) || chosen < 0 || chosen >= question.choiceCount)) return null;
    results.push({ chosenIndex: chosen, correctIndex: question.correctIndex, correct: chosen === question.correctIndex });
  }
  const correct = results.filter((result) => result.correct).length;
  return { correct, total: results.length, percent: Math.round((correct / results.length) * 100), results };
}

/** Whole seconds left on a timed practice run, never below zero. */
export function secondsLeft(timeLimitMinutes: number, startedAtMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil(timeLimitMinutes * 60 - (nowMs - startedAtMs) / 1000));
}

/** "4:05" for 245 seconds. */
export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** Words for a request that could not be made at all (offline, server unreachable), instead of the browser's own "Failed to fetch". */
export function friendlyRequestError(caught: unknown, fallback: string): string {
  if (caught instanceof TypeError) return "Couldn't reach the server. Check your connection and try again.";
  return caught instanceof Error ? caught.message : fallback;
}
