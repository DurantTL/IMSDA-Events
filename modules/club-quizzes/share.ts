import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_QUIZZES_FEATURE_KEY, scoreQuiz, type QuizAnswer } from "@/modules/club-quizzes/domain";
import { ClubQuizError, boardQuizWhere, parseChoices, visibleQuizWhere } from "@/modules/club-quizzes/repository";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { CLUB_UNITS_FEATURE_KEY } from "@/modules/club-units/domain";

/**
 * Quiz share links and their results (#1702). The director or deputy makes a link for one roster member or one unit; the
 * link opens without sign-in. The token is 32 random bytes and only its SHA-256 hash is stored, so a link is shown once.
 * One counted attempt: the server starts the clock, scores the answers, and never sends a right answer. The public side
 * carries no person's name. It answers only while the club is active, quizzes are on, the quiz is still the club's to use
 * and the member or unit is still there; everything else is the same "not found". Creating, revoking and deleting a result
 * are audited with ids only.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Allowance for a slow connection when the browser sends the answers as the clock reaches zero. */
export const SUBMIT_GRACE_SECONDS = 30;

export const hashQuizToken = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
export const quizLinkPath = (token: string) => `/quiz/${token}`;

type Target = { rosterMemberId: string } | { unitId: string };

/** When a started, unsent attempt stopped being sendable, or null while it still is (or has no time limit). */
function ranOutAt(limitMinutes: number | null, startedAt: Date | null, now: Date): Date | null {
  if (limitMinutes === null || !startedAt) return null;
  const end = new Date(startedAt.getTime() + limitMinutes * 60_000);
  return now.getTime() > end.getTime() + SUBMIT_GRACE_SECONDS * 1000 ? end : null;
}

export type ClubQuizShareBoard = {
  /** `withdrawn`: a conference quiz no longer published. Its links and results can be read and removed, not added to. */
  quiz: { id: string; title: string; withdrawn: boolean };
  members: Array<{ id: string; name: string }>;
  units: Array<{ id: string; name: string }>;
  links: Array<{ id: string; participant: string; status: "Not started" | "In progress" | "From a past club year"; createdAt: string }>;
  results: Array<{ id: string; participant: string; correct: number | null; total: number | null; submittedAt: string }>;
};

const audit = (accountId: string, action: string, shareId: string, summary: string, metadata: Record<string, string>) => ({
  action,
  entityType: "ClubQuizShare",
  entityId: shareId,
  summary,
  metadata: { ...metadata, actorAttendeeAccountId: accountId },
});

const notFound = () => new ClubQuizError("QUIZ_NOT_FOUND", "That quiz could not be found.");

/** The links and results for one quiz, for the club's director or deputy. Null when the club has nothing to do with it. */
export async function loadClubQuizShareBoard(organizationId: string, quizId: string, now = new Date()): Promise<ClubQuizShareBoard | null> {
  const prisma = getPrisma();
  if (!(await isClubFeatureEnabled(organizationId, CLUB_QUIZZES_FEATURE_KEY))) return null;
  const found = await prisma.clubQuiz.findFirst({ where: { id: quizId, ...boardQuizWhere(organizationId) }, select: { id: true, title: true, organizationId: true, publishedAt: true, timeLimitMinutes: true } });
  if (!found) return null;
  const quiz = { id: found.id, title: found.title, withdrawn: found.organizationId === null && found.publishedAt === null };
  const clubYear = clubYearFor(now);
  const unitsOn = await isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY);
  const [members, units, shares] = await Promise.all([
    prisma.clubRosterMember.findMany({ where: { organizationId, clubYear, status: "ACTIVE" }, select: { id: true, person: { select: { firstName: true, lastName: true } } } }),
    unitsOn ? prisma.clubUnit.findMany({ where: { organizationId, clubYear }, select: { id: true, name: true } }) : Promise.resolve([]),
    prisma.clubQuizShare.findMany({
      where: { organizationId, quizId },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      select: {
        id: true, unitId: true, unitName: true, rosterMemberId: true, createdAt: true, startedAt: true, submittedAt: true, correct: true, total: true,
        rosterMember: { select: { clubYear: true, person: { select: { firstName: true, lastName: true } } } },
        unit: { select: { clubYear: true } },
      },
    }),
  ]);
  const participant = (share: (typeof shares)[number]) => share.unitName !== null
    ? `Unit: ${share.unitName}`
    : share.rosterMember?.person ? formatPersonName(share.rosterMember.person) : "Removed member";
  const results: ClubQuizShareBoard["results"] = [];
  const links: ClubQuizShareBoard["links"] = [];
  for (const share of shares) {
    const ranOut = share.submittedAt ? null : ranOutAt(found.timeLimitMinutes, share.startedAt, now);
    const submittedAt = share.submittedAt ?? ranOut;
    if (submittedAt) {
      results.push({ id: share.id, participant: participant(share), correct: share.correct, total: share.total, submittedAt: submittedAt.toISOString() });
    } else if (share.rosterMemberId || share.unitId) {
      const linkYear = share.rosterMember?.clubYear ?? share.unit?.clubYear;
      const status = linkYear !== clubYear ? "From a past club year" as const : share.startedAt ? "In progress" as const : "Not started" as const;
      links.push({ id: share.id, participant: participant(share), status, createdAt: share.createdAt.toISOString() });
    }
  }
  return {
    quiz,
    members: members.flatMap((member) => (member.person ? [{ id: member.id, name: formatPersonName(member.person) }] : []))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    units: [...units].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    links,
    results: results.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt) || a.id.localeCompare(b.id)),
  };
}

/** Makes a link and returns its address, once. A link for the same quiz and person or unit that nobody has started is replaced; a started attempt stays. */
export async function createClubQuizShare(organizationId: string, quizId: string, target: Target, accountId: string, now = new Date()): Promise<{ id: string; url: string }> {
  const token = randomBytes(32).toString("base64url");
  const clubYear = clubYearFor(now);
  const unitsOn = await isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY);
  const id = await getPrisma().$transaction(async (tx) => {
    const on = await tx.clubOptionalFeature.findUnique({ where: { organizationId_featureKey: { organizationId, featureKey: CLUB_QUIZZES_FEATURE_KEY } }, select: { id: true } });
    if (!on) throw new ClubQuizError("FEATURE_OFF", "That page could not be found.");
    if (!(await tx.clubQuiz.findFirst({ where: { id: quizId, ...visibleQuizWhere(organizationId) }, select: { id: true } }))) throw notFound();
    let unitName: string | null = null;
    if ("unitId" in target) {
      const unit = unitsOn ? await tx.clubUnit.findFirst({ where: { id: target.unitId, organizationId, clubYear }, select: { name: true } }) : null;
      if (!unit) throw new ClubQuizError("TARGET_NOT_FOUND", "That unit could not be found. Reload the page and try again.");
      unitName = unit.name;
    } else if (!(await tx.clubRosterMember.findFirst({ where: { id: target.rosterMemberId, organizationId, clubYear, status: "ACTIVE" }, select: { id: true } }))) {
      throw new ClubQuizError("TARGET_NOT_FOUND", "That person could not be found on this year's roster. Reload the page and try again.");
    }
    await tx.clubQuizShare.deleteMany({ where: { organizationId, quizId, startedAt: null, submittedAt: null, ...target } });
    const created = await tx.clubQuizShare.create({
      data: { organizationId, quizId, tokenHash: hashQuizToken(token), unitName, createdByAccountId: accountId, ...target },
      select: { id: true },
    });
    await writeAuditLog(audit(accountId, "CLUB_QUIZ_LINK_CREATED", created.id, "Made a quiz link.", { organizationId, quizId, ...target }), tx);
    return created.id;
  });
  return { id, url: `${siteBaseUrl()}${quizLinkPath(token)}` };
}

/** Turns an unused link off, or deletes a result. Either way the row goes and the link stops working. */
export async function deleteClubQuizShare(organizationId: string, quizId: string, shareId: string, accountId: string, now = new Date()): Promise<void> {
  await getPrisma().$transaction(async (tx) => {
    const share = await tx.clubQuizShare.findFirst({ where: { id: shareId, quizId, organizationId }, select: { startedAt: true, submittedAt: true, quiz: { select: { timeLimitMinutes: true } } } });
    if (!share) throw new ClubQuizError("QUIZ_NOT_FOUND", "That link or result could not be found. Reload the page.");
    await tx.clubQuizShare.deleteMany({ where: { id: shareId, organizationId } });
    await writeAuditLog(share.submittedAt || ranOutAt(share.quiz.timeLimitMinutes, share.startedAt, now)
      ? audit(accountId, "CLUB_QUIZ_RESULT_DELETED", shareId, "Deleted a quiz result.", { organizationId, quizId })
      : audit(accountId, "CLUB_QUIZ_LINK_REVOKED", shareId, "Turned off a quiz link.", { organizationId, quizId }), tx);
  });
}

async function findPublicShare(token: string, now: Date) {
  if (!TOKEN_PATTERN.test(token)) return null;
  const prisma = getPrisma();
  const share = await prisma.clubQuizShare.findUnique({
    where: { tokenHash: hashQuizToken(token) },
    select: {
      id: true, organizationId: true, quizId: true, unitId: true, unitName: true, startedAt: true, quizVersion: true, submittedAt: true, correct: true, total: true,
      organization: { select: { type: true, isActive: true } },
      rosterMember: { select: { status: true, organizationId: true, clubYear: true } },
      unit: { select: { clubYear: true } },
    },
  });
  if (!share || share.organization.type !== "CLUB" || !share.organization.isActive) return null;
  if (share.rosterMember) {
    if (share.rosterMember.status !== "ACTIVE" || share.rosterMember.organizationId !== share.organizationId) return null;
  } else if (!share.unitId) return null;
  // An unsent link is for the club year it was made in: last year's person or unit row opens nothing.
  if (!share.submittedAt && (share.rosterMember?.clubYear ?? share.unit?.clubYear) !== clubYearFor(now)) return null;
  if (!(await isClubFeatureEnabled(share.organizationId, CLUB_QUIZZES_FEATURE_KEY))) return null;
  const quiz = await prisma.clubQuiz.findFirst({
    where: { id: share.quizId, ...visibleQuizWhere(share.organizationId) },
    select: { title: true, timeLimitMinutes: true, updatedAt: true, questions: { orderBy: { position: "asc" }, select: { prompt: true, choices: true, correctIndex: true } } },
  });
  if (!quiz || quiz.questions.length === 0) return null;
  return { share, quiz };
}

type Found = NonNullable<Awaited<ReturnType<typeof findPublicShare>>>;

const secondsRemaining = (limitMinutes: number | null, startedAt: Date, now: Date) =>
  limitMinutes === null ? null : Math.ceil(limitMinutes * 60 - (now.getTime() - startedAt.getTime()) / 1000);

/** What the public page shows before and after the attempt: never a person's name, never a question. */
export type PublicQuizView = {
  title: string;
  /** The unit's name for a unit link; null for a person's link. */
  teamName: string | null;
  questionCount: number;
  timeLimitMinutes: number | null;
} & ({ state: "ready" | "running" | "timedOut" } | { state: "finished"; correct: number; total: number });

export async function readPublicQuiz(token: string, now = new Date()): Promise<PublicQuizView | null> {
  const found = await findPublicShare(token, now);
  if (!found) return null;
  const { share, quiz } = found;
  const base = { title: quiz.title, teamName: share.unitName, questionCount: quiz.questions.length, timeLimitMinutes: quiz.timeLimitMinutes };
  if (share.submittedAt) {
    return share.correct === null || share.total === null ? { ...base, state: "timedOut" } : { ...base, state: "finished", correct: share.correct, total: share.total };
  }
  if (!share.startedAt) return { ...base, state: "ready" };
  const left = secondsRemaining(quiz.timeLimitMinutes, share.startedAt, now);
  return { ...base, state: left !== null && left <= -SUBMIT_GRACE_SECONDS ? "timedOut" : "running" };
}

export class PublicQuizError extends Error {
  constructor(public readonly code: "LINK_UNAVAILABLE" | "USED" | "TIME_UP" | "QUIZ_CHANGED" | "ANSWERS_MISMATCH" | "NOT_STARTED", public readonly status: number, message: string) {
    super(message);
    this.name = "PublicQuizError";
  }
}

const unavailable = () => new PublicQuizError("LINK_UNAVAILABLE", 404, "This link doesn't work. Ask your club director for a new one.");
const used = () => new PublicQuizError("USED", 409, "This link has already been used. Ask your club director for a new one.");
const timeUp = () => new PublicQuizError("TIME_UP", 409, "The time ran out, so nothing was scored. Ask your club director for a new link.");

async function usable(token: string, now: Date): Promise<Found> {
  const found = await findPublicShare(token, now);
  if (!found) throw unavailable();
  if (found.share.submittedAt) throw used();
  return found;
}

/** Ends an attempt whose time ran out: the link is spent and nothing is scored. */
async function expire(shareId: string, now: Date): Promise<never> {
  await getPrisma().clubQuizShare.updateMany({ where: { id: shareId, submittedAt: null }, data: { submittedAt: now } });
  throw timeUp();
}

/**
 * Starts the attempt, or picks up the one already running: the questions and choices, without any right answer, and the
 * seconds left by the server's clock.
 */
export async function startPublicQuiz(token: string, now = new Date()) {
  const { share, quiz } = await usable(token, now);
  let startedAt = share.startedAt;
  // A quiz changed since the start is a new attempt: the old questions can't be scored any more.
  if (!startedAt || share.quizVersion?.getTime() !== quiz.updatedAt.getTime()) {
    const claimed = await getPrisma().clubQuizShare.updateMany({
      where: { id: share.id, submittedAt: null, startedAt: share.startedAt },
      data: { startedAt: now, quizVersion: quiz.updatedAt },
    });
    if (claimed.count === 0) throw new PublicQuizError("QUIZ_CHANGED", 409, "This quiz was just opened somewhere else. Reload the page.");
    startedAt = now;
  }
  const left = secondsRemaining(quiz.timeLimitMinutes, startedAt, now);
  if (left !== null && left <= 0) return expire(share.id, now);
  return {
    secondsRemaining: left,
    questions: quiz.questions.map((entry) => ({ prompt: entry.prompt, choices: parseChoices(entry.choices) })),
  };
}

/** Scores the attempt on the server and returns the score only. Counted once. */
export async function submitPublicQuiz(token: string, answers: readonly QuizAnswer[], now = new Date()): Promise<{ correct: number; total: number }> {
  const { share, quiz } = await usable(token, now);
  if (!share.startedAt) throw new PublicQuizError("NOT_STARTED", 409, "Start the quiz first.");
  const left = secondsRemaining(quiz.timeLimitMinutes, share.startedAt, now);
  if (left !== null && left < -SUBMIT_GRACE_SECONDS) return expire(share.id, now);
  if (share.quizVersion?.getTime() !== quiz.updatedAt.getTime()) throw new PublicQuizError("QUIZ_CHANGED", 409, "This quiz changed. Reload the page and start again.");
  const score = scoreQuiz(quiz.questions.map((entry) => ({ choiceCount: parseChoices(entry.choices).length, correctIndex: entry.correctIndex })), answers);
  if (!score) throw new PublicQuizError("ANSWERS_MISMATCH", 400, "Those answers don't match this quiz. Reload the page and try again.");
  const counted = await getPrisma().clubQuizShare.updateMany({
    where: { id: share.id, submittedAt: null },
    data: { submittedAt: now, correct: score.correct, total: score.total },
  });
  if (counted.count === 0) throw used();
  return { correct: score.correct, total: score.total };
}
