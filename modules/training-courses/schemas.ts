import { z } from "zod";
import { QUIZ_CHOICES_MAX, QUIZ_QUESTIONS_MAX, QUIZ_QUESTIONS_MIN, normalizeQuizText } from "@/modules/club-quizzes/domain";
import { quizQuestionSchema } from "@/modules/club-quizzes/schemas";
import {
  COURSE_TITLE_MAX,
  LESSONS_MAX,
  LESSONS_MIN,
  LESSON_BODY_MAX,
  LESSON_TITLE_MAX,
  PASS_PERCENT_MAX,
  PASS_PERCENT_MIN,
  VALID_MONTHS_MAX,
  VALID_MONTHS_MIN,
} from "@/modules/training-courses/domain";

const noControl = (value: string) => !/[\u0000-\u001f\u007f]/.test(value);
const noControlExceptNewline = (value: string) => !/[\u0000-\u0009\u000b-\u001f\u007f]/.test(value);

const line = (max: number, missing: string, what: string) => z.string()
  .transform(normalizeQuizText)
  .pipe(z.string().min(1, missing).max(max, `${what} can be at most ${max} characters.`).refine(noControl, `${what} can't hold control characters.`));

const lesson = z.object({
  title: line(LESSON_TITLE_MAX, "Enter a lesson title.", "A lesson title"),
  body: z.string()
    .transform((value) => value.replace(/\r\n?/g, "\n").replace(/\t/g, " ").trim())
    .pipe(z.string().min(1, "Enter the lesson text.").max(LESSON_BODY_MAX, `A lesson can be at most ${LESSON_BODY_MAX} characters.`).refine(noControlExceptNewline, "A lesson can't hold control characters.")),
}).strict();

const whole = (min: number, max: number, message: string) => z.number({ error: message }).int(message).min(min, message).max(max, message);

const courseShape = {
  title: line(COURSE_TITLE_MAX, "Enter a title.", "The title"),
  passPercent: whole(PASS_PERCENT_MIN, PASS_PERCENT_MAX, `Enter a pass mark from ${PASS_PERCENT_MIN} to ${PASS_PERCENT_MAX} percent.`),
  validMonths: whole(VALID_MONTHS_MIN, VALID_MONTHS_MAX, `Enter a whole number of months from ${VALID_MONTHS_MIN} to ${VALID_MONTHS_MAX}.`).nullable(),
  lessons: z.array(lesson).min(LESSONS_MIN, "Add at least one lesson.").max(LESSONS_MAX, `A course can have at most ${LESSONS_MAX} lessons.`),
  questions: z.array(quizQuestionSchema).min(QUIZ_QUESTIONS_MIN, "Add at least one question.").max(QUIZ_QUESTIONS_MAX, `A course quiz can have at most ${QUIZ_QUESTIONS_MAX} questions.`),
};

/** The version a page was loaded at (the course's last-changed time). */
const version = z.string().max(40).refine((value) => !Number.isNaN(new Date(value).getTime()), "Reload the page and try again.");

export const courseSaveSchema = z.object(courseShape).strict();
export const courseReplaceSchema = z.object({ ...courseShape, version }).strict();
export const coursePublishSchema = z.object({ published: z.boolean() }).strict();
export const courseLinkSchema = z.object({ rosterMemberId: z.string().min(1).max(64) }).strict();

/** A request from the public link: open a lesson, take the quiz, or send its answers. */
export const publicCourseSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("lesson"), position: z.number().int().min(0).max(LESSONS_MAX - 1) }).strict(),
  z.object({ action: z.literal("quiz") }).strict(),
  z.object({ action: z.literal("submit"), answers: z.array(z.number().int().min(0).max(QUIZ_CHOICES_MAX - 1).nullable()).min(QUIZ_QUESTIONS_MIN).max(QUIZ_QUESTIONS_MAX), version }).strict(),
]);

export type CourseSaveInput = z.infer<typeof courseSaveSchema>;
export type CourseReplaceInput = z.infer<typeof courseReplaceSchema>;
