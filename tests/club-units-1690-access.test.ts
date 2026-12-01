import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can manage club units (#1690): director, deputy, registrar, reporter, another club's director, an Area Coordinator and
 * staff (with and without an act-as), through the real club access check, on the page and every route. Only sign-in,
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
  createClubUnit: vi.fn(),
  updateClubUnit: vi.fn(),
  deleteClubUnit: vi.fn(),
  assignClubUnitMember: vi.fn(),
  loadClubUnits: vi.fn(),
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
vi.mock("@/modules/rate-limit/service", () => ({ checkClubUnitsRateLimit: mocks.rateLimit }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.isClubFeatureEnabled }));
vi.mock("@/modules/club-rosters/home-view", () => ({ yearLabel: (year: string) => year }));
vi.mock("@/modules/club-units/repository", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-units/repository")>("@/modules/club-units/repository");
  return {
    ...actual,
    createClubUnit: mocks.createClubUnit,
    updateClubUnit: mocks.updateClubUnit,
    deleteClubUnit: mocks.deleteClubUnit,
    assignClubUnitMember: mocks.assignClubUnitMember,
    loadClubUnits: mocks.loadClubUnits,
  };
});

import ClubUnitsPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/units/page";
import { POST } from "@/app/api/attendee/clubs/[organizationId]/units/route";
import { DELETE, PATCH } from "@/app/api/attendee/clubs/[organizationId]/units/[unitId]/route";
import { PUT } from "@/app/api/attendee/clubs/[organizationId]/units/assign/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const unitParams = { params: Promise.resolve({ organizationId: "club-1", unitId: "unit-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/units";
const json = (method: string, path: string, body?: unknown) => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const list = {
  clubYear: "2026-27",
  units: [{ id: "unit-1", name: "Blue Hawks", counselor: { id: "m9", name: "Dana Sample", typeLabel: "Adult" }, captain: null, scribe: null, members: [{ id: "m1", name: "Ann Example", typeLabel: "Youth" }] }],
  unplaced: [{ id: "m2", name: "Zed Sample", typeLabel: "Youth" }],
  people: [{ id: "m1", name: "Ann Example", typeLabel: "Youth" }, { id: "m2", name: "Zed Sample", typeLabel: "Youth" }, { id: "m9", name: "Dana Sample", typeLabel: "Adult" }],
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
  mocks.createClubUnit.mockResolvedValue({ id: "unit-1", name: "Blue Hawks" });
  mocks.updateClubUnit.mockResolvedValue(undefined);
  mocks.deleteClubUnit.mockResolvedValue({ unassigned: 1 });
  mocks.assignClubUnitMember.mockResolvedValue(undefined);
  mocks.loadClubUnits.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? list : null));
});

/** Every write route, as [name, call, the mock that must stay untouched when refused]. */
const writes = [
  ["create", () => POST(json("POST", "", { name: "Blue Hawks" }), params), () => mocks.createClubUnit],
  ["rename", () => PATCH(json("PATCH", "/unit-1", { name: "Red Hawks" }), unitParams), () => mocks.updateClubUnit],
  ["delete", () => DELETE(json("DELETE", "/unit-1"), unitParams), () => mocks.deleteClubUnit],
  ["place", () => PUT(json("PUT", "/assign", { memberId: "m1", unitId: "unit-1" }), params), () => mocks.assignClubUnitMember],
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

  it("lets staff acting as this club's director through, by user and act-as, and marks a Clubs Administrator", async () => {
    actingAsDirector();
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[0]).toContainEqual({ userId: "staff-1", actAsId: "act-1" });
    actingAsDirector("club-1", { viaClubsAdministrator: true });
    expect((await call()).status).toBeLessThan(300);
    expect(repo().mock.calls[1]).toContainEqual({ userId: "staff-1", actAsId: "act-1", viaClubsAdministrator: true });
  });

  it("answers 404 and writes nothing while the club has not switched units on", async () => {
    signedInAs("DIRECTOR");
    mocks.isClubFeatureEnabled.mockResolvedValue(false);
    expect((await call()).status).toBe(404);
    expect(mocks.isClubFeatureEnabled).toHaveBeenCalledWith("club-1", "club-units");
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
    ["an empty name", { name: "  " }],
    ["a name over 60 characters", { name: "x".repeat(61) }],
    ["a name with a control character", { name: "Blue\u0001Hawks" }],
    ["an extra field (no account, no login)", { name: "Blue Hawks", counselorAccountId: "account-9" }],
    ["no name", {}],
  ])("answers 400 to creating a unit with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", "", body), params)).status).toBe(400);
    expect(mocks.createClubUnit).not.toHaveBeenCalled();
  });

  it.each([
    ["no change", {}],
    ["an extra field", { name: "A", email: "a@example.test" }],
    ["a role given as a number", { captainMemberId: 4 }],
  ])("answers 400 to changing a unit with %s", async (_label, body) => {
    signedInAs("DIRECTOR");
    expect((await PATCH(json("PATCH", "/unit-1", body), unitParams)).status).toBe(400);
    expect(mocks.updateClubUnit).not.toHaveBeenCalled();
  });

  it("passes a trimmed name and lets a role be cleared with null", async () => {
    signedInAs("DIRECTOR");
    await POST(json("POST", "", { name: "  Blue   Hawks " }), params);
    expect(mocks.createClubUnit.mock.calls[0]![1]).toEqual({ name: "Blue Hawks" });
    await PATCH(json("PATCH", "/unit-1", { captainMemberId: null, scribeMemberId: "m2" }), unitParams);
    expect(mocks.updateClubUnit.mock.calls[0]![2]).toEqual({ captainMemberId: null, scribeMemberId: "m2" });
  });

  it("takes a member out of a unit with unitId null, and answers 400 to a missing member", async () => {
    signedInAs("DIRECTOR");
    expect((await PUT(json("PUT", "/assign", { memberId: "m1", unitId: null }), params)).status).toBe(200);
    expect(mocks.assignClubUnitMember.mock.calls[0]!.slice(0, 3)).toEqual(["club-1", "m1", null]);
    expect((await PUT(json("PUT", "/assign", { unitId: "unit-1" }), params)).status).toBe(400);
  });

  it("maps a taken name or a full club to 409 and a missing unit or person to 404", async () => {
    signedInAs("DIRECTOR");
    const { ClubUnitError } = await import("@/modules/club-units/repository");
    mocks.createClubUnit.mockRejectedValueOnce(new ClubUnitError("NAME_TAKEN", "taken"));
    expect((await POST(json("POST", "", { name: "A" }), params)).status).toBe(409);
    mocks.createClubUnit.mockRejectedValueOnce(new ClubUnitError("LIMIT_REACHED", "full"));
    expect((await POST(json("POST", "", { name: "A" }), params)).status).toBe(409);
    mocks.deleteClubUnit.mockRejectedValueOnce(new ClubUnitError("UNIT_NOT_FOUND", "none"));
    expect((await DELETE(json("DELETE", "/unit-1"), unitParams)).status).toBe(404);
    mocks.assignClubUnitMember.mockRejectedValueOnce(new ClubUnitError("MEMBER_NOT_FOUND", "none"));
    expect((await PUT(json("PUT", "/assign", { memberId: "m1", unitId: "unit-1" }), params)).status).toBe(404);
  });
});

describe("the units page", () => {
  it("is named Units", () => {
    expect(metadata.title).toBe("Units");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows the page to a club %s", async (role) => {
    signedInAs(role);
    const html = renderToStaticMarkup((await ClubUnitsPage(params)) as ReactElement);
    expect(html).toContain("Blue Hawks");
    expect(html).toContain("Counselor");
    expect(html).toContain("Dana Sample");
    expect(html).toContain("1 member. NAD suggests about 4 to 8 per unit.");
    expect(html).toContain("Not in a unit (1)");
    expect(html).toContain("Nobody gets a login");
  });

  it("shows the page to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await ClubUnitsPage(params)).not.toBeNull();
    expect(mocks.loadClubUnits).toHaveBeenCalledTimes(1);
  });

  it("is not found when the club has not switched units on, and for a registrar", async () => {
    signedInAs("DIRECTOR");
    mocks.loadClubUnits.mockResolvedValue(null);
    await expect(ClubUnitsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    signedInAs("REGISTRAR");
    mocks.loadClubUnits.mockImplementation(async (_id: string, capabilities: { editProfile: boolean }) => (capabilities.editProfile ? list : null));
    await expect(ClubUnitsPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it.each([
    ["another club's director", () => signedInAs("DIRECTOR", "club-2")],
    ["an Area Coordinator", () => signedInAs(null)],
    ["staff who are not acting", staffNotActing],
  ])("loads nothing for %s", async (_name, arrange) => {
    arrange();
    expect(await ClubUnitsPage(params)).toBeNull();
    expect(mocks.loadClubUnits).not.toHaveBeenCalled();
  });
});
