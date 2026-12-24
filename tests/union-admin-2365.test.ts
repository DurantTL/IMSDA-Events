import { beforeEach, describe, expect, it, vi } from "vitest";

// The rest of the suite stubs the union lookup to "not a union" (tests/setup/union-copy-off.ts); this file runs the real one.
vi.unmock("@/modules/access/union-copy");

const state = vi.hoisted(() => ({
  unionCopy: false,
  unionGrant: null as null | { id: string; revokedAt: Date | null },
  clubsGrant: null as null | { id: string },
  membership: null as null | Record<string, unknown>,
  audit: [] as Array<Record<string, unknown>>,
  sessionsEnded: [] as unknown[],
  user: null as null | { id: string; email: string; displayName: string; globalRole: "SYSTEM_ADMIN" | null },
}));

const prisma = vi.hoisted(() => {
  const client: Record<string, unknown> = {
    platformSettings: {
      findUnique: async () => ({ unionCopyEnabled: state.unionCopy, unionCopySetAt: null }),
      upsert: async ({ update }: { update: { unionCopyEnabled: boolean } }) => { state.unionCopy = update.unionCopyEnabled; },
    },
    unionAdministratorGrant: {
      findFirst: async () => (state.unionGrant && !state.unionGrant.revokedAt ? state.unionGrant : null),
      findUnique: async () => state.unionGrant,
      findMany: async () => (state.unionGrant && !state.unionGrant.revokedAt ? [{ userId: "union" }] : []),
      upsert: async () => { state.unionGrant = { id: "g1", revokedAt: null }; },
      update: async ({ data }: { data: { revokedAt: Date } }) => { state.unionGrant = { id: "g1", revokedAt: data.revokedAt }; },
    },
    clubsAdministratorGrant: { findFirst: async () => state.clubsGrant },
    youthAdministratorGrant: { findFirst: async () => null },
    eventMembership: { findUnique: async () => state.membership, findMany: async () => [] },
    event: {
      findUnique: async () => ({ audience: "GENERAL" }),
      findMany: async () => [{ id: "evt_1" }, { id: "evt_2" }],
    },
    user: { findUnique: async () => ({ id: "union" }) },
    userSession: { updateMany: async (args: unknown) => { state.sessionsEnded.push(args); return { count: 1 }; } },
  };
  client.$transaction = async (work: (tx: unknown) => unknown) => work(client);
  return client;
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (row: Record<string, unknown>) => { state.audit.push(row); } }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: state.user }) }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));

import { buildSearchDestinations } from "@/components/destination-search-model";
import { PUT } from "@/app/api/admin/users/[userId]/union-administrator/route";
import { PATCH } from "@/app/api/admin/platform-settings/union-copy/route";
import { wasUnionAdministratorAccess } from "@/lib/clubs-administrator-access-record";
import { runWithRequestContext } from "@/lib/request-context";
import { resolveAdminRoles } from "@/modules/access/admin-roles";
import { findEffectiveMembership, hasActiveClubsAdministratorGrant, hasOwnClubsAdministratorGrant, isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";
import { mfaSubjectFromUser, requiresMfa } from "@/modules/access/mfa-rules";
import { rolePermissions } from "@/modules/access/permissions";
import { setUnionAdministrator } from "@/modules/access/union-administrator";
import { hasActiveUnionAdministratorGrant, unionAdministratorFromGrant } from "@/modules/access/union-copy";
import { setUnionCopyEnabled } from "@/modules/access/union-copy-switch";
import { withClubsAdministratorMarker } from "@/modules/audit/clubs-administrator-marker";
import { canCreateEvents, requireEventCreationPermission } from "@/modules/events/authorization";
import { eventAccessFilter } from "@/modules/events/repository";
import { clubLeaderHealthViewerFromAccess } from "@/modules/coordinator-health/access";

const staff = { id: "union", email: "union@example.test", displayName: "Union Staff", globalRole: null };
const db = prisma as never;

beforeEach(() => {
  state.unionCopy = false;
  state.unionGrant = null;
  state.clubsGrant = null;
  state.membership = null;
  state.audit = [];
  state.sessionsEnded = [];
  state.user = null;
});

const granted = () => { state.unionGrant = { id: "g1", revokedAt: null }; };

describe("a copy that is not a union's (#2365)", () => {
  it("gives a grant row no effect anywhere", async () => {
    granted();
    expect(await hasActiveUnionAdministratorGrant("union", db)).toBe(false);
    expect(await unionAdministratorFromGrant(state.unionGrant, db)).toBe(false);
    expect(await hasActiveClubsAdministratorGrant("union", db)).toBe(false);
    expect(await findEffectiveMembership(db, "union", "evt_1")).toBeNull();
    expect(await canCreateEvents(staff)).toBe(false);
    await expect(requireEventCreationPermission({ user: staff })).rejects.toMatchObject({ status: 403 });
    expect(await eventAccessFilter("union", false, "include")).toEqual({ memberships: { some: { userId: "union", status: "ACTIVE" } } });
    expect((await resolveAdminRoles(staff, db)).eventAdminEventIds).toEqual([]);
    const subject = mfaSubjectFromUser({ globalRole: null, memberships: [], clubsAdministratorGrant: null, youthAdministratorGrant: null }, await unionAdministratorFromGrant(state.unionGrant, db));
    expect(requiresMfa(subject)).toBe(false);
  });

  it("does not let the role be given", async () => {
    await expect(setUnionAdministrator("union", true, "sys")).rejects.toMatchObject({ code: "NOT_A_UNION_COPY" });
    expect(state.unionGrant).toBeNull();
    expect(state.audit).toEqual([]);
  });
});

describe("a union's copy (#2365)", () => {
  beforeEach(() => { state.unionCopy = true; });

  it("gives nothing without a grant, or after it is removed", async () => {
    expect(await findEffectiveMembership(db, "union", "evt_1")).toBeNull();
    expect(await canCreateEvents(staff)).toBe(false);
    state.unionGrant = { id: "g1", revokedAt: new Date("2026-12-01T00:00:00Z") };
    expect(await hasActiveUnionAdministratorGrant("union", db)).toBe(false);
    expect(await hasActiveClubsAdministratorGrant("union", db)).toBe(false);
    expect(await findEffectiveMembership(db, "union", "evt_1")).toBeNull();
  });

  it("makes a Union Admin Event Admin on every event, with no health information or invoice finalizing", async () => {
    granted();
    await runWithRequestContext({ correlationId: "union-1" }, async () => {
      const membership = await findEffectiveMembership(db, "union", "evt_1");
      expect(membership).toMatchObject({ role: "EVENT_ADMIN", status: "ACTIVE", permissions: [], viaUnionAdministrator: true });
      expect(wasUnionAdministratorAccess("union", "evt_1")).toBe(true);
      expect(withClubsAdministratorMarker({ eventId: "evt_1", actorUserId: "union", metadata: {} }).metadata).toEqual({ actorRole: "UNION_ADMINISTRATOR" });
      return Response.json({});
    });
    for (const permission of ["VIEW_HEALTH_INFORMATION", "FINALIZE_INVOICES"] as const) {
      expect(rolePermissions.EVENT_ADMIN).not.toContain(permission);
    }
    expect((await resolveAdminRoles(staff, db)).eventAdminEventIds).toEqual(["evt_1", "evt_2"]);
  });

  it("keeps the extra grants a system administrator gave on a real assignment", async () => {
    granted();
    state.membership = { eventId: "evt_1", userId: "union", role: "CHECK_IN_STAFF", status: "ACTIVE", permissions: ["VIEW_HEALTH_INFORMATION"] };
    expect(await findEffectiveMembership(db, "union", "evt_1")).toMatchObject({ role: "EVENT_ADMIN", permissions: ["VIEW_HEALTH_INFORMATION"] });
  });

  it("lets a Union Admin create events and work as a Clubs Administrator, without being a system administrator", async () => {
    granted();
    expect(await canCreateEvents(staff)).toBe(true);
    expect((await requireEventCreationPermission({ user: staff })).id).toBe("union");
    expect(await hasActiveClubsAdministratorGrant("union", db)).toBe(true);
    expect(await hasOwnClubsAdministratorGrant("union", db)).toBe(false);
    expect(await isUnionOnlyClubsAdministrator("union", db)).toBe(true);
    expect(await eventAccessFilter("union", false, "include")).toEqual({ isBillingContainer: false });
    expect((await resolveAdminRoles(staff, db)).systemAdmin).toBe(false);
  });

  it("is not union-only for someone who also holds the Clubs Administrator role", async () => {
    granted();
    state.clubsGrant = { id: "c1" };
    expect(await isUnionOnlyClubsAdministrator("union", db)).toBe(false);
  });

  it("opens no club health records through the role", () => {
    const access = { club: { organizationId: "club_1", role: "DIRECTOR" }, actor: { kind: "STAFF_ACTING", userId: "union", actAsId: "a1", viaClubsAdministrator: true } };
    expect(clubLeaderHealthViewerFromAccess(access as never)).toMatchObject({ kind: "CLUB_LEADER" });
    expect(clubLeaderHealthViewerFromAccess({ ...access, actor: { ...access.actor, viaUnionAdministrator: true } } as never)).toBeNull();
  });

  it("requires two-step sign-in", () => {
    expect(requiresMfa(mfaSubjectFromUser({ globalRole: null, memberships: [], clubsAdministratorGrant: null, youthAdministratorGrant: null }, true))).toBe(true);
  });
});

describe("who can change the role and the setting (#2365)", () => {
  const put = () => PUT(new Request("https://events.example.test/api/admin/users/union/union-administrator", { method: "PUT" }), { params: Promise.resolve({ userId: "union" }) });
  const patch = () => PATCH(new Request("https://events.example.test/api/admin/platform-settings/union-copy", { method: "PATCH", body: JSON.stringify({ enabled: true }) }));

  it("refuses a Union Admin both, so the role cannot hand itself out", async () => {
    state.unionCopy = true;
    granted();
    state.user = staff;
    expect((await put()).status).toBe(403);
    expect((await patch()).status).toBe(403);
    expect(state.audit).toEqual([]);
  });

  it("audits a system administrator's grant and ends the person's open sessions", async () => {
    state.unionCopy = true;
    state.user = { ...staff, id: "sys", globalRole: "SYSTEM_ADMIN" };
    expect((await put()).status).toBe(200);
    expect(state.audit).toEqual([expect.objectContaining({ action: "UNION_ADMINISTRATOR_GRANTED", actorUserId: "sys", entityId: "union" })]);
    expect(state.sessionsEnded).toHaveLength(1);
  });

  it("answers 409 while the setting is off", async () => {
    state.user = { ...staff, id: "sys", globalRole: "SYSTEM_ADMIN" };
    expect((await put()).status).toBe(409);
  });

  it("ends the sessions of earlier grant holders when the setting is turned on, and audits it", async () => {
    granted();
    await setUnionCopyEnabled(true, "sys");
    expect(state.sessionsEnded).toHaveLength(1);
    expect(state.audit).toEqual([expect.objectContaining({ action: "UNION_COPY_SWITCHED" })]);
  });
});

describe("finding the create pages (#2365)", () => {
  const hrefs = (unionAdministrator: boolean) => buildSearchDestinations({
    isSystemAdmin: false, selectedEventId: "", permissions: [], clubOversight: false, clubEvent: false, clubFormsAccess: false, unionAdministrator,
  }).map((item) => item.href);

  it("lists Create an event and Copy from a past event for a Union Admin only", () => {
    expect(hrefs(true)).toEqual(expect.arrayContaining(["/event-setup", "/event-setup/copy"]));
    expect(hrefs(false).filter((href) => href.startsWith("/event-setup"))).toEqual([]);
  });
});
