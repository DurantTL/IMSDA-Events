import { beforeEach, describe, expect, it, vi } from "vitest";

// The real union lookup, not the suite's "not a union" stub (tests/setup/union-copy-off.ts).
vi.unmock("@/modules/access/union-copy");

const state = vi.hoisted(() => ({
  unionCopy: true,
  unionGrant: true,
  ownClubsGrant: false,
  healthMemberships: [] as Array<{ eventId: string; permissions: string[] }>,
  actAs: null as null | Record<string, unknown>,
  rosterActor: null as null | Record<string, unknown>,
  grantRow: null as null | { id: string; revokedAt: Date | null },
  formMemberships: null as null | Array<Record<string, unknown>>,
}));

const prisma = vi.hoisted(() => {
  const client: Record<string, unknown> = {
    platformSettings: { findUnique: async () => ({ unionCopyEnabled: state.unionCopy }) },
    unionAdministratorGrant: { findFirst: async () => (state.unionGrant ? { id: "g1" } : null), findUnique: async () => state.grantRow },
    clubsAdministratorGrant: { findFirst: async () => (state.ownClubsGrant ? { id: "c1" } : null) },
    youthAdministratorGrant: { findFirst: async () => null },
    user: { findUnique: async () => ({ id: "union", email: "union@example.test", globalRole: null, attendeeAccount: { email: "union.home@example.test" } }) },
    eventMembership: { findMany: async () => state.formMemberships ?? state.healthMemberships, findUnique: async () => null },
    event: { findMany: async () => [], findUnique: async () => ({ audience: "GENERAL", isBillingContainer: false }) },
    organization: { findUnique: async () => ({ type: "CLUB", isActive: true, clubKind: "PATHFINDER" }) },
    clubInvite: { findUnique: async () => ({ id: "inv_1", status: "PENDING", organizationId: "club_1" }) },
    staffActAs: { findFirst: async () => state.actAs, updateMany: async () => ({ count: 0 }) },
    userSession: {
      findUnique: async () => ({
        expiresAt: new Date("2099-01-01T00:00:00Z"), revokedAt: null, lastSeenAt: new Date(),
        user: { id: "union", globalRole: null, accountStatus: "ACTIVE", credential: { disabledAt: null } },
      }),
    },
  };
  client.$transaction = async (work: (tx: unknown) => unknown) => work(client);
  return client;
});

const staff = vi.hoisted(() => ({ id: "union", email: "union@example.test", displayName: "Union Staff", globalRole: null }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async () => undefined }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: staff, sessionId: "s1" }) }));
vi.mock("@/modules/health-records/flag", () => ({ healthRecordsEnabled: () => true, requireHealthRecordsEnabled: () => undefined }));
vi.mock("@/modules/club-rosters/access", async (original) => ({
  ...(await original<typeof import("@/modules/club-rosters/access")>()),
  requireRosterAccess: async () => ({ club: { organizationId: "club_1", role: "DIRECTOR" }, actor: state.rosterActor }),
}));
vi.mock("@/modules/club-forms/templates", async (original) => ({
  ...(await original<typeof import("@/modules/club-forms/templates")>()),
  getEnabledClubFormTemplate: async () => ({ key: "synthetic", sensitiveFieldKeys: ["health_notes"], definition: { sections: [] }, hiddenFieldKeys: [] }),
  withLiveDirectory: async (definition: unknown) => definition,
}));
vi.mock("@/modules/club-forms/template-lock", () => ({ assertClubFormTemplateCurrent: () => undefined, lockClubFormTemplateForWrite: async () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => { throw new Error(`redirect:${href}`); },
  notFound: () => { throw new Error("notFound"); },
}));

import HealthImportPage from "@/app/(workspace)/admin/clubs/health-import/page";
import { requireMayApproveForEmails, UNION_OWN_REQUEST_MESSAGE, UNION_ROLE_HANDOUT_MESSAGE } from "@/modules/access/union-role-limits";
import { restrictedFieldKeys, unionRoleCannotFill, viewerCanRevealBirthDates, viewerCanRevealSensitive, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { resolveStaffViewer, staffClubFormsAccess } from "@/modules/club-forms/access";
import { saveClubFormSubmission } from "@/modules/club-forms/submissions";
import { createClubTeamInvite, updateClubInvite } from "@/modules/club-imports/invites";
import { importClubs } from "@/modules/club-imports/repository";
import { requireHealthViewerForClub, requireStaffHealthViewer } from "@/modules/health-records/access";
import { requireSnapshotAdminViewer } from "@/modules/health-records/snapshot-access-repository";
import { createPendingAreaCoordinatorInvite } from "@/modules/organizations/area-coordinator-invites";
import { setAreaCoordinator, setAreaCoordinatorMinistries } from "@/modules/organizations/area-coordinators";
import { createDirectorGrant, grantClubTeamRole } from "@/modules/organizations/director-grants-repository";
import { resolveActiveActAs } from "@/modules/organizations/staff-act-as";
import { invitePerson } from "@/modules/system-admin/people-invite";

const acting = { kind: "STAFF_ACTING" as const, userId: "union", actAsId: "a1", viaClubsAdministrator: true as const };

beforeEach(() => {
  state.unionCopy = true;
  state.unionGrant = true;
  state.ownClubsGrant = false;
  state.healthMemberships = [];
  state.actAs = null;
  state.grantRow = null;
  state.formMemberships = null;
  state.rosterActor = { ...acting, viaUnionAdministrator: true };
});

describe("health records and the Union Admin role (#2365)", () => {
  it("refuses a Union Admin the staff health viewer without a health permission", async () => {
    await expect(requireStaffHealthViewer()).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.healthMemberships = [{ eventId: "evt_1", permissions: ["VIEW_HEALTH_INFORMATION"] }];
    expect(await requireStaffHealthViewer()).toEqual({ kind: "HEALTH_ROLE", userId: "union", eventIds: ["evt_1"] });
  });

  it("keeps the staff health viewer for their own Clubs Administrator grant", async () => {
    state.ownClubsGrant = true;
    expect(await requireStaffHealthViewer()).toMatchObject({ kind: "SYSTEM_ADMIN", viaClubsAdministrator: true });
  });

  it("refuses club health records while acting as a director", async () => {
    await expect(requireHealthViewerForClub("club_1")).rejects.toMatchObject({ code: "FORBIDDEN" });
    state.rosterActor = acting;
    expect(await requireHealthViewerForClub("club_1")).toMatchObject({ kind: "SYSTEM_ADMIN" });
  });

  it("refuses sealed health copies", async () => {
    await expect(requireSnapshotAdminViewer("VIEW", null, { allowClubsAdministrator: true })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("turns a Union Admin away from the health record import page", async () => {
    await expect(HealthImportPage()).rejects.toThrow("redirect:/no-access");
  });

  it("marks the act-as session", async () => {
    state.actAs = { id: "a1", userId: "union", staffSessionId: "s1", role: "CLUB_DIRECTOR", organizationId: "club_1", expiresAt: new Date("2099-01-01T00:00:00Z") };
    expect(await resolveActiveActAs("s1")).toMatchObject({ viaClubsAdministrator: true, viaUnionAdministrator: true });
    state.ownClubsGrant = true;
    expect(await resolveActiveActAs("s1")).not.toHaveProperty("viaUnionAdministrator");
  });
});

describe("club forms and the Union Admin role (#2365)", () => {
  const template = { key: "synthetic", sensitiveFieldKeys: ["health_notes", "birth_date"], birthDateFieldKeys: ["birth_date"] };
  const staffViewer: ClubFormsViewer = { kind: "STAFF", userId: "union", systemAdmin: false, clubsAdministrator: true, sensitiveAnswers: false, viaUnionAdministrator: true };
  const leader: ClubFormsViewer = { kind: "CLUB_LEADER", organizationId: "club_1", actor: { ...acting, viaUnionAdministrator: true } };

  it.each([["staff", staffViewer], ["acting director", leader]])("shows %s no sensitive answers or birth dates", (_name, viewer) => {
    expect(viewerCanRevealSensitive(viewer, "club_1", "synthetic")).toBe(false);
    expect(viewerCanRevealBirthDates(viewer, "club_1")).toBe(false);
    expect(restrictedFieldKeys(viewer, "club_1", template)).toEqual(expect.arrayContaining(["health_notes", "birth_date"]));
  });

  it("gives a union-only person no sensitive answers, whatever they administer", () => {
    const memberships = [{ role: "EVENT_ADMIN", event: { timezone: "America/Chicago", endsAt: new Date("2099-01-01T00:00:00Z") } }];
    expect(staffClubFormsAccess(staff, [], new Date(), true, true).sensitiveAnswers).toBe(false);
    expect(staffClubFormsAccess(staff, memberships, new Date(), true, true).sensitiveAnswers).toBe(false);
    expect(staffClubFormsAccess(staff, [], new Date(), true, false).sensitiveAnswers).toBe(true);
  });

  describe("an Event Admin assignment alone", () => {
    const assignment = [{ role: "EVENT_ADMIN", event: { timezone: "America/Chicago", endsAt: new Date("2099-01-01T00:00:00Z") } }];
    const sensitive = async () => (await resolveStaffViewer())?.sensitiveAnswers;
    beforeEach(() => { state.formMemberships = assignment; state.unionGrant = false; });

    it("opens sensitive answers as before on a copy that is not a union's", async () => {
      state.unionCopy = false;
      expect(await sensitive()).toBe(true);
    });

    it("opens none on a union's copy, for a staff login with no grant of its own", async () => {
      expect(await sensitive()).toBe(false);
    });

    it.each([["a union's copy", true], ["a copy with the setting off", false]])("opens none after a removed grant on %s", async (_name, unionCopy) => {
      state.unionCopy = unionCopy;
      state.grantRow = { id: "g1", revokedAt: new Date("2026-12-01T00:00:00Z") };
      expect(await sensitive()).toBe(false);
    });

    it("opens none with the setting off while the grant row is still there", async () => {
      state.unionCopy = false;
      state.grantRow = { id: "g1", revokedAt: null };
      expect(await sensitive()).toBe(false);
    });

    it("leaves their own Clubs Administrator grant reading them", async () => {
      state.ownClubsGrant = true;
      state.grantRow = { id: "g1", revokedAt: null };
      expect(await sensitive()).toBe(true);
    });
  });

  it("does not offer an acting director a form with private fields", () => {
    expect(unionRoleCannotFill(leader, ["health_notes"])).toBe(true);
    expect(unionRoleCannotFill(leader, [])).toBe(false);
    expect(unionRoleCannotFill({ ...leader, actor: acting }, ["health_notes"])).toBe(false);
  });

  it("does not let an acting director save a form with private answers", async () => {
    await expect(saveClubFormSubmission(leader, { organizationId: "club_1", templateKey: "synthetic", answers: {}, submit: false } as never))
      .rejects.toMatchObject({ code: "FORBIDDEN", message: expect.stringContaining("Union Admin") });
  });
});

describe("club roles the Union Admin role does not hand out (#2365)", () => {
  const refused = { status: 403, message: UNION_ROLE_HANDOUT_MESSAGE };
  const actor = { userId: "union", actAsId: "a1" };
  const nothing = { areaCoordinator: false, clubs: [] as never[], events: [], systemAdministrator: false, clubsAdministrator: false, youthAdministrator: false, unionAdministrator: false };

  it.each([
    ["a director grant", () => createDirectorGrant("club_1", { email: "a@example.test", role: "DIRECTOR", reason: "check" } as never, "union")],
    ["a team registrar while acting", () => grantClubTeamRole("club_1", { email: "a@example.test", role: "REGISTRAR" } as never, actor)],
    ["a team invite while acting", () => createClubTeamInvite("club_1", { email: "a@example.test", role: "REGISTRAR" }, actor)],
    ["an invite's new email address", () => updateClubInvite("inv_1", { email: "a@example.test" } as never, "union")],
    ["an import with invites", () => importClubs([{ invites: [{ email: "a@example.test", role: "DIRECTOR" }] }] as never, "union")],
    ["Area Coordinator", () => setAreaCoordinator("acct_1", true, "union")],
    ["Area Coordinator ministries", () => setAreaCoordinatorMinistries("acct_1", ["PATHFINDER"], "union")],
    ["an Area Coordinator invite", () => createPendingAreaCoordinatorInvite(prisma as never, { email: "a@example.test", name: "A", actorUserId: "union" })],
    ["a People invite for a director", () => invitePerson("union", { email: "a@example.test", name: "A", access: { ...nothing, clubs: [{ organizationId: "club_1", role: "DIRECTOR" }] } } as never)],
    ["a People invite for an Area Coordinator", () => invitePerson("union", { email: "a@example.test", name: "A", access: { ...nothing, areaCoordinator: true } } as never)],
  ])("refuses %s", async (_name, run) => {
    await expect(run()).rejects.toMatchObject(refused);
  });

  it("refuses approving a request from their own account or email, and allows others", async () => {
    for (const email of ["union@example.test", " Union.Home@Example.test "]) {
      await expect(requireMayApproveForEmails("union", [email])).rejects.toMatchObject({ status: 403, message: UNION_OWN_REQUEST_MESSAGE });
    }
    await expect(requireMayApproveForEmails("union", ["someone@example.test"])).resolves.toBeUndefined();
    state.ownClubsGrant = true;
    await expect(requireMayApproveForEmails("union", ["union@example.test"])).resolves.toBeUndefined();
  });
});
