import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  findEnrollment: vi.fn(),
  findSession: vi.fn(),
  countPasskeys: vi.fn(),
  findSettings: vi.fn(),
  findAreaGrant: vi.fn(),
  rejectCrossOriginRequest: vi.fn(),
  setApprovedDriver: vi.fn(),
  listRoster: vi.fn(),
  getPrisma: vi.fn(),
  writeAuditLog: vi.fn(),
  personIsMarkedNonDriver: vi.fn(),
  acting: vi.fn(),
  findClub: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/attendee-accounts/sign-in-gate", async () => {
  const actual = await vi.importActual<typeof import("@/modules/attendee-accounts/sign-in-gate")>("@/modules/attendee-accounts/sign-in-gate");
  return { ...actual, accountNeedsSecondStep: async () => "OK" };
});
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => mocks.getPrisma() ?? ({
    attendeeMfaEnrollment: { findUnique: mocks.findEnrollment },
    attendeeSession: { findUnique: mocks.findSession, update: vi.fn() },
    attendeePasskey: { count: mocks.countPasskeys },
    platformSettings: { findUnique: mocks.findSettings },
    areaCoordinatorGrant: { findUnique: mocks.findAreaGrant },
    honorInstructor: { count: async () => 0 },
    organization: { findUnique: mocks.findClub },
  }),
}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: async () => mocks.acting() }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/background-checks/repository", () => ({
  personIsMarkedNonDriver: mocks.personIsMarkedNonDriver,
  // The real helper asks `personIsMarkedNonDriver` per row; the stand-in does the same.
  rosterMemberIdsMarkedNonDriver: async (_club: string, members: Array<{ id: string; personId: string | null }>) => {
    const marked = new Set<string>();
    for (const member of members) if (member.personId && await mocks.personIsMarkedNonDriver(member.personId)) marked.add(member.id);
    return marked;
  },
}));

describe("approved-driver route permissions (#1695)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getPrisma.mockReturnValue(undefined);
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1", verifiedEmail: "person@example.test", displayName: "Test Person" }, via: "attendee", sessionId: "session-1" });
    mocks.findEnrollment.mockResolvedValue({ status: "ACTIVE" });
    mocks.findSession.mockResolvedValue({ secondFactorVerifiedAt: new Date() });
    mocks.countPasskeys.mockResolvedValue(0);
    mocks.findSettings.mockResolvedValue({ passkeyRpId: null });
    mocks.findAreaGrant.mockResolvedValue(null);
    mocks.rejectCrossOriginRequest.mockReturnValue(null);
    mocks.setApprovedDriver.mockResolvedValue({ approvedDriverOn: "2026-10-01" });
    mocks.listRoster.mockResolvedValue([]);
    mocks.acting.mockReturnValue(null);
    mocks.findClub.mockResolvedValue({ type: "CLUB", isActive: true, name: "Synthetic Club", clubKind: "PATHFINDER", parentOrganization: null });
  });

  /** `role` is the caller's role in club-1; `otherClubRole` is a role in a different club (club-2) only. */
  async function put(role: "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER" | null, body: unknown = { approved: true }, otherClubRole: "DIRECTOR" | null = null, memberId = "member-1") {
    vi.resetModules();
    vi.doMock("@/modules/club-rosters/repository", async () => {
      const actual = await vi.importActual<typeof import("@/modules/club-rosters/repository")>("@/modules/club-rosters/repository");
      return { ...actual, setApprovedDriver: mocks.setApprovedDriver, listRoster: mocks.listRoster };
    });
    mocks.listDirectedClubs.mockResolvedValue([
      ...(role ? [{ organizationId: "club-1", name: "Synthetic Club", role, sponsoringChurch: null }] : []),
      ...(otherClubRole ? [{ organizationId: "club-2", name: "Other Club", role: otherClubRole, sponsoringChurch: null }] : []),
    ]);
    const { PUT } = await import("@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/driver/route");
    return PUT(new Request(`https://events.imsda.test/api/attendee/clubs/club-1/roster/${memberId}/driver`, {
      method: "PUT",
      headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ organizationId: "club-1", memberId }) });
  }

  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s mark and unmark", async (role) => {
    const response = await put(role);
    expect(response.status).toBe(200);
    expect(mocks.setApprovedDriver).toHaveBeenCalledWith("club-1", "member-1", true, { accountId: "account-1" });
    expect((await put(role, { approved: false })).status).toBe(200);
    expect(mocks.setApprovedDriver).toHaveBeenLastCalledWith("club-1", "member-1", false, { accountId: "account-1" });
  });

  it("refuses a registrar and a reporter of the same club", async () => {
    expect((await put("REGISTRAR")).status).toBe(403);
    expect((await put("REPORTER")).status).toBe(403);
    expect(mocks.setApprovedDriver).not.toHaveBeenCalled();
  });

  it("answers not found for another club's director and for an Area Coordinator who directs no roster here", async () => {
    // Club-2's director directs a different club; the Area Coordinator holds a grant but no club role at all.
    expect((await put(null, { approved: true }, "DIRECTOR")).status).toBe(404);
    mocks.findAreaGrant.mockResolvedValue({ id: "grant-1" });
    expect((await put(null)).status).toBe(404);
    expect(mocks.setApprovedDriver).not.toHaveBeenCalled();
  });

  it("answers not found when staff act as the director of a different club", async () => {
    mocks.acting.mockReturnValue({ role: "CLUB_DIRECTOR", organizationId: "club-2", userId: "user-1", staffSessionId: "staff-1", actAsId: "act-1" });
    expect((await put(null)).status).toBe(404);
    expect(mocks.setApprovedDriver).not.toHaveBeenCalled();
  });

  it("lets staff acting as this club's director mark, attributed to the act-as and not an account", async () => {
    mocks.acting.mockReturnValue({ role: "CLUB_DIRECTOR", organizationId: "club-1", userId: "user-1", staffSessionId: "staff-1", actAsId: "act-1" });
    expect((await put(null)).status).toBe(200);
    expect(mocks.setApprovedDriver).toHaveBeenCalledWith("club-1", "member-1", true, { userId: "user-1", actAsId: "act-1" });
  });

  it("never lets club B's director reach club A's member: the repository answers member not found", async () => {
    // The route always scopes the member to the club in the URL; a member id from another club is not found there.
    mocks.setApprovedDriver.mockImplementation(async () => {
      // Loaded after the route's modules, so it is the same error class the route's error mapper checks.
      const { RosterOperationError } = await import("@/modules/club-rosters/repository");
      throw new RosterOperationError("MEMBER_NOT_FOUND", "That person isn't on this roster.");
    });
    const response = await put("DIRECTOR", { approved: true }, null, "member-of-club-a");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ error: "MEMBER_NOT_FOUND" });
    expect(mocks.setApprovedDriver).toHaveBeenCalledWith("club-1", "member-of-club-a", true, { accountId: "account-1" });
  });

  it("asks a signed-out visitor to sign in", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await put("DIRECTOR")).status).toBe(401);
    expect(mocks.setApprovedDriver).not.toHaveBeenCalled();
  });

  it("rejects a body that is not exactly approved true or false", async () => {
    expect((await put("DIRECTOR", { approved: "yes" })).status).toBe(400);
    expect((await put("DIRECTOR", { approved: true, personId: "person-9" })).status).toBe(400);
    expect(mocks.setApprovedDriver).not.toHaveBeenCalled();
  });
});

import { clubYearFor } from "@/modules/club-rosters/domain";

describe("setApprovedDriver (#1695)", () => {
  const now = new Date("2026-10-01T15:00:00Z");
  const actor = { accountId: "director-1" };

  function fakeClient(member: Record<string, unknown> | null) {
    const updates: unknown[] = [];
    const tx = {
      registrationAttendee: { findMany: async () => [] },
      clubRosterMember: {
        findFirst: async () => (member ? { person: { firstName: "Test", lastName: "Adult" }, status: "ACTIVE", clubYear: clubYearFor(now), personId: "person-1", approvedDriverAt: null, ...member } : null),
        update: async (args: unknown) => { updates.push(args); },
      },
    };
    mocks.getPrisma.mockReturnValue({ $transaction: async (run: (client: typeof tx) => unknown) => run(tx) });
    return { updates };
  }

  async function load() {
    vi.resetModules();
    vi.doUnmock("@/modules/club-rosters/repository");
    return import("@/modules/club-rosters/repository");
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.personIsMarkedNonDriver.mockResolvedValue(false);
  });

  it("marks an adult or staff member with the date and audits it without a name", async () => {
    for (const attendeeType of ["STAFF", "ADULT"]) {
      const { updates } = fakeClient({ id: "member-1", attendeeType });
      const { setApprovedDriver } = await load();
      await expect(setApprovedDriver("club-1", "member-1", true, actor, now)).resolves.toEqual({ approvedDriverOn: "2026-10-01" });
      expect(updates).toEqual([{ where: { id: "member-1" }, data: { approvedDriverAt: now } }]);
    }
    const audit = mocks.writeAuditLog.mock.calls[0]![0];
    expect(audit).toMatchObject({ action: "CLUB_ROSTER_DRIVER_APPROVED", entityType: "ClubRosterMember", entityId: "member-1" });
    expect(JSON.stringify(audit)).not.toMatch(/Test|Adult/);
  });

  it("refuses youth and underage members", async () => {
    for (const attendeeType of ["YOUTH", "UNDERAGE"]) {
      const { updates } = fakeClient({ id: "member-1", attendeeType });
      const { setApprovedDriver } = await load();
      await expect(setApprovedDriver("club-1", "member-1", true, actor, now)).rejects.toMatchObject({ code: "NOT_AN_ADULT" });
      expect(updates).toEqual([]);
    }
  });

  it("refuses someone the Sterling list marks Non-Driver", async () => {
    mocks.personIsMarkedNonDriver.mockResolvedValue(true);
    const { updates } = fakeClient({ id: "member-1", attendeeType: "STAFF" });
    const { setApprovedDriver } = await load();
    await expect(setApprovedDriver("club-1", "member-1", true, actor, now)).rejects.toMatchObject({ code: "MARKED_NON_DRIVER", message: expect.stringContaining("Marked Non-Driver") });
    expect(updates).toEqual([]);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("still lets a stale mark be removed after a Non-Driver arrives, and audits it", async () => {
    mocks.personIsMarkedNonDriver.mockResolvedValue(true);
    const { updates } = fakeClient({ id: "member-1", attendeeType: "STAFF", approvedDriverAt: new Date("2026-09-01T12:00:00Z") });
    const { setApprovedDriver } = await load();
    await expect(setApprovedDriver("club-1", "member-1", false, actor, now)).resolves.toEqual({ approvedDriverOn: null });
    expect(updates).toEqual([{ where: { id: "member-1" }, data: { approvedDriverAt: null } }]);
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_ROSTER_DRIVER_REMOVED" });
  });

  it("refuses to mark a member who is not active", async () => {
    const { updates } = fakeClient({ id: "member-1", attendeeType: "STAFF", status: "INACTIVE" });
    const { setApprovedDriver } = await load();
    await expect(setApprovedDriver("club-1", "member-1", true, actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_ACTIVE" });
    expect(updates).toEqual([]);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("keeps the first date when marked again, and writes nothing", async () => {
    const { updates } = fakeClient({ id: "member-1", attendeeType: "STAFF", approvedDriverAt: new Date("2026-09-01T12:00:00Z") });
    const { setApprovedDriver } = await load();
    await expect(setApprovedDriver("club-1", "member-1", true, actor, now)).resolves.toEqual({ approvedDriverOn: "2026-09-01" });
    expect(updates).toEqual([]);
  });

  it("is refused on another club year's row and for a person not on this club's roster", async () => {
    fakeClient({ id: "member-1", attendeeType: "STAFF", clubYear: "2019" });
    let { setApprovedDriver } = await load();
    await expect(setApprovedDriver("club-1", "member-1", true, actor, now)).rejects.toMatchObject({ code: "ROSTER_YEAR_READ_ONLY" });
    fakeClient(null);
    ({ setApprovedDriver } = await load());
    await expect(setApprovedDriver("club-1", "member-9", true, actor, now)).rejects.toMatchObject({ code: "MEMBER_NOT_FOUND" });
  });
});

describe("the mark for a Non-Driver is hidden from every viewer (#1695)", () => {
  const now = new Date("2026-10-01T15:00:00Z");
  const marked = new Date("2026-09-01T12:00:00Z");

  function rosterRow(id: string, personId: string) {
    return {
      id, organizationId: "club-1", clubYear: clubYearFor(now), personId, attendeeType: "STAFF", role: "Staff", classLevel: null, isTlt: false,
      schoolGrade: null, schoolType: null, churchMember: null, baptized: null, approvedDriverAt: marked, unitId: null, reportedAge: null,
      gender: null, sealedBirthDate: null, status: "ACTIVE", source: "DIRECTOR", sourceRegistrationId: null, updatedAt: now,
      person: { firstName: "Test", lastName: id },
    };
  }

  it("sends no mark for a Non-Driver, in the list a registrar or any other viewer receives", async () => {
    mocks.personIsMarkedNonDriver.mockImplementation(async (personId: string) => personId === "person-blocked");
    mocks.getPrisma.mockReturnValue({ clubRosterMember: { findMany: async () => [rosterRow("member-blocked", "person-blocked"), rosterRow("member-ok", "person-ok")] } });
    vi.resetModules();
    vi.doUnmock("@/modules/club-rosters/repository");
    const { listRoster } = await import("@/modules/club-rosters/repository");
    const members = await listRoster("club-1", clubYearFor(now), now);
    const byId = Object.fromEntries(members.map((member) => [member.id, member.approvedDriverOn]));
    expect(byId["member-blocked"]).toBeNull();
    expect(byId["member-ok"]).toBe("2026-09-01");
    expect(JSON.stringify(members)).not.toMatch(/non-?driver/i);
  });
});
