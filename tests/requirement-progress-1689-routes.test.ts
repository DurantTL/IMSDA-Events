import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can use requirement tracking (#1689): director, deputy and registrar through the real honors edit gate; a reporter,
 * another club's director, an Area Coordinator and staff without an act-as are turned away before anything is read or
 * written; and a club that has not switched the tool on gets a 404. Only sign-in, directory and repository calls are mocked.
 * Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  currentAreaCoordinator: vi.fn(),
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
  loadRequirementProgress: vi.fn(),
  tickRequirement: vi.fn(),
  untickRequirement: vi.fn(),
  completeHonorFromRequirements: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({ redirect: vi.fn(), notFound: vi.fn() }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/organizations/area-coordinators", () => ({ currentAreaCoordinator: mocks.currentAreaCoordinator, currentAreaCoordinatorMaySeeClub: vi.fn() }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: mocks.passkeysConfigured }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/requirement-progress/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/requirement-progress/repository")>("@/modules/requirement-progress/repository");
  return {
    ...actual,
    loadRequirementProgress: mocks.loadRequirementProgress,
    tickRequirement: mocks.tickRequirement,
    untickRequirement: mocks.untickRequirement,
    completeHonorFromRequirements: mocks.completeHonorFromRequirements,
  };
});

import { DELETE, GET, POST } from "@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/honor-requirements/[honorId]/route";
import { POST as COMPLETE } from "@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/honor-requirements/[honorId]/complete/route";
import { RequirementProgressError } from "@/modules/requirement-progress/repository";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1", memberId: "member-1", honorId: "honor-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/roster/member-1/honor-requirements/honor-1";
const send = (method: string, body?: unknown) => new Request(url, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const view = { honor: { id: "honor-1", name: "Knot Tying" }, memberName: "Ada Sample", status: "IN_PROGRESS", sections: [], total: 2, done: 0, percent: 0, canComplete: false, suggestedCompletionDate: null, today: "2026-12-07" };

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.currentAreaCoordinator.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.prisma.attendeeMfaEnrollment.findUnique.mockResolvedValue({ status: "ACTIVE" });
  mocks.prisma.attendeePasskey.count.mockResolvedValue(0);
  mocks.prisma.attendeeSession.findUnique.mockResolvedValue({ secondFactorVerifiedAt: new Date() });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-07T18:00:00.000Z"));
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.passkeysConfigured.mockResolvedValue(false);
  mocks.loadRequirementProgress.mockResolvedValue(view);
  mocks.tickRequirement.mockResolvedValue(undefined);
  mocks.untickRequirement.mockResolvedValue(undefined);
  mocks.completeHonorFromRequirements.mockResolvedValue(undefined);
});

const calls = [
  ["read", () => GET(send("GET"), params), () => mocks.loadRequirementProgress],
  ["tick", () => POST(send("POST", { requirementKey: "1", completedOn: "2026-12-01", note: "" }), params), () => mocks.tickRequirement],
  ["untick", () => DELETE(send("DELETE", { requirementKey: "1" }), params), () => mocks.untickRequirement],
  ["complete", () => COMPLETE(send("POST", {}), params), () => mocks.completeHonorFromRequirements],
] as const;

describe.each(calls)("the %s route", (_name, call, repo) => {
  it.each(["DIRECTOR", "DEPUTY", "REGISTRAR"] as const)("lets a club %s through, attributed to their own account", async (role) => {
    signedInAs(role);
    expect((await call()).status).toBeLessThan(300);
    expect(repo()).toHaveBeenCalledTimes(1);
    expect(repo().mock.calls[0]!.slice(0, 3)).toEqual(["club-1", "member-1", "honor-1"]);
    if (_name !== "read") expect(repo().mock.calls[0]).toContainEqual({ accountId: "account-1" });
  });

  it("refuses a reporter with 403", async () => {
    signedInAs("REPORTER");
    expect((await call()).status).toBe(403);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers MFA_SETUP_REQUIRED when no authenticator or passkey is set up, before anything is read or written", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.attendeeMfaEnrollment.findUnique.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "MFA_SETUP_REQUIRED" });
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers MFA_UNLOCK_REQUIRED when the roster has not been unlocked this session", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.attendeeSession.findUnique.mockResolvedValue({ secondFactorVerifiedAt: null });
    const response = await call();
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: "MFA_UNLOCK_REQUIRED" });
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 404 to another club's director and to an Area Coordinator, who has no club role here", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect((await call()).status).toBe(404);
    signedInAs(null);
    mocks.currentAreaCoordinator.mockResolvedValue({ id: "account-1" });
    expect((await call()).status).toBe(404);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("answers 401 to someone not signed in, and to staff with no act-as", async () => {
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await call()).status).toBe(401);
    expect(repo()).not.toHaveBeenCalled();
  });

  it("lets staff acting as this club's director through, by user and act-as", async () => {
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-1", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders", parentOrganization: null });
    expect((await call()).status).toBeLessThan(300);
    if (_name !== "read") expect(repo().mock.calls[0]).toContainEqual({ userId: "staff-1", actAsId: "act-1" });
  });

  it("answers 404 when the club has not switched requirement tracking on", async () => {
    signedInAs("DIRECTOR");
    repo().mockRejectedValue(new RequirementProgressError("FEATURE_OFF", "Requirement tracking isn't turned on for this club."));
    const response = await call();
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "FEATURE_OFF" });
  });
});

describe("what the routes accept and say", () => {
  it("refuses a cross-origin write before any check", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(new Response(null, { status: 403 }));
    expect((await POST(send("POST", {}), params)).status).toBe(403);
    expect(mocks.currentStaffActingContext).not.toHaveBeenCalled();
  });

  it.each([
    ["a missing date", { requirementKey: "1" }],
    ["a malformed date", { requirementKey: "1", completedOn: "12/01/2026" }],
    ["a note over 300 characters", { requirementKey: "1", completedOn: "2026-12-01", note: "x".repeat(301) }],
    ["a signer in the body (the signer is always the signed-in leader)", { requirementKey: "1", completedOn: "2026-12-01", signedOffByAccountId: "account-9" }],
  ])("answers 400 to a tick with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(send("POST", body), params)).status).toBe(400);
    expect(mocks.tickRequirement).not.toHaveBeenCalled();
  });

  it("says plainly, with 403, when the leader is signing off their own or their child's requirement", async () => {
    signedInAs("DIRECTOR");
    mocks.tickRequirement.mockRejectedValue(new RequirementProgressError("SIGN_OFF_REFUSED", "You can't sign off your own requirements. Ask another leader in the club."));
    const response = await POST(send("POST", { requirementKey: "1", completedOn: "2026-12-01", note: "" }), params);
    expect(response.status).toBe(403);
    expect((await response.json()).message).toMatch(/Ask another leader/);
  });

  it("returns the refreshed requirements after a tick, an untick and a completion", async () => {
    signedInAs("DIRECTOR");
    const ticked = await POST(send("POST", { requirementKey: "1", completedOn: "2026-12-01", note: "" }), params);
    expect(ticked.status).toBe(201);
    expect(await ticked.json()).toMatchObject({ total: 2, percent: 0 });
    expect((await DELETE(send("DELETE", { requirementKey: "1" }), params)).status).toBe(200);
    expect((await COMPLETE(send("POST", {}), params)).status).toBe(201);
  });
});
