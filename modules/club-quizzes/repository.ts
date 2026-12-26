import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CLUB_QUIZZES_FEATURE_KEY,
  QUIZZES_PER_CLUB_MAX,
  canManageClubQuizzes,
  scoreQuiz,
  type QuizAnswer,
  type QuizScore,
} from "@/modules/club-quizzes/domain";
import type { ClubQuizReplaceInput, ClubQuizSaveInput } from "@/modules/club-quizzes/schemas";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";

/**
 * Optional club quizzes (#1702): the quizzes a club's director or deputy wrote, and practice scoring. The callers (the
 * pages, the route handlers) have already checked the club role; every write here also needs the feature switched on and
 * only touches this club's rows. A practice run reads the quiz and scores the answers it is given; it writes nothing. Every
 * change is audited with ids and counts, never a title, a question or a choice.
 */

/** Who did it: the attendee account of a director or deputy, or a staff user acting as the club's director (#442). */
export type ClubQuizActor = { accountId: string } | { userId: string; actAsId?: string; viaClubsAdministrator?: true };

export type ClubQuizErrorCode = "FEATURE_OFF" | "QUIZ_NOT_FOUND" | "LIMIT_REACHED" | "ANSWERS_MISMATCH" | "CONFLICT" | "TARGET_NOT_FOUND";

export class ClubQuizError extends Error {
  constructor(public readonly code: ClubQuizErrorCode, message: string) {
    super(message);
    this.name = "ClubQuizError";
  }
}

export type ClubQuizSummary = { id: string; title: string; timeLimitMinutes: number | null; questionCount: number; withdrawn?: true };
/**
 * `quizzes` are the club's own; `conference` are the published ones the conference wrote (practice and share only), and any
 * withdrawn one the club still has links or results for (those only).
 */
export type ClubQuizList = { quizzes: ClubQuizSummary[]; conference: ClubQuizSummary[] };

export type ClubQuizQuestionEdit = { prompt: string; choices: string[]; correctIndex: number };
/** A quiz as the editor needs it, answers included: only the director and deputy who may change it see this. */
export type ClubQuizEdit = { id: string; version: string; title: string; timeLimitMinutes: number | null; questions: ClubQuizQuestionEdit[] };
/** A quiz as a practice run needs it: no answers. They are scored on the server. */
export type ClubQuizPractice = { id: string; version: string; title: string; timeLimitMinutes: number | null; questions: Array<{ prompt: string; choices: string[] }> };
export type ClubQuizPracticeResult = QuizScore & { results: Array<QuizScore["results"][number]> };

/** Whether this viewer and club may manage quizzes: the one check the pages and the route handlers share. */
export async function clubQuizzesAvailable(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<boolean> {
  if (!canManageClubQuizzes(capabilities)) return false;
  return isClubFeatureEnabled(organizationId, CLUB_QUIZZES_FEATURE_KEY);
}

export function parseChoices(value: Prisma.JsonValue): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** The quizzes a club can practice and share: its own, plus published conference quizzes. */
export function visibleQuizWhere(organizationId: string): Prisma.ClubQuizWhereInput {
  return { OR: [{ organizationId }, { organizationId: null, publishedAt: { not: null } }] };
}

/**
 * The quizzes whose links and results a club may open: the ones it can use, plus a conference quiz since withdrawn that
 * the club already has links or results for, so they can still be read and deleted.
 */
export function boardQuizWhere(organizationId: string): Prisma.ClubQuizWhereInput {
  // Only shares the board shows count: a link whose unit was deleted before use is hidden there.
  const shown: Prisma.ClubQuizShareWhereInput = { organizationId, OR: [{ submittedAt: { not: null } }, { rosterMemberId: { not: null } }, { unitId: { not: null } }] };
  return {
    OR: [
      { organizationId },
      { organizationId: null, publishedAt: { not: null } },
      { organizationId: null, shares: { some: shown } },
      // A started attempt on a timed quiz shows as a result once its time runs out.
      { organizationId: null, timeLimitMinutes: { not: null }, shares: { some: { organizationId, startedAt: { not: null } } } },
    ],
  };
}

/** The club's quizzes, or null when this viewer or club may not manage them. */
export async function loadClubQuizzes(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubQuizList | null> {
  if (!(await clubQuizzesAvailable(organizationId, capabilities))) return null;
  const rows = await getPrisma().clubQuiz.findMany({
    where: boardQuizWhere(organizationId),
    select: { id: true, organizationId: true, publishedAt: true, title: true, timeLimitMinutes: true, _count: { select: { questions: true } } },
  });
  const summaries = (own: boolean) => rows
    .filter((row) => (row.organizationId !== null) === own)
    .map((row) => ({
      id: row.id, title: row.title, timeLimitMinutes: row.timeLimitMinutes, questionCount: row._count.questions,
      ...(row.organizationId === null && row.publishedAt === null ? { withdrawn: true as const } : {}),
    }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { quizzes: summaries(true), conference: summaries(false) };
}

/** One quiz for the editor, or null when this viewer or club may not manage quizzes, or the quiz is not this club's. */
export async function loadClubQuizForEdit(organizationId: string, quizId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubQuizEdit | null> {
  if (!(await clubQuizzesAvailable(organizationId, capabilities))) return null;
  const quiz = await getPrisma().clubQuiz.findFirst({
    where: { id: quizId, organizationId },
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

/** One quiz for a practice run, without its answers, or null when this viewer or club may not, or it is not this club's. */
export async function loadClubQuizForPractice(organizationId: string, quizId: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubQuizPractice | null> {
  if (!(await clubQuizzesAvailable(organizationId, capabilities))) return null;
  const quiz = await getPrisma().clubQuiz.findFirst({
    where: { id: quizId, ...visibleQuizWhere(organizationId) },
    select: { id: true, updatedAt: true, title: true, timeLimitMinutes: true, questions: { orderBy: { position: "asc" }, select: { prompt: true, choices: true } } },
  });
  if (!quiz || quiz.questions.length === 0) return null;
  return {
    id: quiz.id,
    version: quiz.updatedAt.toISOString(),
    title: quiz.title,
    timeLimitMinutes: quiz.timeLimitMinutes,
    questions: quiz.questions.map((entry) => ({ prompt: entry.prompt, choices: parseChoices(entry.choices) })),
  };
}

/** The count the Club tools tile shows. Read only for a role that can open the page. */
export async function clubQuizzesStatus(organizationId: string): Promise<{ quizzes: number }> {
  return { quizzes: await getPrisma().clubQuiz.count({ where: visibleQuizWhere(organizationId) }) };
}

function actorFields(actor: ClubQuizActor) {
  return "accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId };
}

function auditActor(actor: ClubQuizActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : {
      actorUserId: actor.userId,
      metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    };
}

type Tx = Prisma.TransactionClient;

async function requireFeature(tx: Tx, organizationId: string) {
  const on = await tx.clubOptionalFeature.findUnique({
    where: { organizationId_featureKey: { organizationId, featureKey: CLUB_QUIZZES_FEATURE_KEY } },
    select: { id: true },
  });
  if (!on) throw new ClubQuizError("FEATURE_OFF", "That page could not be found.");
}

async function recordAudit(tx: Tx, actor: ClubQuizActor, action: string, quizId: string, summary: string, metadata: Record<string, Prisma.InputJsonValue>) {
  const who = auditActor(actor);
  await writeAuditLog({
    ...("actorUserId" in who ? { actorUserId: who.actorUserId } : {}),
    action,
    entityType: "ClubQuiz",
    entityId: quizId,
    summary,
    metadata: { ...metadata, ...who.metadata },
  }, tx);
}

const quizNotFound = () => new ClubQuizError("QUIZ_NOT_FOUND", "That quiz could not be found.");

export function questionRows(quizId: string, input: Pick<ClubQuizSaveInput, "questions">) {
  return input.questions.map((entry, position) => ({ quizId, position, prompt: entry.prompt, choices: entry.choices, correctIndex: entry.correctIndex }));
}

/** Adds a quiz to the club. Needs the feature on and room under the limit. */
export async function createClubQuiz(organizationId: string, input: ClubQuizSaveInput, actor: ClubQuizActor): Promise<{ id: string }> {
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    if ((await tx.clubQuiz.count({ where: { organizationId } })) >= QUIZZES_PER_CLUB_MAX) {
      throw new ClubQuizError("LIMIT_REACHED", `A club can keep at most ${QUIZZES_PER_CLUB_MAX} quizzes. Delete one first.`);
    }
    const created = await tx.clubQuiz.create({
      data: { organizationId, title: input.title, timeLimitMinutes: input.timeLimitMinutes, ...actorFields(actor) },
      select: { id: true },
    });
    await tx.clubQuizQuestion.createMany({ data: questionRows(created.id, input) });
    await recordAudit(tx, actor, "CLUB_QUIZ_CREATED", created.id, "Wrote a club quiz.", { organizationId, questionCount: input.questions.length, timeLimited: input.timeLimitMinutes !== null });
    return created;
  });
}

/**
 * Replaces a quiz's title, time limit and questions in one go, but only if it is still the version the editor loaded: a save
 * made from an older copy answers CONFLICT and changes nothing, so it can't overwrite another leader's changes. Returns the
 * new version.
 */
export async function replaceClubQuiz(organizationId: string, quizId: string, input: ClubQuizReplaceInput, actor: ClubQuizActor): Promise<{ version: string }> {
  const { version, ...fields } = input;
  return getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    // Updating the row first (only when its version still matches) holds it for the rest of the transaction.
    const locked = await tx.clubQuiz.updateMany({
      where: { id: quizId, organizationId, updatedAt: new Date(version) },
      data: { title: fields.title, timeLimitMinutes: fields.timeLimitMinutes },
    });
    if (locked.count === 0) {
      const exists = await tx.clubQuiz.findFirst({ where: { id: quizId, organizationId }, select: { id: true } });
      if (!exists) throw quizNotFound();
      throw new ClubQuizError("CONFLICT", "Someone else changed this quiz. Reload the page to see their changes, then make yours again.");
    }
    await tx.clubQuizQuestion.deleteMany({ where: { quizId } });
    await tx.clubQuizQuestion.createMany({ data: questionRows(quizId, fields) });
    await recordAudit(tx, actor, "CLUB_QUIZ_UPDATED", quizId, "Changed a club quiz.", { organizationId, questionCount: fields.questions.length, timeLimited: fields.timeLimitMinutes !== null });
    const row = await tx.clubQuiz.findFirst({ where: { id: quizId, organizationId }, select: { updatedAt: true } });
    return { version: (row?.updatedAt ?? new Date()).toISOString() };
  });
}

/** Deletes a quiz and its questions. */
export async function deleteClubQuiz(organizationId: string, quizId: string, actor: ClubQuizActor): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    await requireFeature(tx, organizationId);
    const questions = await tx.clubQuizQuestion.count({ where: { quiz: { id: quizId, organizationId } } });
    const removed = await tx.clubQuiz.deleteMany({ where: { id: quizId, organizationId } });
    if (removed.count === 0) throw quizNotFound();
    await recordAudit(tx, actor, "CLUB_QUIZ_DELETED", quizId, "Deleted a club quiz.", { organizationId, questionsDeleted: questions });
  });
}

/**
 * Scores a practice run on the server and returns the result for the end screen. Nothing is written: no score, no answers
 * and no taker are stored, and nothing counts toward any result. A run started on an older version of the quiz is refused
 * (CONFLICT), so it can never be scored against different questions. A made-up id, another club's quiz and a feature that is
 * off all give the same "not found"; answers that don't match the quiz are refused.
 */
export async function scoreClubQuizPractice(organizationId: string, quizId: string, answers: readonly QuizAnswer[], version: string, capabilities: Pick<ClubCapabilities, "editProfile">): Promise<ClubQuizPracticeResult> {
  if (!(await clubQuizzesAvailable(organizationId, capabilities))) throw new ClubQuizError("FEATURE_OFF", "That page could not be found.");
  const quiz = await getPrisma().clubQuiz.findFirst({
    where: { id: quizId, ...visibleQuizWhere(organizationId) },
    select: { updatedAt: true, questions: { orderBy: { position: "asc" }, select: { choices: true, correctIndex: true } } },
  });
  if (!quiz) throw quizNotFound();
  if (quiz.updatedAt.toISOString() !== new Date(version).toISOString()) throw new ClubQuizError("CONFLICT", "This quiz changed. Reload the page and start again.");
  const score = scoreQuiz(quiz.questions.map((entry) => ({ choiceCount: parseChoices(entry.choices).length, correctIndex: entry.correctIndex })), answers);
  if (!score) throw new ClubQuizError("ANSWERS_MISMATCH", "Those answers don't match this quiz. Reload the page and try again.");
  return score;
}
