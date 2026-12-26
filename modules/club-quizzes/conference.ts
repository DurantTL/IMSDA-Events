import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { QUIZZES_PER_CLUB_MAX } from "@/modules/club-quizzes/domain";
import { ClubQuizError, parseChoices, questionRows, type ClubQuizEdit } from "@/modules/club-quizzes/repository";
import type { ClubQuizReplaceInput, ClubQuizSaveInput } from "@/modules/club-quizzes/schemas";

/**
 * Conference-written quizzes (#1702): rows of `ClubQuiz` with no club. System administrators and Clubs Administrators
 * write them (the callers check that); once published, every club with quizzes on can practice and share them. Nothing here
 * reads a club's links or results. Audited with ids and counts only.
 */

export type ConferenceQuizSummary = { id: string; title: string; timeLimitMinutes: number | null; questionCount: number; published: boolean };

const notFound = () => new ClubQuizError("QUIZ_NOT_FOUND", "That quiz could not be found.");

const record = (userId: string, action: string, quizId: string, summary: string, metadata: Record<string, number | boolean> = {}) =>
  ({ actorUserId: userId, action, entityType: "ClubQuiz", entityId: quizId, summary, metadata: { conference: true, ...metadata } });

export async function listConferenceQuizzes(): Promise<ConferenceQuizSummary[]> {
  const rows = await getPrisma().clubQuiz.findMany({
    where: { organizationId: null },
    select: { id: true, title: true, timeLimitMinutes: true, publishedAt: true, _count: { select: { questions: true } } },
  });
  return rows
    .map((row) => ({ id: row.id, title: row.title, timeLimitMinutes: row.timeLimitMinutes, questionCount: row._count.questions, published: row.publishedAt !== null }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export async function loadConferenceQuizForEdit(quizId: string): Promise<ClubQuizEdit | null> {
  const quiz = await getPrisma().clubQuiz.findFirst({
    where: { id: quizId, organizationId: null },
    select: { id: true, updatedAt: true, title: true, timeLimitMinutes: true, questions: { orderBy: { position: "asc" }, select: { prompt: true, choices: true, correctIndex: true } } },
  });
  if (!quiz) return null;
  return {
    id: quiz.id,
    version: quiz.updatedAt.toISOString(),
    title: quiz.title,
    timeLimitMinutes: quiz.timeLimitMinutes,
    questions: quiz.questions.map((entry) => ({ prompt: entry.prompt, choices: parseChoices(entry.choices), correctIndex: entry.correctIndex })),
  };
}

/** A new conference quiz starts unpublished. */
export async function createConferenceQuiz(input: ClubQuizSaveInput, userId: string): Promise<{ id: string }> {
  return getPrisma().$transaction(async (tx) => {
    if ((await tx.clubQuiz.count({ where: { organizationId: null } })) >= QUIZZES_PER_CLUB_MAX) {
      throw new ClubQuizError("LIMIT_REACHED", `The conference can keep at most ${QUIZZES_PER_CLUB_MAX} quizzes. Delete one first.`);
    }
    const created = await tx.clubQuiz.create({ data: { title: input.title, timeLimitMinutes: input.timeLimitMinutes, createdByUserId: userId }, select: { id: true } });
    await tx.clubQuizQuestion.createMany({ data: questionRows(created.id, input) });
    await writeAuditLog(record(userId, "CLUB_QUIZ_CREATED", created.id, "Wrote a conference quiz.", { questionCount: input.questions.length }), tx);
    return created;
  });
}

export async function replaceConferenceQuiz(quizId: string, input: ClubQuizReplaceInput, userId: string): Promise<{ version: string }> {
  const { version, ...fields } = input;
  return getPrisma().$transaction(async (tx) => {
    const locked = await tx.clubQuiz.updateMany({
      where: { id: quizId, organizationId: null, updatedAt: new Date(version) },
      data: { title: fields.title, timeLimitMinutes: fields.timeLimitMinutes },
    });
    if (locked.count === 0) {
      if (!(await tx.clubQuiz.findFirst({ where: { id: quizId, organizationId: null }, select: { id: true } }))) throw notFound();
      throw new ClubQuizError("CONFLICT", "Someone else changed this quiz. Reload the page to see their changes, then make yours again.");
    }
    await tx.clubQuizQuestion.deleteMany({ where: { quizId } });
    await tx.clubQuizQuestion.createMany({ data: questionRows(quizId, fields) });
    await writeAuditLog(record(userId, "CLUB_QUIZ_UPDATED", quizId, "Changed a conference quiz.", { questionCount: fields.questions.length }), tx);
    const row = await tx.clubQuiz.findFirst({ where: { id: quizId }, select: { updatedAt: true } });
    return { version: (row?.updatedAt ?? new Date()).toISOString() };
  });
}

/** Shows the quiz to clubs, or hides it again. Hiding it also stops the clubs' unused links for it from opening. */
export async function setConferenceQuizPublished(quizId: string, published: boolean, userId: string, now = new Date()): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const quiz = await tx.clubQuiz.findFirst({ where: { id: quizId, organizationId: null }, select: { publishedAt: true, updatedAt: true } });
    if (!quiz) throw notFound();
    if ((quiz.publishedAt !== null) === published) return;
    // `updatedAt` is the content version a running attempt is scored against, so publishing leaves it alone.
    // Conditional on what was read, so an edit saved meanwhile is never given its old version back.
    const changed = await tx.clubQuiz.updateMany({
      where: { id: quizId, organizationId: null, updatedAt: quiz.updatedAt, publishedAt: quiz.publishedAt },
      data: { publishedAt: published ? now : null, updatedAt: quiz.updatedAt },
    });
    if (changed.count === 0) throw new ClubQuizError("CONFLICT", "Someone else changed this quiz. Reload the page and try again.");
    await writeAuditLog(record(userId, published ? "CLUB_QUIZ_PUBLISHED" : "CLUB_QUIZ_UNPUBLISHED", quizId, published ? "Published a conference quiz." : "Unpublished a conference quiz."), tx);
  });
}

export async function deleteConferenceQuiz(quizId: string, userId: string): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const removed = await tx.clubQuiz.deleteMany({ where: { id: quizId, organizationId: null } });
    if (removed.count === 0) throw notFound();
    await writeAuditLog(record(userId, "CLUB_QUIZ_DELETED", quizId, "Deleted a conference quiz."), tx);
  });
}
