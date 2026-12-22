import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can manage club unit scoring (#494): director, deputy, registrar, reporter, another club's director, an Area Coordinator
 * and staff (with and without an act-as), through the real club access check, on the page and every route. Only sign-in,
 * directory, feature and repository lookups are mocked. Synthetic data only.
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
  createClubScoringItem: vi.fn(),
  updateClubScoringItem: vi.fn(),
  deleteClubScoringItem: vi.fn(),
  saveClubMeetingScores: vi.fn(),
  loadClubUnitScoring: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  rateLimit: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, notFound: mocks.notFound, useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: mocks.passkeysConfigured }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubUnitScoringRateLimit: mocks.rateLimit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/club-unit-scoring/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-unit-scoring/repository")>("@/modules/club-unit-scoring/repository");
  return {
    ...actual,
    createClubScoringItem: mocks.createClubScoringItem,
    updateClubScoringItem: mocks.updateClubScoringItem,
    deleteClubScoringItem: mocks.deleteClubScoringItem,
    saveClubMeetingScores: mocks.saveClubMeetingScores,
    loadClubUnitScoring: mocks.loadClubUnitScoring,
  };
});

import ClubUnitScoringPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/unit-scoring/page";
import { POST } from "@/app/api/attendee/clubs/[organizationId]/unit-scoring/items/route";
import { DELETE, PATCH } from "@/app/api/attendee/clubs/[organizationId]/unit-scoring/items/[itemId]/route";
import { PUT } from "@/app/api/attendee/clubs/[organizationId]/unit-scoring/meetings/[meetingNoteId]/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const itemParams = { params: Promise.resolve({ organizationId: "club-1", itemId: "item-1" }) };
const meetingParams = { params: Promise.resolve({ organizationId: "club-1", meetingNoteId: "note-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/unit-scoring";
const json = (method: string, path: string, body?: unknown) => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const pageData = {
  clubYear: "2026-27",
  items: [{ id: "i1", name: "Attendance", points: 5 }],
  units: [{ id: "u1", name: "Alpha Eagles" }],
  meetings: [{ id: "note-1", meetingDate: "2026-11-05", scored: true }],
  selectedMeetingId: "note-1",
  scores: { "u1:i1": 4 },
  maxPerMeeting: 5,
  rankings: [{ unitId: "u1", name: "Alpha Eagles", total: 4, meetings: 1, rank: 1 }],
};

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
  mocks.createClubScoringItem.mockResolvedValue({ id: "item-1" });
  mocks.updateClubScoringItem.mockResolvedValue(undefined);
  mocks.deleteClubScoringItem.mockResolvedValue(undefined);
  mocks.saveClubMeetingScores.mockResolvedValue({ id: "loan-1" });
  mocks.loadClubUnitScoring.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? pageData : null));
});

const item = { name: "Attendance", points: 5 };

/** Every write route, as [name, call, the mock that must stay untouched when refused]. */
const writes = [
  ["add", () => POST(json("POST", "/items", item), params), () => mocks.createClubScoringItem],
  ["change", () => PATCH(json("PATCH", "/items/item-1", { points: 6 }), itemParams), () => mocks.updateClubScoringItem],
  ["delete", () => DELETE(json("DELETE", "/items/item-1"), itemParams), () => mocks.deleteClubScoringItem],
  ["save scores", () => PUT(json("PUT", "/meetings/note-1", { scores: [{ unitId: "u1", itemId: "i1", points: 4 }] }), meetingParams), () => mocks.saveClubMeetingScores],
] as const;

describe.each(writes)("the %s route", (_name, call, repo) => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s through, attributed to their own account", async (role) => {
    signedInAs(role);
    const response = await call();
    expect(response.status).toBeLessThan(300);
    expect(repo()).toHaveBeenCalledTimes(1);
    expect(repo().mock.calls[0]![0]).toBe("club-1");
    expect(repo().mock.calls[0]!.find((argument) => argument && typeof argument === "object" && "accountId" in argument)).toEqual({ accountId: "account-1" });
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 and writes nothing", async (role) => {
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
    expect(repo().mock.calls[0]).toContainEqual({ userId: "staff-1", actAsId: "act-1" });
    actingAsDirector("club-1", { viaClubsAdministrator: true });
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[1]).toContainEqual({ userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true });
  });

  it("answers 404 and writes nothing while the club has not switched equipment on", async () => {
    signedInAs("DIRECTOR");
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.isClubFeatureEnabled).toHaveBeenCalledWith("club-1", "club-unit-scoring");
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 429 when rate limited, before writing", async () => {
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
    ["an empty name", { ...item, name: "  " }],
    ["a name over 60 characters", { ...item, name: "x".repeat(61) }],
    ["points of zero", { ...item, points: 0 }],
    ["points over 100", { ...item, points: 101 }],
    ["points as text", { ...item, points: "5" }],
    ["an extra field", { ...item, note: "late again" }],
  ])("answers 400 to adding an item with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", "/items", body), params)).status).toBe(400);
    expect(mocks.createClubScoringItem).not.toHaveBeenCalled();
  });

  it.each([
    ["a negative score", { scores: [{ unitId: "u1", itemId: "i1", points: -1 }] }],
    ["a fractional score", { scores: [{ unitId: "u1", itemId: "i1", points: 1.5 }] }],
    ["a note on a score", { scores: [{ unitId: "u1", itemId: "i1", points: 1, note: "Sam was rude" }] }],
    ["no scores list", {}],
    ["an extra top-level field", { scores: [], memberId: "m1" }],
  ])("answers 400 to saving scores with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await PUT(json("PUT", "/meetings/note-1", body), meetingParams)).status).toBe(400);
    expect(mocks.saveClubMeetingScores).not.toHaveBeenCalled();
  });

  it("passes the club id from the address, never from the body, and a trimmed name", async () => {
    signedInAs("DIRECTOR");
    await POST(json("POST", "/items", { name: "  Brought   Bible ", points: 5 }), params);
    expect(mocks.createClubScoringItem.mock.calls[0]![0]).toBe("club-1");
    expect(mocks.createClubScoringItem.mock.calls[0]![1]).toEqual({ name: "Brought Bible", points: 5 });
  });

  it("answers a concurrent duplicate (unique index) with 409 and a deleted unit or meeting (foreign key) with 404, never 500", async () => {
    signedInAs("DIRECTOR");
    const { Prisma } = await import("@prisma/client");
    const known = (code: string) => new Prisma.PrismaClientKnownRequestError("boom", { code, clientVersion: "test" });
    mocks.createClubScoringItem.mockRejectedValueOnce(known("P2002"));
    expect((await POST(json("POST", "/items", item), params)).status).toBe(409);
    mocks.saveClubMeetingScores.mockRejectedValueOnce(known("P2003"));
    expect((await PUT(json("PUT", "/meetings/note-1", { scores: [] }), meetingParams)).status).toBe(404);
  });

  it("maps the repository's refusals to 409, 400 and 404", async () => {
    signedInAs("DIRECTOR");
    const { ClubUnitScoringError } = await import("@/modules/club-unit-scoring/repository");
    mocks.createClubScoringItem.mockRejectedValueOnce(new ClubUnitScoringError("NAME_TAKEN", "taken"));
    expect((await POST(json("POST", "/items", item), params)).status).toBe(409);
    mocks.saveClubMeetingScores.mockRejectedValueOnce(new ClubUnitScoringError("SCORE_TOO_HIGH", "high"));
    expect((await PUT(json("PUT", "/meetings/note-1", { scores: [] }), meetingParams)).status).toBe(400);
    mocks.saveClubMeetingScores.mockRejectedValueOnce(new ClubUnitScoringError("MEETING_NOT_FOUND", "none"));
    expect((await PUT(json("PUT", "/meetings/note-1", { scores: [] }), meetingParams)).status).toBe(404);
    mocks.updateClubScoringItem.mockRejectedValueOnce(new ClubUnitScoringError("POINTS_BELOW_AWARDED", "below"));
    expect((await PATCH(json("PATCH", "/items/item-1", { points: 2 }), itemParams)).status).toBe(409);
  });
});

describe("the unit scoring page", () => {
  const searchParams = Promise.resolve({});
  const call = () => ClubUnitScoringPage({ ...params, searchParams });

  it("is named Unit scoring", () => {
    expect(metadata.title).toBe("Unit scoring");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows the page to a club %s, with the rankings", async (role) => {
    signedInAs(role);
    const html = renderToStaticMarkup((await call()) as ReactElement);
    expect(html).toContain("Unit rankings, 2026-27");
    expect(html).toContain("Alpha Eagles");
    expect(html).toContain("Attendance");
  });

  it("passes the meeting from the address to the loader, only as text", async () => {
    signedInAs("DIRECTOR");
    await ClubUnitScoringPage({ ...params, searchParams: Promise.resolve({ meeting: "note-1" }) });
    expect(mocks.loadClubUnitScoring.mock.calls[0]![2]).toBe("note-1");
    await ClubUnitScoringPage({ ...params, searchParams: Promise.resolve({ meeting: ["a", "b"] }) });
    expect(mocks.loadClubUnitScoring.mock.calls[1]![2]).toBeUndefined();
  });

  it("shows the page to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await call()).not.toBeNull();
    expect(mocks.loadClubUnitScoring).toHaveBeenCalledTimes(1);
  });

  it("is not found when the club has not switched it on, and for a registrar", async () => {
    signedInAs("DIRECTOR");
    mocks.loadClubUnitScoring.mockResolvedValue(null);
    await expect(call()).rejects.toThrow("NEXT_NOT_FOUND");
    signedInAs("REGISTRAR");
    mocks.loadClubUnitScoring.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? pageData : null));
    await expect(call()).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("shows a reporter the closed-section screen and loads nothing", async () => {
    signedInAs("REPORTER");
    expect(renderToStaticMarkup((await call()) as ReactElement)).toContain("isn&#x27;t part of your club role");
    expect(mocks.loadClubUnitScoring).not.toHaveBeenCalled();
  });

  it.each([
    ["another club's director", () => signedInAs("DIRECTOR", "club-2")],
    ["an Area Coordinator", () => signedInAs(null)],
    ["staff who are not acting", staffNotActing],
  ])("loads nothing for %s", async (_name, arrange) => {
    arrange();
    expect(await call()).toBeNull();
    expect(mocks.loadClubUnitScoring).not.toHaveBeenCalled();
  });

  it("loads nothing for staff acting as an Area Coordinator", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "AREA_COORDINATOR", organizationId: null, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await call()).toBeNull();
    expect(mocks.loadClubUnitScoring).not.toHaveBeenCalled();
  });
});

describe("a person whose record was anonymized", () => {
  it("is not an actor on any route: an erased account has no session, so the sign-in answers 401 and nothing is written", async () => {
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    mocks.listDirectedClubs.mockResolvedValue([]);
    for (const [, call, repo] of writes) {
      expect((await call()).status).toBe(401);
      expect(repo()).not.toHaveBeenCalled();
    }
  });
});
