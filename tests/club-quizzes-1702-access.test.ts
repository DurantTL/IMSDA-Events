import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can write and practice club quizzes (#1702): director, deputy, registrar, reporter, another club's director, an Area
 * Coordinator and staff (with and without an act-as), through the real club access check, on every page and route. Only
 * sign-in, directory, feature and repository lookups are mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  passkeysConfigured: vi.fn(),
  prisma: {
    attendeeMfaEnrollment: { findUnique: vi.fn() },
    attendeePasskey: { count: vi.fn() },
    attendeeSession: { findUnique: vi.fn() },
    organization: { findUnique: vi.fn() },
  },
  isClubFeatureEnabled: vi.fn(),
  createClubQuiz: vi.fn(),
  replaceClubQuiz: vi.fn(),
  deleteClubQuiz: vi.fn(),
  scoreClubQuizPractice: vi.fn(),
  createClubQuizShare: vi.fn(),
  deleteClubQuizShare: vi.fn(),
  loadClubQuizShareBoard: vi.fn(),
  loadClubQuizzes: vi.fn(),
  loadClubQuizForEdit: vi.fn(),
  loadClubQuizForPractice: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  rateLimit: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound, useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: mocks.passkeysConfigured }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubQuizRateLimit: mocks.rateLimit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/club-quizzes/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-quizzes/repository")>("@/modules/club-quizzes/repository");
  return {
    ...actual,
    createClubQuiz: mocks.createClubQuiz,
    replaceClubQuiz: mocks.replaceClubQuiz,
    deleteClubQuiz: mocks.deleteClubQuiz,
    scoreClubQuizPractice: mocks.scoreClubQuizPractice,
    loadClubQuizzes: mocks.loadClubQuizzes,
    loadClubQuizForEdit: mocks.loadClubQuizForEdit,
    loadClubQuizForPractice: mocks.loadClubQuizForPractice,
  };
});

vi.mock("@/modules/club-quizzes/share", () => ({
  createClubQuizShare: mocks.createClubQuizShare,
  deleteClubQuizShare: mocks.deleteClubQuizShare,
  loadClubQuizShareBoard: mocks.loadClubQuizShareBoard,
}));

import ClubQuizResultsPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/quizzes/[quizId]/results/page";
import { POST as LINK } from "@/app/api/attendee/clubs/[organizationId]/quizzes/[quizId]/links/route";
import { DELETE as UNLINK } from "@/app/api/attendee/clubs/[organizationId]/quizzes/[quizId]/links/[shareId]/route";
import ClubQuizzesPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/quizzes/page";
import NewClubQuizPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/quizzes/new/page";
import EditClubQuizPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/quizzes/[quizId]/page";
import PracticeClubQuizPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/quizzes/[quizId]/practice/page";
import { POST } from "@/app/api/attendee/clubs/[organizationId]/quizzes/route";
import { DELETE, PUT } from "@/app/api/attendee/clubs/[organizationId]/quizzes/[quizId]/route";
import { POST as PRACTICE } from "@/app/api/attendee/clubs/[organizationId]/quizzes/[quizId]/practice/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const quizParams = { params: Promise.resolve({ organizationId: "club-1", quizId: "quiz-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/quizzes";
const json = (method: string, path: string, body?: unknown) => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const V = "2026-11-12T12:00:00.000Z";
const quiz = { title: "Synthetic quiz", timeLimitMinutes: 10, questions: [{ prompt: "Synthetic question?", choices: ["A", "B", "C"], correctIndex: 1 }] };
const scored = { correct: 1, total: 1, percent: 100, results: [{ chosenIndex: 1, correctIndex: 1, correct: true }] };
const list = { quizzes: [{ id: "quiz-1", title: "Synthetic quiz", timeLimitMinutes: 10, questionCount: 1 }], conference: [] };
const editable = { id: "quiz-1", version: V, ...quiz };
const practicable = { id: "quiz-1", version: V, title: "Synthetic quiz", timeLimitMinutes: 10, questions: [{ prompt: "Synthetic question?", choices: ["A", "B", "C"] }] };

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.prisma.attendeeMfaEnrollment.findUnique.mockResolvedValue({ status: "ACTIVE" });
  mocks.prisma.attendeePasskey.count.mockResolvedValue(0);
  mocks.prisma.attendeeSession.findUnique.mockResolvedValue({ secondFactorVerifiedAt: new Date() });
}

function actingAsDirector(organizationId = "club-1", extra: Record<string, unknown> = {}) {
  mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId, userId: "staff-1", staffSessionId: "s", actAsId: "act-1", ...extra });
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders", parentOrganization: null });
}

function staffNotActing() {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T12:00:00.000Z"));
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.passkeysConfigured.mockResolvedValue(false);
  mocks.isClubFeatureEnabled.mockResolvedValue(true);
  mocks.createClubQuiz.mockResolvedValue({ id: "quiz-1" });
  mocks.replaceClubQuiz.mockResolvedValue({ version: V });
  mocks.deleteClubQuiz.mockResolvedValue(undefined);
  mocks.scoreClubQuizPractice.mockResolvedValue(scored);
  const gate = (value: unknown) => async (...args: unknown[]) => ((args[args.length - 1] as { editProfile: boolean }).editProfile ? value : null);
  mocks.loadClubQuizzes.mockImplementation(gate(list));
  mocks.loadClubQuizForEdit.mockImplementation(gate(editable));
  mocks.loadClubQuizForPractice.mockImplementation(gate(practicable));
});

/** Every route, as [name, call, the mock that must stay untouched when refused]. */
const routes = [
  ["create", () => POST(json("POST", "", quiz), params), () => mocks.createClubQuiz],
  ["save", () => PUT(json("PUT", "/quiz-1", { ...quiz, version: V }), quizParams), () => mocks.replaceClubQuiz],
  ["delete", () => DELETE(json("DELETE", "/quiz-1"), quizParams), () => mocks.deleteClubQuiz],
  ["practice", () => PRACTICE(json("POST", "/quiz-1/practice", { answers: [1], version: V }), quizParams), () => mocks.scoreClubQuizPractice],
] as const;

describe.each(routes)("the %s route", (_name, call, repo) => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s through, attributed to their own account", async (role) => {
    signedInAs(role);
    const response = await call();
    expect(response.status).toBeLessThan(300);
    expect(repo()).toHaveBeenCalledTimes(1);
    expect(repo().mock.calls[0]![0]).toBe("club-1");
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 and does nothing", async (role) => {
    signedInAs(role);
    expect((await call()).status).toBe(403);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 404 to another club's director and to an Area Coordinator with no club role here", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect((await call()).status).toBe(404);
    signedInAs(null);
    expect((await call()).status).toBe(404);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to staff with no act-as, and to staff acting as another club's director", async () => {
    staffNotActing();
    expect((await call()).status).toBe(401);
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-2", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to staff acting as an Area Coordinator", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "AREA_COORDINATOR", organizationId: null, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("lets staff acting as this club's director through, by user and act-as, and marks a Clubs Administrator", async () => {
    actingAsDirector();
    expect((await call()).status).toBeLessThan(300);
    actingAsDirector("club-1", { viaClubsAdministrator: true });
    expect((await call()).status).toBeLessThan(300);
    expect(repo()).toHaveBeenCalledTimes(2);
    if (_name !== "practice") {
      expect(repo().mock.calls[0]).toContainEqual({ userId: "staff-1", actAsId: "act-1" });
      expect(repo().mock.calls[1]).toContainEqual({ userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true });
    }
  });

  it("answers 404 and does nothing while the club has not switched quizzes on", async () => {
    signedInAs("DIRECTOR");
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.isClubFeatureEnabled).toHaveBeenCalledWith("club-1", "club-quizzes");
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 429 when rate limited, before doing anything", async () => {
    signedInAs("DIRECTOR");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await call()).status).toBe(429);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin request before any check", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(new Response(null, { status: 403 }));
    expect((await call()).status).toBe(403);
    expect(mocks.currentStaffActingContext).not.toHaveBeenCalled();
  });
});

describe("what the routes accept", () => {
  it.each([
    ["no title", { ...quiz, title: " " }],
    ["no questions", { ...quiz, questions: [] }],
    ["one choice", { ...quiz, questions: [{ prompt: "Q?", choices: ["A"], correctIndex: 0 }] }],
    ["a right answer that is not a choice", { ...quiz, questions: [{ prompt: "Q?", choices: ["A", "B"], correctIndex: 5 }] }],
    ["a time limit as text", { ...quiz, timeLimitMinutes: "10" }],
    ["an extra field (a share link, a person)", { ...quiz, shareLink: true }],
  ])("answers 400 to saving a quiz with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", "", body), params)).status).toBe(400);
    expect((await PUT(json("PUT", "/quiz-1", { ...body, version: V }), quizParams)).status).toBe(400);
    expect(mocks.createClubQuiz).not.toHaveBeenCalled();
    expect(mocks.replaceClubQuiz).not.toHaveBeenCalled();
  });

  it("answers 400 to saving a change with no version, and returns the new version otherwise", async () => {
    signedInAs("DIRECTOR");
    expect((await PUT(json("PUT", "/quiz-1", quiz), quizParams)).status).toBe(400);
    expect(mocks.replaceClubQuiz).not.toHaveBeenCalled();
    const response = await PUT(json("PUT", "/quiz-1", { ...quiz, version: V }), quizParams);
    expect(await response.json()).toEqual({ updated: true, version: V });
    expect(mocks.replaceClubQuiz.mock.calls[0]![2].version).toBe(V);
  });

  it("passes trimmed text through", async () => {
    signedInAs("DIRECTOR");
    await POST(json("POST", "", { ...quiz, title: "  Synthetic   quiz " }), params);
    expect(mocks.createClubQuiz.mock.calls[0]![1].title).toBe("Synthetic quiz");
  });

  it.each([
    ["no answers", {}],
    ["an empty list", { answers: [] }],
    ["a text answer", { answers: ["1"] }],
    ["no version", { answers: [1] }],
    ["a name or a score", { answers: [1], version: V, name: "Someone", score: 100 }],
  ])("answers 400 to a practice run with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await PRACTICE(json("POST", "/quiz-1/practice", body), quizParams)).status).toBe(400);
    expect(mocks.scoreClubQuizPractice).not.toHaveBeenCalled();
  });

  it("returns the server's score for a practice run, never cached", async () => {
    signedInAs("DIRECTOR");
    const response = await PRACTICE(json("POST", "/quiz-1/practice", { answers: [1], version: V }), quizParams);
    expect(await response.json()).toEqual({ result: scored });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });

  it("maps the repository's refusals to 400, 404 and 409", async () => {
    signedInAs("DIRECTOR");
    const { ClubQuizError } = await import("@/modules/club-quizzes/repository");
    mocks.scoreClubQuizPractice.mockRejectedValueOnce(new ClubQuizError("ANSWERS_MISMATCH", "no"));
    expect((await PRACTICE(json("POST", "/quiz-1/practice", { answers: [1], version: V }), quizParams)).status).toBe(400);
    mocks.scoreClubQuizPractice.mockRejectedValueOnce(new ClubQuizError("QUIZ_NOT_FOUND", "no"));
    expect((await PRACTICE(json("POST", "/quiz-1/practice", { answers: [1], version: V }), quizParams)).status).toBe(404);
    mocks.replaceClubQuiz.mockRejectedValueOnce(new ClubQuizError("QUIZ_NOT_FOUND", "no"));
    expect((await PUT(json("PUT", "/quiz-1", { ...quiz, version: V }), quizParams)).status).toBe(404);
    mocks.deleteClubQuiz.mockRejectedValueOnce(new ClubQuizError("QUIZ_NOT_FOUND", "no"));
    expect((await DELETE(json("DELETE", "/quiz-1"), quizParams)).status).toBe(404);
    mocks.replaceClubQuiz.mockRejectedValueOnce(new ClubQuizError("CONFLICT", "changed"));
    expect((await PUT(json("PUT", "/quiz-1", { ...quiz, version: V }), quizParams)).status).toBe(409);
    mocks.scoreClubQuizPractice.mockRejectedValueOnce(new ClubQuizError("CONFLICT", "changed"));
    expect((await PRACTICE(json("POST", "/quiz-1/practice", { answers: [1], version: V }), quizParams)).status).toBe(409);
    mocks.createClubQuiz.mockRejectedValueOnce(new ClubQuizError("LIMIT_REACHED", "full"));
    expect((await POST(json("POST", "", quiz), params)).status).toBe(409);
  });
});

const pages = [
  ["the list", () => ClubQuizzesPage(params), () => mocks.loadClubQuizzes],
  ["the editor", () => EditClubQuizPage(quizParams), () => mocks.loadClubQuizForEdit],
  ["the practice page", () => PracticeClubQuizPage(quizParams), () => mocks.loadClubQuizForPractice],
] as const;

describe("the pages", () => {
  it("is named Quizzes", () => {
    expect(metadata.title).toBe("Quizzes");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows the list, the editor and the practice page to a club %s", async (role) => {
    signedInAs(role);
    const listHtml = renderToStaticMarkup((await ClubQuizzesPage(params)) as ReactElement);
    expect(listHtml).toContain("Synthetic quiz");
    expect(listHtml).toContain("1 question");
    expect(listHtml).toContain("10 minutes");
    expect(listHtml).toContain("not saved");
    const editHtml = renderToStaticMarkup((await EditClubQuizPage(quizParams)) as ReactElement);
    expect(editHtml).toContain("Synthetic question?");
    const practiceHtml = renderToStaticMarkup((await PracticeClubQuizPage(quizParams)) as ReactElement);
    expect(practiceHtml).toContain("Practice: Synthetic quiz");
    expect(practiceHtml).toContain("Start practice");
    expect(await NewClubQuizPage(params)).not.toBeNull();
  });

  it("never sends the practice page a right answer", async () => {
    signedInAs("DIRECTOR");
    const html = renderToStaticMarkup((await PracticeClubQuizPage(quizParams)) as ReactElement);
    expect(html).not.toContain("correctIndex");
    expect(JSON.stringify(practicable)).not.toContain("correctIndex");
  });

  it("shows the pages to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await ClubQuizzesPage(params)).not.toBeNull();
    expect(mocks.loadClubQuizzes).toHaveBeenCalledTimes(1);
  });

  it.each(pages)("is not found on %s for a registrar and for a club without quizzes on", async (_name, call, load) => {
    signedInAs("REGISTRAR");
    await expect(call()).rejects.toThrow("NEXT_NOT_FOUND");
    // A reporter has no roster section at all: the club's own "not part of your role" page, never a quiz.
    signedInAs("REPORTER");
    const refused = await call();
    expect(renderToStaticMarkup(refused as ReactElement)).toContain("isn&#x27;t part of your club role");
    signedInAs("DIRECTOR");
    load().mockResolvedValue(null);
    await expect(call()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("is not found on the new quiz page for a registrar and while the feature is off", async () => {
    signedInAs("REGISTRAR");
    await expect(NewClubQuizPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    signedInAs("DIRECTOR");
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    await expect(NewClubQuizPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each([
    ["another club's director", () => signedInAs("DIRECTOR", "club-2")],
    ["an Area Coordinator with no club role here", () => signedInAs(null)],
  ])("never opens a quiz page for %s", async (_label, setUp) => {
    setUp();
    for (const call of [() => ClubQuizzesPage(params), () => EditClubQuizPage(quizParams), () => PracticeClubQuizPage(quizParams), () => NewClubQuizPage(params)]) {
      let outcome: unknown = null;
      try { outcome = await call(); } catch (error) { outcome = error; }
      const html = outcome instanceof Error ? outcome.message : outcome === null ? "" : renderToStaticMarkup(outcome as ReactElement);
      expect(html).not.toContain("Synthetic quiz");
    }
    expect(mocks.loadClubQuizzes).not.toHaveBeenCalled();
    expect(mocks.loadClubQuizForEdit).not.toHaveBeenCalled();
    expect(mocks.loadClubQuizForPractice).not.toHaveBeenCalled();
  });

  it("loads nothing for staff acting as an Area Coordinator or with no act-as", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "AREA_COORDINATOR", organizationId: null, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubQuizzesPage(params)).toBeNull();
    staffNotActing();
    expect(await ClubQuizzesPage(params)).toBeNull();
    expect(mocks.loadClubQuizzes).not.toHaveBeenCalled();
  });
});


describe("share links and results belong to the club's own director and deputy only", () => {
  const shareParams = { params: Promise.resolve({ organizationId: "club-1", quizId: "quiz-1", shareId: "share-1" }) };
  const make = () => LINK(json("POST", "/quiz-1/links", { rosterMemberId: "member-1" }), quizParams);
  const remove = () => UNLINK(json("DELETE", "/quiz-1/links/share-1"), shareParams);
  const board = { quiz: { id: "quiz-1", title: "Synthetic quiz" }, members: [], units: [], links: [], results: [{ id: "share-1", participant: "Synthetic Person", correct: 1, total: 2, submittedAt: V }] };

  beforeEach(() => {
    mocks.createClubQuizShare.mockResolvedValue({ id: "share-1", url: "https://events.imsda.test/quiz/x" });
    mocks.deleteClubQuizShare.mockResolvedValue(undefined);
    mocks.loadClubQuizShareBoard.mockResolvedValue(board);
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s make and remove a link and read results", async (role) => {
    signedInAs(role);
    expect((await make()).status).toBe(201);
    expect(mocks.createClubQuizShare).toHaveBeenCalledWith("club-1", "quiz-1", { rosterMemberId: "member-1" }, "account-1");
    expect((await remove()).status).toBe(200);
    expect(mocks.deleteClubQuizShare).toHaveBeenCalledWith("club-1", "quiz-1", "share-1", "account-1");
    expect(renderToStaticMarkup((await ClubQuizResultsPage(quizParams)) as ReactElement)).toContain("Synthetic Person");
  });

  it.each([
    ["a registrar", () => signedInAs("REGISTRAR")],
    ["a reporter", () => signedInAs("REPORTER")],
    ["another club's director", () => signedInAs("DIRECTOR", "club-2")],
    ["an Area Coordinator with no club role here", () => signedInAs(null)],
    ["staff with no act-as", () => staffNotActing()],
    ["staff acting as this club's director", () => actingAsDirector()],
    ["a Clubs Administrator acting as this club's director", () => actingAsDirector("club-1", { viaClubsAdministrator: true })],
    // The real loader answers null while the feature is off (the share tests cover that).
    ["a club with quizzes off", () => { signedInAs("DIRECTOR"); mocks.isClubFeatureEnabled.mockResolvedValue(false); mocks.loadClubQuizShareBoard.mockResolvedValue(null); }],
  ])("refuses %s on every one of them", async (_label, setUp) => {
    setUp();
    expect((await make()).status).toBeGreaterThanOrEqual(401);
    expect((await remove()).status).toBeGreaterThanOrEqual(401);
    let outcome: unknown = null;
    try { outcome = await ClubQuizResultsPage(quizParams); } catch (error) { outcome = error; }
    const html = outcome instanceof Error ? outcome.message : outcome === null ? "" : renderToStaticMarkup(outcome as ReactElement);
    expect(html).not.toContain("Synthetic Person");
    expect(mocks.createClubQuizShare).not.toHaveBeenCalled();
    expect(mocks.deleteClubQuizShare).not.toHaveBeenCalled();
    // A club with quizzes off may call the loader, which answers null; nobody else reaches it.
    if (_label !== "a club with quizzes off") expect(mocks.loadClubQuizShareBoard).not.toHaveBeenCalled();
  });

  it.each([{}, { rosterMemberId: "m", unitId: "u" }, { name: "Someone" }])("answers 400 to a link for %j", async (body) => {
    signedInAs("DIRECTOR");
    expect((await LINK(json("POST", "/quiz-1/links", body), quizParams)).status).toBe(400);
    expect(mocks.createClubQuizShare).not.toHaveBeenCalled();
  });
});
