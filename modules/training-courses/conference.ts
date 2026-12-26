import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { parseChoices } from "@/modules/club-quizzes/repository";
import { COURSES_MAX } from "@/modules/training-courses/domain";
import { CourseError } from "@/modules/training-courses/errors";
import type { CourseReplaceInput, CourseSaveInput } from "@/modules/training-courses/schemas";

/**
 * The conference's training courses (#493). System administrators and Clubs Administrators write and publish them (the
 * callers check that); once published, every club with courses on can give them out. Nothing here reads a club's links,
 * progress or completions. Audited with ids and counts only.
 */

export type CourseSummary = { id: string; title: string; passPercent: number; validMonths: number | null; lessonCount: number; questionCount: number; published: boolean };

export type CourseEdit = {
  id: string;
  version: string;
  title: string;
  passPercent: number;
  validMonths: number | null;
  lessons: Array<{ title: string; body: string }>;
  questions: Array<{ prompt: string; choices: string[]; correctIndex: number }>;
};

const notFound = () => new CourseError("COURSE_NOT_FOUND", "That course could not be found.");

const record = (userId: string, action: string, courseId: string, summary: string, metadata: Record<string, number> = {}) =>
  ({ actorUserId: userId, action, entityType: "TrainingCourse", entityId: courseId, summary, metadata });

const lessonRows = (courseId: string, input: CourseSaveInput) => input.lessons.map((entry, position) => ({ courseId, position, title: entry.title, body: entry.body }));
const questionRows = (courseId: string, input: CourseSaveInput) => input.questions.map((entry, position) => ({ courseId, position, prompt: entry.prompt, choices: entry.choices, correctIndex: entry.correctIndex }));
const counts = (input: CourseSaveInput) => ({ lessonCount: input.lessons.length, questionCount: input.questions.length });

export async function listCourses(): Promise<CourseSummary[]> {
  const rows = await getPrisma().trainingCourse.findMany({
    select: { id: true, title: true, passPercent: true, validMonths: true, publishedAt: true, _count: { select: { lessons: true, questions: true } } },
  });
  return rows
    .map((row) => ({ id: row.id, title: row.title, passPercent: row.passPercent, validMonths: row.validMonths, lessonCount: row._count.lessons, questionCount: row._count.questions, published: row.publishedAt !== null }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export async function loadCourseForEdit(courseId: string): Promise<CourseEdit | null> {
  const course = await getPrisma().trainingCourse.findUnique({
    where: { id: courseId },
    select: {
      id: true, updatedAt: true, title: true, passPercent: true, validMonths: true,
      lessons: { orderBy: { position: "asc" }, select: { title: true, body: true } },
      questions: { orderBy: { position: "asc" }, select: { prompt: true, choices: true, correctIndex: true } },
    },
  });
  if (!course) return null;
  const { updatedAt, questions, ...rest } = course;
  return { ...rest, version: updatedAt.toISOString(), questions: questions.map((entry) => ({ prompt: entry.prompt, choices: parseChoices(entry.choices), correctIndex: entry.correctIndex })) };
}

/** A new course starts as a draft. */
export async function createCourse(input: CourseSaveInput, userId: string): Promise<{ id: string }> {
  return getPrisma().$transaction(async (tx) => {
    if ((await tx.trainingCourse.count()) >= COURSES_MAX) {
      throw new CourseError("LIMIT_REACHED", `The conference can keep at most ${COURSES_MAX} courses. Delete one first.`);
    }
    const created = await tx.trainingCourse.create({ data: { title: input.title, passPercent: input.passPercent, validMonths: input.validMonths, createdByUserId: userId }, select: { id: true } });
    await tx.trainingCourseLesson.createMany({ data: lessonRows(created.id, input) });
    await tx.trainingCourseQuestion.createMany({ data: questionRows(created.id, input) });
    await writeAuditLog(record(userId, "TRAINING_COURSE_CREATED", created.id, "Wrote a training course.", counts(input)), tx);
    return created;
  });
}

export async function replaceCourse(courseId: string, input: CourseReplaceInput, userId: string): Promise<{ version: string }> {
  const { version, ...fields } = input;
  return getPrisma().$transaction(async (tx) => {
    const locked = await tx.trainingCourse.updateMany({
      where: { id: courseId, updatedAt: new Date(version) },
      data: { title: fields.title, passPercent: fields.passPercent, validMonths: fields.validMonths },
    });
    if (locked.count === 0) {
      if (!(await tx.trainingCourse.findUnique({ where: { id: courseId }, select: { id: true } }))) throw notFound();
      throw new CourseError("CONFLICT", "Someone else changed this course. Reload the page to see their changes, then make yours again.");
    }
    await tx.trainingCourseLesson.deleteMany({ where: { courseId } });
    await tx.trainingCourseQuestion.deleteMany({ where: { courseId } });
    await tx.trainingCourseLesson.createMany({ data: lessonRows(courseId, fields) });
    await tx.trainingCourseQuestion.createMany({ data: questionRows(courseId, fields) });
    await writeAuditLog(record(userId, "TRAINING_COURSE_UPDATED", courseId, "Changed a training course.", counts(fields)), tx);
    const row = await tx.trainingCourse.findUnique({ where: { id: courseId }, select: { updatedAt: true } });
    return { version: (row?.updatedAt ?? new Date()).toISOString() };
  });
}

/** Shows the course to clubs, or makes it a draft again (its links then stop opening). */
export async function setCoursePublished(courseId: string, published: boolean, userId: string, now = new Date()): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const course = await tx.trainingCourse.findUnique({ where: { id: courseId }, select: { publishedAt: true, updatedAt: true } });
    if (!course) throw notFound();
    if ((course.publishedAt !== null) === published) return;
    // `updatedAt` is the content version a quiz attempt is scored against, so publishing leaves it alone.
    const changed = await tx.trainingCourse.updateMany({
      where: { id: courseId, updatedAt: course.updatedAt, publishedAt: course.publishedAt },
      data: { publishedAt: published ? now : null, updatedAt: course.updatedAt },
    });
    if (changed.count === 0) throw new CourseError("CONFLICT", "Someone else changed this course. Reload the page and try again.");
    await writeAuditLog(record(userId, published ? "TRAINING_COURSE_PUBLISHED" : "TRAINING_COURSE_UNPUBLISHED", courseId, published ? "Published a training course." : "Unpublished a training course."), tx);
  });
}

/** Deletes the course and every link to it. Completions already earned stay, with the title they were earned under. */
export async function deleteCourse(courseId: string, userId: string): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const removed = await tx.trainingCourse.deleteMany({ where: { id: courseId } });
    if (removed.count === 0) throw notFound();
    await writeAuditLog(record(userId, "TRAINING_COURSE_DELETED", courseId, "Deleted a training course."), tx);
  });
}
