import { beforeEach, describe, expect, it, vi } from "vitest";

/** Club quizzes (#1702) against a mocked database: the switch, every write's checks and audit, and that a practice run stores nothing. Synthetic data only. */

const mocks = vi.hoisted(() => {
  const prisma = {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
    clubQuiz: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn(), update: vi.fn(), upsert: vi.fn() },
    clubQuizQuestion: { createMany: vi.fn(), deleteMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  };
  return { prisma, writeAuditLog: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));

import { setClubFeature } from "@/modules/club-features/repository";
import {
  ClubQuizError,
  clubQuizzesAvailable,
  clubQuizzesStatus,
  createClubQuiz,
  deleteClubQuiz,
  loadClubQuizForEdit,
  loadClubQuizForPractice,
  loadClubQuizzes,
  replaceClubQuiz,
  scoreClubQuizPractice,
} from "@/modules/club-quizzes/repository";
import { clubCapabilities } from "@/modules/organizations/director-grants-domain";

const actor = { accountId: "account-1" };
const director = clubCapabilities("DIRECTOR");
const p = mocks.prisma;
const V = "2026-11-12T12:00:00.000Z";
const V2 = "2026-11-12T12:05:00.000Z";
const input = {
  title: "Synthetic quiz",
  timeLimitMinutes: 10,
  questions: [
    { prompt: "Synthetic question one?", choices: ["A", "B", "C"], correctIndex: 1 },
    { prompt: "Synthetic question two?", choices: ["A", "B"], correctIndex: 0 },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  p.$transaction.mockImplementation(async (work: (tx: typeof p) => unknown) => work(p));
  p.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  p.clubOptionalFeature.createMany.mockResolvedValue({ count: 1 });
  p.clubOptionalFeature.deleteMany.mockResolvedValue({ count: 1 });
  p.clubQuiz.count.mockResolvedValue(0);
  p.clubQuiz.create.mockResolvedValue({ id: "quiz-1" });
  p.clubQuiz.updateMany.mockResolvedValue({ count: 1 });
  p.clubQuiz.deleteMany.mockResolvedValue({ count: 1 });
  p.clubQuizQuestion.count.mockResolvedValue(2);
  p.clubQuizQuestion.createMany.mockResolvedValue({ count: 2 });
  p.clubQuizQuestion.deleteMany.mockResolvedValue({ count: 2 });
});

describe("switching quizzes on and off", () => {
  it("is audited when switched on, with the club, the feature and the director's account", async () => {
    await setClubFeature("club-1", "club-quizzes", true, actor);
    expect(p.clubOptionalFeature.createMany).toHaveBeenCalledWith({ data: [{ organizationId: "club-1", featureKey: "club-quizzes", enabledByAccountId: "account-1" }], skipDuplicates: true });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ action: "CLUB_FEATURE_ENABLED", entityId: "club-1", metadata: expect.objectContaining({ featureKey: "club-quizzes", actorAttendeeAccountId: "account-1" }) }),
      expect.anything(),
    );
  });

  it("is audited when switched off, and keeps the club's quizzes", async () => {
    await setClubFeature("club-1", "club-quizzes", false, actor);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_FEATURE_DISABLED" }), expect.anything());
    expect(p.clubQuiz.deleteMany).not.toHaveBeenCalled();
  });

  it("offers quizzes only to someone who may manage them and only while on, and reads nothing otherwise", async () => {
    expect(await clubQuizzesAvailable("club-1", director)).toBe(true);
    expect(await clubQuizzesAvailable("club-1", clubCapabilities("REGISTRAR"))).toBe(false);
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect(await clubQuizzesAvailable("club-1", director)).toBe(false);
    expect(await loadClubQuizzes("club-1", director)).toBeNull();
    expect(await loadClubQuizForEdit("club-1", "quiz-1", director)).toBeNull();
    expect(await loadClubQuizForPractice("club-1", "quiz-1", director)).toBeNull();
    expect(p.clubQuiz.findMany).not.toHaveBeenCalled();
    expect(p.clubQuiz.findFirst).not.toHaveBeenCalled();
  });

  it("refuses every write and every practice while the feature is off", async () => {
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(createClubQuiz("club-1", input, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    await expect(replaceClubQuiz("club-1", "quiz-1", { ...input, version: V }, actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    await expect(deleteClubQuiz("club-1", "quiz-1", actor)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    await expect(scoreClubQuizPractice("club-1", "quiz-1", [1, 0], V, director)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubQuiz.create).not.toHaveBeenCalled();
    expect(p.clubQuizQuestion.createMany).not.toHaveBeenCalled();
  });
});

describe("the list and what each page is given", () => {
  it("lists this club's quizzes by title with their question counts", async () => {
    p.clubQuiz.findMany.mockResolvedValue([
      { id: "q2", title: "Zebra", timeLimitMinutes: null, _count: { questions: 3 } },
      { id: "q1", title: "Apple", timeLimitMinutes: 5, _count: { questions: 1 } },
    ]);
    const list = (await loadClubQuizzes("club-1", director))!;
    expect(list.quizzes.map((quiz) => [quiz.title, quiz.questionCount, quiz.timeLimitMinutes])).toEqual([["Apple", 1, 5], ["Zebra", 3, null]]);
    // The club's own, the conference's published ones and withdrawn ones it has links for, never another club's.
    expect(p.clubQuiz.findMany.mock.calls[0]![0].where).toEqual({ OR: [{ organizationId: "club-1" }, { organizationId: null, publishedAt: { not: null } }, { organizationId: null, shares: { some: { organizationId: "club-1", OR: [{ submittedAt: { not: null } }, { rosterMemberId: { not: null } }, { unitId: { not: null } }] } } }, { organizationId: null, timeLimitMinutes: { not: null }, shares: { some: { organizationId: "club-1", startedAt: { not: null } } } }] });
  });

  it("gives the editor the answers and the practice page none, and only for this club's quiz", async () => {
    p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1", updatedAt: new Date(V), title: "Synthetic quiz", timeLimitMinutes: 10, questions: [{ prompt: "Q?", choices: ["A", "B"], correctIndex: 1 }] });
    expect((await loadClubQuizForEdit("club-1", "quiz-1", director))!.questions[0]).toEqual({ prompt: "Q?", choices: ["A", "B"], correctIndex: 1 });
    expect(p.clubQuiz.findFirst.mock.calls[0]![0].where).toEqual({ id: "quiz-1", organizationId: "club-1" });
    p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1", updatedAt: new Date(V), title: "Synthetic quiz", timeLimitMinutes: 10, questions: [{ prompt: "Q?", choices: ["A", "B"] }] });
    const practice = (await loadClubQuizForPractice("club-1", "quiz-1", director))!;
    expect(practice.version).toBe(V);
    expect(JSON.stringify(practice)).not.toContain("correctIndex");
    expect(p.clubQuiz.findFirst.mock.calls[1]![0].select.questions.select).toEqual({ prompt: true, choices: true });
  });

  it("answers null for another club's, a made-up and an empty quiz", async () => {
    p.clubQuiz.findFirst.mockResolvedValue(null);
    expect(await loadClubQuizForEdit("club-1", "other", director)).toBeNull();
    expect(await loadClubQuizForPractice("club-1", "other", director)).toBeNull();
    p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1", updatedAt: new Date(V), title: "Empty", timeLimitMinutes: null, questions: [] });
    expect(await loadClubQuizForPractice("club-1", "quiz-1", director)).toBeNull();
  });

  it("counts quizzes for the Club tools tile", async () => {
    p.clubQuiz.count.mockResolvedValue(4);
    expect(await clubQuizzesStatus("club-1")).toEqual({ quizzes: 4 });
  });
});

describe("writing quizzes", () => {
  it("creates a quiz and its questions in order, attributed and audited with counts only", async () => {
    expect(await createClubQuiz("club-1", input, actor)).toEqual({ id: "quiz-1" });
    expect(p.clubQuiz.create.mock.calls[0]![0].data).toEqual({ organizationId: "club-1", title: "Synthetic quiz", timeLimitMinutes: 10, createdByAccountId: "account-1" });
    expect(p.clubQuizQuestion.createMany.mock.calls[0]![0].data).toEqual([
      { quizId: "quiz-1", position: 0, prompt: "Synthetic question one?", choices: ["A", "B", "C"], correctIndex: 1 },
      { quizId: "quiz-1", position: 1, prompt: "Synthetic question two?", choices: ["A", "B"], correctIndex: 0 },
    ]);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry).toMatchObject({ action: "CLUB_QUIZ_CREATED", entityType: "ClubQuiz", entityId: "quiz-1", metadata: { organizationId: "club-1", questionCount: 2, timeLimited: true, actorAttendeeAccountId: "account-1" } });
    expect(JSON.stringify(entry)).not.toContain("Synthetic question");
    expect(JSON.stringify(entry)).not.toContain("Synthetic quiz");
  });

  it("attributes staff acting as director to the staff user and the act-as", async () => {
    await createClubQuiz("club-1", input, { userId: "staff-1", actAsId: "act-1" });
    expect(p.clubQuiz.create.mock.calls[0]![0].data).toMatchObject({ createdByUserId: "staff-1" });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: expect.objectContaining({ actAsId: "act-1" }) });
  });

  it("refuses a club's 51st quiz", async () => {
    p.clubQuiz.count.mockResolvedValue(50);
    await expect(createClubQuiz("club-1", input, actor)).rejects.toMatchObject({ code: "LIMIT_REACHED" });
    expect(p.clubQuiz.create).not.toHaveBeenCalled();
  });

  it("replaces a quiz's questions, only for this club's quiz, and audits it", async () => {
    p.clubQuiz.findFirst.mockResolvedValue({ updatedAt: new Date(V2) });
    const saved = await replaceClubQuiz("club-1", "quiz-1", { ...input, timeLimitMinutes: null, version: V }, actor);
    expect(saved).toEqual({ version: V2 });
    expect(p.clubQuiz.updateMany).toHaveBeenCalledWith({ where: { id: "quiz-1", organizationId: "club-1", updatedAt: new Date(V) }, data: { title: "Synthetic quiz", timeLimitMinutes: null } });
    expect(p.clubQuizQuestion.deleteMany).toHaveBeenCalledWith({ where: { quizId: "quiz-1" } });
    expect(p.clubQuizQuestion.createMany).toHaveBeenCalledTimes(1);
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_QUIZ_UPDATED", metadata: expect.objectContaining({ timeLimited: false, questionCount: 2 }) }), expect.anything());
  });

  it("answers not found, and touches no questions, for another club's quiz", async () => {
    p.clubQuiz.updateMany.mockResolvedValue({ count: 0 });
    p.clubQuiz.findFirst.mockResolvedValue(null);
    await expect(replaceClubQuiz("club-1", "other", { ...input, version: V }, actor)).rejects.toMatchObject({ code: "QUIZ_NOT_FOUND" });
    expect(p.clubQuizQuestion.deleteMany).not.toHaveBeenCalled();
    p.clubQuiz.deleteMany.mockResolvedValue({ count: 0 });
    await expect(deleteClubQuiz("club-1", "other", actor)).rejects.toMatchObject({ code: "QUIZ_NOT_FOUND" });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a save made from an older copy and changes nothing", async () => {
    p.clubQuiz.updateMany.mockResolvedValue({ count: 0 });
    p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1" });
    await expect(replaceClubQuiz("club-1", "quiz-1", { ...input, version: V }, actor)).rejects.toMatchObject({ code: "CONFLICT" });
    expect(p.clubQuizQuestion.deleteMany).not.toHaveBeenCalled();
    expect(p.clubQuizQuestion.createMany).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("deletes a quiz scoped to the club and audits the count", async () => {
    await deleteClubQuiz("club-1", "quiz-1", actor);
    expect(p.clubQuiz.deleteMany).toHaveBeenCalledWith({ where: { id: "quiz-1", organizationId: "club-1" } });
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({ action: "CLUB_QUIZ_DELETED", metadata: expect.objectContaining({ questionsDeleted: 2 }) }), expect.anything());
  });
});

describe("a practice run", () => {
  beforeEach(() => {
    p.clubQuiz.findFirst.mockResolvedValue({ updatedAt: new Date(V), questions: [{ choices: ["A", "B", "C"], correctIndex: 1 }, { choices: ["A", "B"], correctIndex: 0 }] });
  });

  it("scores on the server and stores nothing: no write, no audit entry", async () => {
    const result = await scoreClubQuizPractice("club-1", "quiz-1", [1, 1], V, director);
    expect(result).toMatchObject({ correct: 1, total: 2, percent: 50 });
    expect(result.results).toEqual([{ chosenIndex: 1, correctIndex: 1, correct: true }, { chosenIndex: 1, correctIndex: 0, correct: false }]);
    expect(p.$transaction).not.toHaveBeenCalled();
    for (const table of [p.clubQuiz, p.clubQuizQuestion]) {
      for (const method of ["create", "createMany", "update", "updateMany", "upsert", "deleteMany"] as const) {
        expect((table as Record<string, { mock?: { calls: unknown[] } }>)[method]?.mock?.calls ?? []).toHaveLength(0);
      }
    }
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("looks only in this club for the quiz", async () => {
    await scoreClubQuizPractice("club-1", "quiz-1", [0, 0], V, director);
    expect(p.clubQuiz.findFirst.mock.calls[0]![0].where).toEqual({ id: "quiz-1", OR: [{ organizationId: "club-1" }, { organizationId: null, publishedAt: { not: null } }] });
  });

  it("answers not found for another club's quiz", async () => {
    p.clubQuiz.findFirst.mockResolvedValue(null);
    await expect(scoreClubQuizPractice("club-1", "other", [0, 0], V, director)).rejects.toMatchObject({ code: "QUIZ_NOT_FOUND" });
  });

  it("refuses answers that don't fit the quiz", async () => {
    await expect(scoreClubQuizPractice("club-1", "quiz-1", [0], V, director)).rejects.toBeInstanceOf(ClubQuizError);
    await expect(scoreClubQuizPractice("club-1", "quiz-1", [0, 2], V, director)).rejects.toMatchObject({ code: "ANSWERS_MISMATCH" });
  });

  it("refuses a run started on an older version of the quiz, scoring nothing", async () => {
    await expect(scoreClubQuizPractice("club-1", "quiz-1", [1, 0], V2, director)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("refuses a role that may not manage quizzes before reading the quiz", async () => {
    await expect(scoreClubQuizPractice("club-1", "quiz-1", [0, 0], V, clubCapabilities("REGISTRAR"))).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubQuiz.findFirst).not.toHaveBeenCalled();
  });
});
