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
  }),
}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: async () => null }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/background-checks/repository", () => ({ personIsMarkedNonDriver: mocks.personIsMarkedNonDriver }));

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
  });

  async function put(role: "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER" | null, body: unknown = { approved: true }) {
    vi.resetModules();
    vi.doMock("@/modules/club-rosters/repository", async () => {
      const actual = await vi.importActual<typeof import("@/modules/club-rosters/repository")>("@/modules/club-rosters/repository");
      return { ...actual, setApprovedDriver: mocks.setApprovedDriver, listRoster: mocks.listRoster };
    });
    mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: "club-1", name: "Synthetic Club", role, sponsoringChurch: null }] : []);
    const { PUT } = await import("@/app/api/attendee/clubs/[organizationId]/roster/[memberId]/driver/route");
    return PUT(new Request("https://events.imsda.test/api/attendee/clubs/club-1/roster/member-1/driver", {
      method: "PUT",
      headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
      body: JSON.stringify(body),
    }), { params: Promise.resolve({ organizationId: "club-1", memberId: "member-1" }) });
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

  it("answers not found for another club's director, an Area Coordinator and conference staff (none directs this club)", async () => {
    // Another club's director, an Area Coordinator and signed-in conference staff all direct no roster in club-1.
    expect((await put(null)).status).toBe(404);
    mocks.findAreaGrant.mockResolvedValue({ id: "grant-1" });
    expect((await put(null)).status).toBe(404);
    expect(mocks.setApprovedDriver).not.toHaveBeenCalled();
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
