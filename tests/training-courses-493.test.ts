import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Volunteer training courses (#493): the public course link, giving a course, who may, and conference writing. Sample
 * data only; the database, sign-in and audit are mocked.
 */

const mocks = vi.hoisted(() => ({
  featureOn: vi.fn(),
  audit: vi.fn(),
  session: vi.fn(),
  isClubsAdmin: vi.fn(),
  rosterAccess: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    clubOptionalFeature: { findUnique: vi.fn() },
    trainingCourse: { findFirst: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    trainingCourseLesson: { createMany: vi.fn(), deleteMany: vi.fn() },
    trainingCourseQuestion: { createMany: vi.fn(), deleteMany: vi.fn() },
    trainingCourseLink: { findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() },
    trainingCourseCompletion: { create: vi.fn(), findMany: vi.fn(), findFirst: vi.fn(), deleteMany: vi.fn() },
    clubRosterMember: { findFirst: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.featureOn }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/club-rosters/access", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-rosters/access")>("@/modules/club-rosters/access");
  return { ...actual, requireRosterAccess: mocks.rosterAccess };
});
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

import { POST as ADMIN_CREATE } from "@/app/api/admin/club-courses/route";
import { POST as GIVE } from "@/app/api/attendee/clubs/[organizationId]/courses/[courseId]/links/route";
import { addMonths, completionText, passesCourse } from "@/modules/training-courses/domain";
import { loadPublicCourseQuiz, openPublicLesson, readPublicCourse, submitPublicCourseQuiz } from "@/modules/training-courses/public";
import { createCourseLink, deleteCourseCompletion, hashCourseToken } from "@/modules/training-courses/repository";

const p = mocks.prisma;
const NOW = new Date("2026-12-31T18:00:00.000Z");
const TOKEN = "c".repeat(43);
const VERSION = new Date("2026-12-01T00:00:00.000Z");
const course = {
  title: "Sample course", passPercent: 75, validMonths: 24, updatedAt: VERSION,
  lessons: [{ title: "Sample lesson one", body: "Sample text." }, { title: "Sample lesson two", body: "Sample text." }],
  questions: [{ prompt: "Sample one?", choices: ["A", "B"], correctIndex: 1 }, { prompt: "Sample two?", choices: ["C", "D"], correctIndex: 0 }],
};
const link = (extra: Record<string, unknown> = {}) => ({
  id: "link-1", organizationId: "club-1", courseId: "course-1", openedLessons: [], progressVersion: null, passedAt: null,
  organization: { type: "CLUB", isActive: true },
  rosterMember: { status: "ACTIVE", organizationId: "club-1", clubYear: "2026-27", attendeeType: "ADULT", personId: "person-1" },
  ...extra,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.featureOn.mockResolvedValue(true);
  mocks.isClubsAdmin.mockResolvedValue(false);
  p.$transaction.mockImplementation(async (work: (tx: typeof p) => Promise<unknown>) => work(p));
  p.clubOptionalFeature.findUnique.mockResolvedValue({ id: "on" });
  p.trainingCourse.findFirst.mockResolvedValue({ id: "course-1", ...course });
  p.trainingCourseLink.findUnique.mockResolvedValue(link());
  p.trainingCourseLink.updateMany.mockResolvedValue({ count: 1 });
  p.trainingCourseLink.create.mockResolvedValue({ id: "link-1" });
  p.trainingCourseCompletion.create.mockResolvedValue({ id: "done-1" });
  p.clubRosterMember.findFirst.mockResolvedValue({ id: "member-1" });
});

describe("pass mark and expiry", () => {
  it("never rounds a score up to the pass mark", () => {
    expect(passesCourse(2, 3, 67)).toBe(false);
    expect(passesCourse(3, 4, 75)).toBe(true);
  });
  it("adds months, keeping to the end of a shorter month", () => {
    expect(addMonths("2026-08-31", 6)).toBe("2027-02-28");
    expect(addMonths("2026-12-31", 24)).toBe("2028-12-31");
  });
  it("says when a pass has expired", () => {
    expect(completionText({ completedOn: "2024-01-01", expiresOn: "2025-01-01" }, "2026-12-31")).toContain("Expired");
    expect(completionText({ completedOn: "2026-01-01", expiresOn: null }, "2026-12-31")).toBe("Passed January 1, 2026.");
  });
});

describe("the public course link", () => {
  it("shows titles only, never a person or a lesson's text", async () => {
    const view = await readPublicCourse(TOKEN, NOW);
    expect(view).toEqual({ title: "Sample course", passPercent: 75, questionCount: 2, passedOn: null, lessons: [{ title: "Sample lesson one", opened: false }, { title: "Sample lesson two", opened: false }] });
    expect(p.trainingCourseLink.findUnique.mock.calls[0]![0].where).toEqual({ tokenHash: hashCourseToken(TOKEN) });
  });

  it.each([
    ["a turned-off link", () => p.trainingCourseLink.findUnique.mockResolvedValue(null)],
    ["courses switched off", () => mocks.featureOn.mockResolvedValue(false)],
    ["an unpublished course", () => p.trainingCourse.findFirst.mockResolvedValue(null)],
    ["an inactive club", () => p.trainingCourseLink.findUnique.mockResolvedValue(link({ organization: { type: "CLUB", isActive: false } }))],
    ["a past club year", () => p.trainingCourseLink.findUnique.mockResolvedValue(link({ rosterMember: { ...link().rosterMember, clubYear: "2025-26" } }))],
    ["a removed member", () => p.trainingCourseLink.findUnique.mockResolvedValue(link({ rosterMember: { ...link().rosterMember, status: "REMOVED", personId: null } }))],
    ["a youth", () => p.trainingCourseLink.findUnique.mockResolvedValue(link({ rosterMember: { ...link().rosterMember, attendeeType: "YOUTH" } }))],
  ])("is not found for %s", async (_name, arrange) => {
    arrange();
    expect(await readPublicCourse(TOKEN, NOW)).toBeNull();
    await expect(openPublicLesson(TOKEN, 0, NOW)).rejects.toMatchObject({ status: 404 });
  });

  it("returns a lesson and notes that it was opened", async () => {
    expect(await openPublicLesson(TOKEN, 1, NOW)).toEqual({ title: "Sample lesson two", body: "Sample text." });
    expect(p.trainingCourseLink.updateMany).toHaveBeenCalledWith({ where: { id: "link-1", passedAt: null }, data: { openedLessons: [1], progressVersion: VERSION } });
  });

  it("merges a lesson into what was opened since the link was read, keeping each once", async () => {
    p.trainingCourseLink.findUnique.mockResolvedValueOnce(link()).mockResolvedValueOnce({ openedLessons: [1], progressVersion: VERSION, passedAt: null });
    await openPublicLesson(TOKEN, 0, NOW);
    expect(p.$queryRaw).toHaveBeenCalled();
    expect(p.trainingCourseLink.updateMany.mock.calls[0]![0].data.openedLessons).toEqual([0, 1]);
  });

  it("is not a pass when the link was turned off while the quiz was being scored", async () => {
    p.trainingCourseLink.updateMany.mockResolvedValue({ count: 0 });
    p.trainingCourseLink.findUnique.mockResolvedValueOnce(link()).mockResolvedValueOnce(null);
    await expect(submitPublicCourseQuiz(TOKEN, [1, 0], VERSION.toISOString(), NOW)).rejects.toMatchObject({ code: "LINK_UNAVAILABLE" });
    expect(p.trainingCourseCompletion.create).not.toHaveBeenCalled();
  });

  it("sends the quiz without answers", async () => {
    const quiz = await loadPublicCourseQuiz(TOKEN, NOW);
    expect(JSON.stringify(quiz)).not.toContain("correctIndex");
  });

  it("records nothing for a failed attempt, so it can be tried again", async () => {
    expect(await submitPublicCourseQuiz(TOKEN, [1, 1], VERSION.toISOString(), NOW)).toEqual({ correct: 1, total: 2, passed: false });
    expect(p.trainingCourseCompletion.create).not.toHaveBeenCalled();
    expect(p.trainingCourseLink.updateMany).not.toHaveBeenCalled();
  });

  it("records one completion with its expiry on a pass, on the conference's date, audited with ids only", async () => {
    expect(await submitPublicCourseQuiz(TOKEN, [1, 0], VERSION.toISOString(), NOW)).toEqual({ correct: 2, total: 2, passed: true });
    expect(p.trainingCourseCompletion.create.mock.calls[0]![0].data).toMatchObject({
      organizationId: "club-1", personId: "person-1", courseTitle: "Sample course",
      completedOn: new Date("2026-12-31T00:00:00.000Z"), expiresOn: new Date("2028-12-31T00:00:00.000Z"),
    });
    expect(mocks.audit.mock.calls[0]![0].metadata).toEqual({ organizationId: "club-1", courseId: "course-1", personId: "person-1" });
  });

  it("does not record a second time when another request already claimed the pass", async () => {
    p.trainingCourseLink.updateMany.mockResolvedValue({ count: 0 });
    p.trainingCourseLink.findUnique.mockResolvedValueOnce(link()).mockResolvedValueOnce({ passedAt: NOW });
    await submitPublicCourseQuiz(TOKEN, [1, 0], VERSION.toISOString(), NOW);
    expect(p.trainingCourseCompletion.create).not.toHaveBeenCalled();
  });

  it("refuses a quiz the course changed under, and a link already passed", async () => {
    await expect(submitPublicCourseQuiz(TOKEN, [1, 0], new Date("2026-11-01").toISOString(), NOW)).rejects.toMatchObject({ code: "COURSE_CHANGED" });
    p.trainingCourseLink.findUnique.mockResolvedValue(link({ passedAt: NOW }));
    await expect(loadPublicCourseQuiz(TOKEN, NOW)).rejects.toMatchObject({ code: "PASSED" });
  });
});

describe("giving a course", () => {
  it("stores only the token's hash, for an adult or staff member of this year", async () => {
    const made = await createCourseLink("club-1", "course-1", "member-1", "account-1", NOW);
    const token = /\/course\/([A-Za-z0-9_-]{43})$/.exec(made.url)![1]!;
    expect(p.trainingCourseLink.create.mock.calls[0]![0].data.tokenHash).toBe(hashCourseToken(token));
    expect(JSON.stringify(p.trainingCourseLink.create.mock.calls)).not.toContain(token);
    expect(p.clubRosterMember.findFirst.mock.calls[0]![0].where).toMatchObject({ organizationId: "club-1", clubYear: "2026-27", status: "ACTIVE", attendeeType: { in: ["ADULT", "STAFF"] } });
    expect(mocks.audit.mock.calls[0]![0].metadata).toEqual({ organizationId: "club-1", courseId: "course-1", rosterMemberId: "member-1", actorAttendeeAccountId: "account-1" });
  });

  it("answers a second link made at the same moment as a conflict", async () => {
    p.trainingCourseLink.create.mockRejectedValue(Object.assign(new Error("Unique constraint"), { code: "P2002" }));
    await expect(createCourseLink("club-1", "course-1", "member-1", "account-1", NOW)).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("removes a wrong pass with the link it came from, audited with ids only", async () => {
    p.trainingCourseCompletion.findFirst.mockResolvedValue({ personId: "person-1", courseId: "course-1", completedOn: new Date("2026-12-31T00:00:00.000Z") });
    p.trainingCourseCompletion.deleteMany.mockResolvedValue({ count: 1 });
    p.trainingCourseLink.findMany.mockResolvedValue([{ id: "link-1", passedAt: NOW }, { id: "link-2", passedAt: new Date("2026-01-05T18:00:00.000Z") }]);
    await deleteCourseCompletion("club-1", "done-1", "account-1");
    expect(p.trainingCourseCompletion.deleteMany).toHaveBeenCalledWith({ where: { id: "done-1", organizationId: "club-1" } });
    expect(p.trainingCourseLink.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ["link-1"] }, organizationId: "club-1" } });
    expect(mocks.audit.mock.calls[0]![0].metadata).toEqual({ organizationId: "club-1", courseId: "course-1", personId: "person-1", actorAttendeeAccountId: "account-1" });
  });

  it("does not remove another club's pass", async () => {
    p.trainingCourseCompletion.findFirst.mockResolvedValue(null);
    await expect(deleteCourseCompletion("club-2", "done-1", "account-1")).rejects.toMatchObject({ code: "COURSE_NOT_FOUND" });
    expect(p.trainingCourseCompletion.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    ["staff acting as director", { kind: "STAFF_ACTING", userId: "u", actAsId: "a" }, { editProfile: true }, true],
    ["a registrar", { kind: "ATTENDEE", accountId: "account-1" }, { editProfile: false }, true],
    ["a club with courses off", { kind: "ATTENDEE", accountId: "account-1" }, { editProfile: true }, false],
  ])("answers 404 and writes nothing for %s", async (_name, actor, capabilities, on) => {
    mocks.rosterAccess.mockResolvedValue({ actor, capabilities });
    mocks.featureOn.mockResolvedValue(on);
    const response = await GIVE(new Request("https://events.imsda.test/x", { method: "POST", body: JSON.stringify({ rosterMemberId: "member-1" }) }), { params: Promise.resolve({ organizationId: "club-1", courseId: "course-1" }) });
    expect(response.status).toBe(404);
    expect(p.trainingCourseLink.create).not.toHaveBeenCalled();
  });
});

describe("conference writing", () => {
  const body = { title: "Sample course", passPercent: 80, validMonths: null, lessons: [{ title: "Sample lesson", body: "Sample text." }], questions: [{ prompt: "Sample?", choices: ["A", "B"], correctIndex: 0 }] };
  const post = () => ADMIN_CREATE(new Request("https://events.imsda.test/api/admin/club-courses", { method: "POST", body: JSON.stringify(body) }));

  it("is for system and Clubs Administrators only", async () => {
    mocks.session.mockResolvedValue({ user: { id: "u1", globalRole: null } });
    expect((await post()).status).toBe(403);
    expect(p.trainingCourse.create).not.toHaveBeenCalled();
    mocks.isClubsAdmin.mockResolvedValue(true);
    p.trainingCourse.count.mockResolvedValue(0);
    p.trainingCourse.create.mockResolvedValue({ id: "course-1" });
    expect((await post()).status).toBe(201);
    // A new course is a draft.
    expect(p.trainingCourse.create.mock.calls[0]![0].data).not.toHaveProperty("publishedAt");
  });
});
