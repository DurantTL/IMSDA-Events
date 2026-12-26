import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { conferenceToday } from "@/modules/club-calendar/domain";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { scoreQuiz, type QuizAnswer } from "@/modules/club-quizzes/domain";
import { parseChoices } from "@/modules/club-quizzes/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { staffTrainingApplies } from "@/modules/staff-training/domain";
import { CLUB_COURSES_FEATURE_KEY, addMonths, passesCourse } from "@/modules/training-courses/domain";
import { hashCourseToken } from "@/modules/training-courses/repository";

/**
 * What a course link opens (#493), with no sign-in. It never carries a person's name or a right answer. It answers only
 * while the club is active, courses are on, the course is published and the person is still an active adult or staff
 * member of that club this year; everything else is the same "not found". The server scores; the quiz can be retried
 * until it is passed, and passing records one completion.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

async function findPublicLink(token: string, now: Date) {
  if (!TOKEN_PATTERN.test(token)) return null;
  const prisma = getPrisma();
  const link = await prisma.trainingCourseLink.findUnique({
    where: { tokenHash: hashCourseToken(token) },
    select: {
      id: true, organizationId: true, courseId: true, openedLessons: true, progressVersion: true, passedAt: true,
      organization: { select: { type: true, isActive: true } },
      rosterMember: { select: { status: true, organizationId: true, clubYear: true, attendeeType: true, personId: true } },
    },
  });
  if (!link || link.organization.type !== "CLUB" || !link.organization.isActive) return null;
  const member = link.rosterMember;
  if (member.status !== "ACTIVE" || member.organizationId !== link.organizationId || !member.personId || !staffTrainingApplies(member.attendeeType)) return null;
  // A link is for the club year it was made in.
  if (member.clubYear !== clubYearFor(now)) return null;
  if (!(await isClubFeatureEnabled(link.organizationId, CLUB_COURSES_FEATURE_KEY))) return null;
  const course = await prisma.trainingCourse.findFirst({
    where: { id: link.courseId, publishedAt: { not: null } },
    select: {
      title: true, passPercent: true, validMonths: true, updatedAt: true,
      lessons: { orderBy: { position: "asc" }, select: { title: true, body: true } },
      questions: { orderBy: { position: "asc" }, select: { prompt: true, choices: true, correctIndex: true } },
    },
  });
  if (!course || course.lessons.length === 0 || course.questions.length === 0) return null;
  return { link: { ...link, personId: member.personId }, course };
}

export type PublicCourseView = {
  title: string;
  passPercent: number;
  questionCount: number;
  lessons: Array<{ title: string; opened: boolean }>;
  /** `YYYY-MM-DD` once passed. */
  passedOn: string | null;
};

export async function readPublicCourse(token: string, now = new Date()): Promise<PublicCourseView | null> {
  const found = await findPublicLink(token, now);
  if (!found) return null;
  const { link, course } = found;
  const current = link.progressVersion?.getTime() === course.updatedAt.getTime();
  return {
    title: course.title,
    passPercent: course.passPercent,
    questionCount: course.questions.length,
    lessons: course.lessons.map((lesson, position) => ({ title: lesson.title, opened: current && link.openedLessons.includes(position) })),
    passedOn: link.passedAt ? conferenceToday(link.passedAt) : null,
  };
}

export class PublicCourseError extends Error {
  constructor(public readonly code: "LINK_UNAVAILABLE" | "PASSED" | "COURSE_CHANGED" | "ANSWERS_MISMATCH", public readonly status: number, message: string) {
    super(message);
    this.name = "PublicCourseError";
  }
}

async function usable(token: string, now: Date) {
  const found = await findPublicLink(token, now);
  if (!found) throw new PublicCourseError("LINK_UNAVAILABLE", 404, "This link doesn't work. Ask your club director for a new one.");
  return found;
}

const changed = () => new PublicCourseError("COURSE_CHANGED", 409, "This course changed. Reload the page and try again.");

/** A lesson's title and text, and notes that it was opened. */
export async function openPublicLesson(token: string, position: number, now = new Date()): Promise<{ title: string; body: string }> {
  const { link, course } = await usable(token, now);
  const lesson = course.lessons[position];
  if (!lesson) throw changed();
  if (!link.passedAt) {
    await getPrisma().$transaction(async (tx) => {
      // The row is locked while the list is read and written, so lessons opened at once are all kept, each one once.
      await tx.$queryRaw`SELECT "id" FROM "TrainingCourseLink" WHERE "id" = ${link.id} FOR UPDATE`;
      const row = await tx.trainingCourseLink.findUnique({ where: { id: link.id }, select: { openedLessons: true, progressVersion: true, passedAt: true } });
      if (!row || row.passedAt) return;
      const opened = row.progressVersion?.getTime() === course.updatedAt.getTime() ? row.openedLessons : [];
      if (opened.includes(position)) return;
      await tx.trainingCourseLink.updateMany({
        where: { id: link.id, passedAt: null },
        data: { openedLessons: [...new Set([...opened, position])].sort((a, b) => a - b), progressVersion: course.updatedAt },
      });
    });
  }
  return { title: lesson.title, body: lesson.body };
}

/** The final quiz's questions and choices, without any right answer. */
export async function loadPublicCourseQuiz(token: string, now = new Date()) {
  const { link, course } = await usable(token, now);
  if (link.passedAt) throw new PublicCourseError("PASSED", 409, "You have already passed this course.");
  return { version: course.updatedAt.toISOString(), questions: course.questions.map((entry) => ({ prompt: entry.prompt, choices: parseChoices(entry.choices) })) };
}

/** Scores an attempt on the server. A pass records the completion once; a fail records nothing and can be tried again. */
export async function submitPublicCourseQuiz(token: string, answers: readonly QuizAnswer[], version: string, now = new Date()): Promise<{ correct: number; total: number; passed: boolean }> {
  const { link, course } = await usable(token, now);
  if (link.passedAt) throw new PublicCourseError("PASSED", 409, "You have already passed this course.");
  if (new Date(version).getTime() !== course.updatedAt.getTime()) throw changed();
  const score = scoreQuiz(course.questions.map((entry) => ({ choiceCount: parseChoices(entry.choices).length, correctIndex: entry.correctIndex })), answers);
  if (!score) throw new PublicCourseError("ANSWERS_MISMATCH", 400, "Those answers don't match this quiz. Reload the page and try again.");
  const result = { correct: score.correct, total: score.total, passed: passesCourse(score.correct, score.total, course.passPercent) };
  if (!result.passed) return result;
  const completedOn = conferenceToday(now);
  await getPrisma().$transaction(async (tx) => {
    const claimed = await tx.trainingCourseLink.updateMany({ where: { id: link.id, passedAt: null }, data: { passedAt: now } });
    if (claimed.count === 0) {
      // Already passed by another request is still a pass; a link that was turned off or replaced records nothing.
      const row = await tx.trainingCourseLink.findUnique({ where: { id: link.id }, select: { passedAt: true } });
      if (!row?.passedAt) throw new PublicCourseError("LINK_UNAVAILABLE", 404, "This link doesn't work. Ask your club director for a new one.");
      return;
    }
    const created = await tx.trainingCourseCompletion.create({
      data: {
        organizationId: link.organizationId,
        personId: link.personId,
        courseId: link.courseId,
        courseTitle: course.title,
        completedOn: new Date(`${completedOn}T00:00:00.000Z`),
        expiresOn: course.validMonths === null ? null : new Date(`${addMonths(completedOn, course.validMonths)}T00:00:00.000Z`),
        correct: score.correct,
        total: score.total,
      },
      select: { id: true },
    });
    await writeAuditLog({
      action: "TRAINING_COURSE_COMPLETED",
      entityType: "TrainingCourseCompletion",
      entityId: created.id,
      summary: "A training course was passed from its private link.",
      metadata: { organizationId: link.organizationId, courseId: link.courseId, personId: link.personId },
    }, tx);
  });
  return result;
}
