import { z } from "zod";
import {
  QUIZ_CHOICES_MAX,
  QUIZ_CHOICES_MIN,
  QUIZ_CHOICE_MAX,
  QUIZ_PROMPT_MAX,
  QUIZ_QUESTIONS_MAX,
  QUIZ_QUESTIONS_MIN,
  QUIZ_TIME_LIMIT_MAX,
  QUIZ_TIME_LIMIT_MIN,
  QUIZ_TITLE_MAX,
  normalizeQuizPrompt,
  normalizeQuizText,
} from "@/modules/club-quizzes/domain";

const noControl = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const noControlExceptNewline = (value: string) => !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(value);

const title = z.string()
  .transform(normalizeQuizText)
  .pipe(z.string().min(1, "Enter a title.").max(QUIZ_TITLE_MAX, `The title can be at most ${QUIZ_TITLE_MAX} characters.`).refine(noControl, "The title can't hold control characters."));

const prompt = z.string()
  .transform(normalizeQuizPrompt)
  .pipe(z.string().min(1, "Enter the question.").max(QUIZ_PROMPT_MAX, `A question can be at most ${QUIZ_PROMPT_MAX} characters.`).refine(noControlExceptNewline, "A question can't hold control characters."));

const choice = z.string()
  .transform(normalizeQuizText)
  .pipe(z.string().min(1, "Enter the choice.").max(QUIZ_CHOICE_MAX, `A choice can be at most ${QUIZ_CHOICE_MAX} characters.`).refine(noControl, "A choice can't hold control characters."));

/** One multiple-choice question, also the final quiz of a training course (#493). */
export const quizQuestionSchema = z.object({
  prompt,
  choices: z.array(choice).min(QUIZ_CHOICES_MIN, `Give at least ${QUIZ_CHOICES_MIN} choices.`).max(QUIZ_CHOICES_MAX, `Give at most ${QUIZ_CHOICES_MAX} choices.`),
  correctIndex: z.number({ error: "Mark the right answer." }).int("Mark the right answer.").min(0, "Mark the right answer."),
}).strict().refine((value) => value.correctIndex < value.choices.length, { message: "Mark the right answer.", path: ["correctIndex"] });

const quizShape = {
  title,
  timeLimitMinutes: z.number({ error: "Enter a whole number of minutes." }).int("Enter a whole number of minutes.")
    .min(QUIZ_TIME_LIMIT_MIN, `Enter at least ${QUIZ_TIME_LIMIT_MIN} minute.`).max(QUIZ_TIME_LIMIT_MAX, `Enter at most ${QUIZ_TIME_LIMIT_MAX} minutes.`).nullable(),
  questions: z.array(quizQuestionSchema).min(QUIZ_QUESTIONS_MIN, "Add at least one question.").max(QUIZ_QUESTIONS_MAX, `A quiz can have at most ${QUIZ_QUESTIONS_MAX} questions.`),
};

/** The version a page was loaded at (the quiz's last-changed time), so a stale save or practice run is caught. */
const version = z.string().max(40).refine((value) => !Number.isNaN(new Date(value).getTime()), "Reload the page and try again.");

/** A new quiz, saved in one go. */
export const clubQuizSaveSchema = z.object(quizShape).strict();

/** The replacement for an existing quiz: the same, plus the version the editor loaded. */
export const clubQuizReplaceSchema = z.object({ ...quizShape, version }).strict();

/** A practice run's answers: one per question, in order, each a choice index or null for left blank, and the version the run started on. */
export const clubQuizPracticeSchema = z.object({
  answers: z.array(z.number().int().min(0).max(QUIZ_CHOICES_MAX - 1).nullable()).min(QUIZ_QUESTIONS_MIN).max(QUIZ_QUESTIONS_MAX),
  version,
}).strict();

/** A share link is for exactly one roster member or one unit. */
export const clubQuizShareSchema = z.union([
  z.object({ rosterMemberId: z.string().min(1).max(64) }).strict(),
  z.object({ unitId: z.string().min(1).max(64) }).strict(),
], { error: "Choose who the link is for." });

export const clubQuizPublishSchema = z.object({ published: z.boolean() }).strict();

/** A request from the public link: start the attempt, or send its answers. */
export const publicQuizSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("submit"), answers: z.array(z.number().int().min(0).max(QUIZ_CHOICES_MAX - 1).nullable()).min(QUIZ_QUESTIONS_MIN).max(QUIZ_QUESTIONS_MAX) }).strict(),
]);

export type ClubQuizSaveInput = z.infer<typeof clubQuizSaveSchema>;
export type ClubQuizReplaceInput = z.infer<typeof clubQuizReplaceSchema>;
export type ClubQuizPracticeInput = z.infer<typeof clubQuizPracticeSchema>;
