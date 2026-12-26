import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Quiz share links, their public side and conference quizzes (#1702). Synthetic data only; the database, sign-in and audit
 * are mocked.
 */

const mocks = vi.hoisted(() => ({
  featureOn: vi.fn(),
  audit: vi.fn(),
  session: vi.fn(),
  isClubsAdmin: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    clubOptionalFeature: { findUnique: vi.fn() },
    clubQuiz: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    clubQuizQuestion: { createMany: vi.fn(), deleteMany: vi.fn() },
    clubQuizShare: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    clubRosterMember: { findFirst: vi.fn(), findMany: vi.fn() },
    clubUnit: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.featureOn }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.session }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/organizations/access", async () => {
  const { AccessDeniedError } = await vi.importActual<typeof import("@/modules/access/authorization")>("@/modules/access/authorization");
  return {
    requireClubsAdministration: async () => {
      const { user } = await mocks.session();
      if (!user) throw new AccessDeniedError("Sign in.", 401, "AUTHENTICATION_REQUIRED");
      if (user.globalRole !== "SYSTEM_ADMIN" && !(await mocks.isClubsAdmin(user.id))) throw new AccessDeniedError("No.", 403, "PERMISSION_DENIED");
      return user;
    },
  };
});

import { POST as ADMIN_CREATE } from "@/app/api/admin/club-quizzes/route";
import { DELETE as ADMIN_DELETE, PATCH as ADMIN_PUBLISH, PUT as ADMIN_SAVE } from "@/app/api/admin/club-quizzes/[quizId]/route";
import {
  SUBMIT_GRACE_SECONDS,
  createClubQuizShare,
  deleteClubQuizShare,
  hashQuizToken,
  loadClubQuizShareBoard,
  readPublicQuiz,
  startPublicQuiz,
  submitPublicQuiz,
} from "@/modules/club-quizzes/share";
import { loadClubQuizzes } from "@/modules/club-quizzes/repository";

const p = mocks.prisma;
const NOW = new Date("2026-11-12T12:00:00.000Z");
const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);
const TOKEN = "a".repeat(43);
const VERSION = new Date("2026-11-01T00:00:00.000Z");
const quizRow = {
  title: "Synthetic quiz", timeLimitMinutes: 10, updatedAt: VERSION,
  questions: [{ prompt: "First?", choices: ["A", "B"], correctIndex: 1 }, { prompt: "Second?", choices: ["C", "D"], correctIndex: 0 }],
};
const share = (extra: Record<string, unknown> = {}) => ({
  id: "share-1", organizationId: "club-1", quizId: "quiz-1", unitId: null, unitName: null,
  startedAt: null, quizVersion: null, submittedAt: null, correct: null, total: null,
  organization: { type: "CLUB", isActive: true },
  rosterMember: { status: "ACTIVE", organizationId: "club-1", clubYear: "2026-27", person: { firstName: "Testy", lastName: "Sample" } },
  ...extra,
});
const running = (extra: Record<string, unknown> = {}) => share({ startedAt: NOW, quizVersion: VERSION, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.featureOn.mockResolvedValue(true);
  mocks.isClubsAdmin.mockResolvedValue(false);
  p.$transaction.mockImplementation(async (work: (tx: typeof p) => Promise<unknown>) => work(p));
  p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "on" });
  p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1", ...quizRow });
  p.clubQuizShare.findUnique.mockResolvedValue(share());
  p.clubQuizShare.updateMany.mockResolvedValue({ count: 1 });
  p.clubQuizShare.create.mockResolvedValue({ id: "share-1" });
  p.clubRosterMember.findFirst.mockResolvedValue({ id: "member-1" });
});

describe("making and removing links", () => {
  it("stores only the token's hash, replaces an unused link and audits ids only", async () => {
    const link = await createClubQuizShare("club-1", "quiz-1", { rosterMemberId: "member-1" }, "account-1", NOW);
    const token = /\/quiz\/([A-Za-z0-9_-]{43})$/.exec(link.url)![1]!;
    const data = p.clubQuizShare.create.mock.calls[0]![0].data;
    expect(data.tokenHash).toBe(hashQuizToken(token));
    expect(JSON.stringify(data)).not.toContain(token);
    expect(p.clubQuizShare.deleteMany).toHaveBeenCalledWith({ where: { organizationId: "club-1", quizId: "quiz-1", startedAt: null, submittedAt: null, rosterMemberId: "member-1" } });
    const entry = mocks.audit.mock.calls[0]![0];
    expect(entry.action).toBe("CLUB_QUIZ_LINK_CREATED");
    expect(JSON.stringify(entry)).not.toContain(token);
    expect(JSON.stringify(entry)).not.toContain("Synthetic quiz");
    expect(p.clubRosterMember.findFirst.mock.calls[0]![0].where).toMatchObject({ id: "member-1", organizationId: "club-1", status: "ACTIVE" });
  });

  it("refuses a person or unit that is not this club's, and a club with quizzes off", async () => {
    p.clubRosterMember.findFirst.mockResolvedValue(null);
    await expect(createClubQuizShare("club-1", "quiz-1", { rosterMemberId: "other" }, "account-1", NOW)).rejects.toMatchObject({ code: "TARGET_NOT_FOUND" });
    p.clubUnit.findFirst.mockResolvedValue(null);
    await expect(createClubQuizShare("club-1", "quiz-1", { unitId: "other" }, "account-1", NOW)).rejects.toMatchObject({ code: "TARGET_NOT_FOUND" });
    p.clubOptionalFeature.findUnique.mockResolvedValue(null);
    await expect(createClubQuizShare("club-1", "quiz-1", { rosterMemberId: "member-1" }, "account-1", NOW)).rejects.toMatchObject({ code: "FEATURE_OFF" });
    expect(p.clubQuizShare.create).not.toHaveBeenCalled();
  });

  it("audits turning a link off and deleting a result as different actions, within this club only", async () => {
    const row = { startedAt: null, quiz: { timeLimitMinutes: 10 } };
    p.clubQuizShare.findFirst.mockResolvedValueOnce({ ...row, submittedAt: null }).mockResolvedValueOnce({ ...row, submittedAt: NOW }).mockResolvedValueOnce(null);
    await deleteClubQuizShare("club-1", "quiz-1", "share-1", "account-1");
    await deleteClubQuizShare("club-1", "quiz-1", "share-1", "account-1");
    await expect(deleteClubQuizShare("club-1", "quiz-1", "share-2", "account-1")).rejects.toMatchObject({ code: "QUIZ_NOT_FOUND" });
    expect(mocks.audit.mock.calls.map((call) => call[0].action)).toEqual(["CLUB_QUIZ_LINK_REVOKED", "CLUB_QUIZ_RESULT_DELETED"]);
    expect(p.clubQuizShare.findFirst.mock.calls[0]![0].where).toEqual({ id: "share-1", quizId: "quiz-1", organizationId: "club-1" });
  });

  it("names results for the director, and shows a removed member as such", async () => {
    p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1", title: "Synthetic quiz" });
    p.clubRosterMember.findMany.mockResolvedValue([]);
    p.clubUnit.findMany.mockResolvedValue([]);
    p.clubQuizShare.findMany.mockResolvedValue([
      { id: "a", unitId: null, unitName: null, rosterMemberId: "m", createdAt: NOW, startedAt: NOW, submittedAt: NOW, correct: 1, total: 2, rosterMember: { person: null } },
      { id: "b", unitId: null, unitName: "Eagles", rosterMemberId: null, createdAt: NOW, startedAt: NOW, submittedAt: NOW, correct: null, total: null, rosterMember: null },
    ]);
    const board = (await loadClubQuizShareBoard("club-1", "quiz-1", NOW))!;
    expect(board.results.map((row) => row.participant).sort()).toEqual(["Removed member", "Unit: Eagles"]);
    mocks.featureOn.mockResolvedValue(false);
    expect(await loadClubQuizShareBoard("club-1", "quiz-1", NOW)).toBeNull();
  });
});

describe("a withdrawn conference quiz, started attempts and old links", () => {
  const boardRow = (extra: Record<string, unknown>) => ({
    id: "a", unitId: null, unitName: null, rosterMemberId: "m", createdAt: NOW, startedAt: null, submittedAt: null, correct: null, total: null,
    rosterMember: { clubYear: "2026-27", person: { firstName: "Testy", lastName: "Sample" } }, unit: null, ...extra,
  });
  beforeEach(() => {
    p.clubRosterMember.findMany.mockResolvedValue([]);
    p.clubUnit.findMany.mockResolvedValue([]);
  });

  it("still opens its links and results for a club that has some, and takes no new link", async () => {
    p.clubQuiz.findFirst.mockResolvedValueOnce({ id: "quiz-1", title: "Synthetic quiz", organizationId: null, publishedAt: null, timeLimitMinutes: null });
    p.clubQuizShare.findMany.mockResolvedValue([boardRow({ startedAt: NOW, submittedAt: NOW, correct: 1, total: 2 })]);
    const board = (await loadClubQuizShareBoard("club-1", "quiz-1", NOW))!;
    expect(board.quiz.withdrawn).toBe(true);
    expect(board.results).toHaveLength(1);
    expect(p.clubQuiz.findFirst.mock.calls[0]![0].where.OR).toContainEqual({ organizationId: null, shares: { some: { organizationId: "club-1", OR: [{ submittedAt: { not: null } }, { rosterMemberId: { not: null } }, { unitId: { not: null } }] } } });

    const listed = { id: "quiz-1", organizationId: null, publishedAt: null, title: "Synthetic quiz", timeLimitMinutes: null, _count: { questions: 1 } };
    p.clubQuiz.findMany.mockResolvedValue([listed]);
    const list = (await loadClubQuizzes("club-1", { editProfile: true }))!;
    expect(list.conference).toEqual([expect.objectContaining({ id: "quiz-1", withdrawn: true })]);

    // New links are looked up among the quizzes the club can use, which a withdrawn one is not.
    p.clubQuiz.findFirst.mockResolvedValueOnce(null);
    await expect(createClubQuizShare("club-1", "quiz-1", { rosterMemberId: "member-1" }, "account-1", NOW)).rejects.toMatchObject({ code: "QUIZ_NOT_FOUND" });
    expect(JSON.stringify(p.clubQuiz.findFirst.mock.lastCall![0].where)).not.toContain("shares");
  });

  it("replaces only a link nobody has started", async () => {
    await createClubQuizShare("club-1", "quiz-1", { rosterMemberId: "member-1" }, "account-1", NOW);
    expect(p.clubQuizShare.deleteMany.mock.calls[0]![0].where).toMatchObject({ startedAt: null, submittedAt: null });
  });

  it("shows an attempt past its limit as run out, and a past year's link as such", async () => {
    p.clubQuiz.findFirst.mockResolvedValue({ id: "quiz-1", title: "Synthetic quiz", organizationId: "club-1", publishedAt: null, timeLimitMinutes: 10 });
    p.clubQuizShare.findMany.mockResolvedValue([
      boardRow({ id: "out", startedAt: NOW }),
      boardRow({ id: "old", rosterMember: { clubYear: "2025-26", person: null } }),
    ]);
    const board = (await loadClubQuizShareBoard("club-1", "quiz-1", later(600 + SUBMIT_GRACE_SECONDS + 1)))!;
    expect(board.results).toEqual([expect.objectContaining({ id: "out", correct: null, submittedAt: later(600).toISOString() })]);
    expect(board.links).toEqual([expect.objectContaining({ id: "old", status: "From a past club year" })]);
  });

  it("does not open an unsent link from a past club year", async () => {
    p.clubQuizShare.findUnique.mockResolvedValue(share({ rosterMember: { status: "ACTIVE", organizationId: "club-1", clubYear: "2025-26" } }));
    expect(await readPublicQuiz(TOKEN, NOW)).toBeNull();
    await expect(startPublicQuiz(TOKEN, NOW)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
  });
});

describe("the public link", () => {
  it("shows the title and the unit name only, never a person's name or a question", async () => {
    const view = await readPublicQuiz(TOKEN, NOW);
    expect(view).toEqual({ title: "Synthetic quiz", teamName: null, questionCount: 2, timeLimitMinutes: 10, state: "ready" });
    p.clubQuizShare.findUnique.mockResolvedValue(share({ unitId: "unit-1", unitName: "Eagles", rosterMember: null, unit: { clubYear: "2026-27" } }));
    const team = await readPublicQuiz(TOKEN, NOW);
    expect(team!.teamName).toBe("Eagles");
    for (const shown of [view, team]) expect(JSON.stringify(shown)).not.toMatch(/Testy|Sample|First\?/);
  });

  it.each([
    ["an unknown token", () => p.clubQuizShare.findUnique.mockResolvedValue(null)],
    ["quizzes off", () => mocks.featureOn.mockResolvedValue(false)],
    ["an inactive club", () => p.clubQuizShare.findUnique.mockResolvedValue(share({ organization: { type: "CLUB", isActive: false } }))],
    ["a removed member", () => p.clubQuizShare.findUnique.mockResolvedValue(share({ rosterMember: { status: "REMOVED", organizationId: "club-1", clubYear: "2026-27" } }))],
    ["a deleted unit", () => p.clubQuizShare.findUnique.mockResolvedValue(share({ rosterMember: null }))],
    ["a quiz the club can no longer use", () => p.clubQuiz.findFirst.mockResolvedValue(null)],
  ])("is not there for %s", async (_label, setUp) => {
    setUp();
    expect(await readPublicQuiz(TOKEN, NOW)).toBeNull();
    await expect(startPublicQuiz(TOKEN, NOW)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE", status: 404 });
    await expect(submitPublicQuiz(TOKEN, [1, 0], NOW)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
  });

  it("never looks up a badly formed token", async () => {
    expect(await readPublicQuiz("short", NOW)).toBeNull();
    expect(p.clubQuizShare.findUnique).not.toHaveBeenCalled();
  });

  it("starts the clock once and sends no right answer", async () => {
    const run = await startPublicQuiz(TOKEN, NOW);
    expect(run).toEqual({ secondsRemaining: 600, questions: [{ prompt: "First?", choices: ["A", "B"] }, { prompt: "Second?", choices: ["C", "D"] }] });
    expect(JSON.stringify(run)).not.toContain("correct");
    expect(p.clubQuizShare.updateMany.mock.calls[0]![0].data).toEqual({ startedAt: NOW, quizVersion: VERSION });
    p.clubQuizShare.findUnique.mockResolvedValue(running());
    expect((await startPublicQuiz(TOKEN, later(100))).secondsRemaining).toBe(500);
    expect(p.clubQuizShare.updateMany).toHaveBeenCalledTimes(1);
  });

  it("scores on the server, returns the score only and counts one attempt", async () => {
    p.clubQuizShare.findUnique.mockResolvedValue(running());
    expect(await submitPublicQuiz(TOKEN, [1, 1], later(60))).toEqual({ correct: 1, total: 2 });
    expect(p.clubQuizShare.updateMany).toHaveBeenCalledWith({ where: { id: "share-1", submittedAt: null }, data: { submittedAt: later(60), correct: 1, total: 2 } });
    p.clubQuizShare.updateMany.mockResolvedValue({ count: 0 });
    await expect(submitPublicQuiz(TOKEN, [1, 0], later(61))).rejects.toMatchObject({ code: "USED" });
    p.clubQuizShare.findUnique.mockResolvedValue(running({ submittedAt: later(60), correct: 1, total: 2 }));
    await expect(submitPublicQuiz(TOKEN, [1, 0], later(62))).rejects.toMatchObject({ code: "USED" });
    await expect(startPublicQuiz(TOKEN, later(62))).rejects.toMatchObject({ code: "USED" });
    expect(await readPublicQuiz(TOKEN, later(62))).toMatchObject({ state: "finished", correct: 1, total: 2 });
  });

  it("enforces the time limit on the server, spending the link with nothing scored", async () => {
    p.clubQuizShare.findUnique.mockResolvedValue(running());
    expect(await submitPublicQuiz(TOKEN, [1, 0], later(600 + SUBMIT_GRACE_SECONDS))).toEqual({ correct: 2, total: 2 });
    p.clubQuizShare.updateMany.mockClear();
    const late = later(600 + SUBMIT_GRACE_SECONDS + 1);
    await expect(submitPublicQuiz(TOKEN, [1, 0], late)).rejects.toMatchObject({ code: "TIME_UP" });
    expect(p.clubQuizShare.updateMany).toHaveBeenCalledWith({ where: { id: "share-1", submittedAt: null }, data: { submittedAt: late } });
    await expect(startPublicQuiz(TOKEN, later(601))).rejects.toMatchObject({ code: "TIME_UP" });
    expect(await readPublicQuiz(TOKEN, late)).toMatchObject({ state: "timedOut" });
  });

  it("refuses answers before a start, after the quiz changed, and ones that don't fit", async () => {
    await expect(submitPublicQuiz(TOKEN, [1, 0], NOW)).rejects.toMatchObject({ code: "NOT_STARTED" });
    p.clubQuizShare.findUnique.mockResolvedValue(running({ quizVersion: new Date("2026-10-01T00:00:00Z") }));
    await expect(submitPublicQuiz(TOKEN, [1, 0], later(1))).rejects.toMatchObject({ code: "QUIZ_CHANGED" });
    p.clubQuizShare.findUnique.mockResolvedValue(running());
    await expect(submitPublicQuiz(TOKEN, [1], later(1))).rejects.toMatchObject({ code: "ANSWERS_MISMATCH" });
    expect(p.clubQuizShare.updateMany).not.toHaveBeenCalled();
  });
});

describe("conference quiz routes", () => {
  const body = { title: "Synthetic conference quiz", timeLimitMinutes: null, questions: [{ prompt: "Q?", choices: ["A", "B"], correctIndex: 0 }] };
  const request = (method: string, data?: unknown) => new Request("https://events.imsda.test/api/admin/club-quizzes", { method, ...(data ? { body: JSON.stringify(data) } : {}) });
  const params = { params: Promise.resolve({ quizId: "quiz-9" }) };
  const calls = () => [
    ADMIN_CREATE(request("POST", body)),
    ADMIN_SAVE(request("PUT", { ...body, version: VERSION.toISOString() }), params),
    ADMIN_PUBLISH(request("PATCH", { published: true }), params),
    ADMIN_DELETE(request("DELETE"), params),
  ];

  beforeEach(() => {
    p.clubQuiz.count.mockResolvedValue(0);
    p.clubQuiz.create.mockResolvedValue({ id: "quiz-9" });
    p.clubQuiz.updateMany.mockResolvedValue({ count: 1 });
    p.clubQuiz.deleteMany.mockResolvedValue({ count: 1 });
    p.clubQuiz.findFirst.mockResolvedValue({ publishedAt: null, updatedAt: VERSION });
  });

  it.each([["SYSTEM_ADMIN", false], [null, true]] as const)("lets staff with role %s / Clubs Administrator %s write, publish and delete", async (globalRole, clubsAdmin) => {
    mocks.session.mockResolvedValue({ user: { id: "staff-1", globalRole } });
    mocks.isClubsAdmin.mockResolvedValue(clubsAdmin);
    for (const response of await Promise.all(calls())) expect(response.status).toBeLessThan(300);
    expect(mocks.audit.mock.calls.map((call) => call[0].action).sort()).toEqual(["CLUB_QUIZ_CREATED", "CLUB_QUIZ_DELETED", "CLUB_QUIZ_PUBLISHED", "CLUB_QUIZ_UPDATED"]);
    // Only conference rows are ever touched: never a club's quiz.
    expect(p.clubQuiz.deleteMany).toHaveBeenCalledWith({ where: { id: "quiz-9", organizationId: null } });
    expect(p.clubQuizShare.findMany).not.toHaveBeenCalled();
  });

  it("publishes only the version it read, and refuses when the quiz changed meanwhile", async () => {
    mocks.session.mockResolvedValue({ user: { id: "staff-1", globalRole: "SYSTEM_ADMIN" } });
    const publish = () => ADMIN_PUBLISH(request("PATCH", { published: true }), params);
    expect((await publish()).status).toBe(200);
    expect(p.clubQuiz.updateMany.mock.calls[0]![0].where).toEqual({ id: "quiz-9", organizationId: null, updatedAt: VERSION, publishedAt: null });
    expect(p.clubQuiz.update).not.toHaveBeenCalled();
    mocks.audit.mockClear();
    p.clubQuiz.updateMany.mockResolvedValue({ count: 0 });
    expect((await publish()).status).toBe(409);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("refuses other staff and signed-out requests", async () => {
    mocks.session.mockResolvedValue({ user: { id: "staff-2", globalRole: null } });
    for (const response of await Promise.all(calls())) expect(response.status).toBe(403);
    mocks.session.mockResolvedValue({ user: null });
    for (const response of await Promise.all(calls())) expect(response.status).toBe(401);
    expect(p.clubQuiz.create).not.toHaveBeenCalled();
    expect(p.clubQuiz.deleteMany).not.toHaveBeenCalled();
  });
});
