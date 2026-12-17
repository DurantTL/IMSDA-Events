import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Caleb, 2026-12-16: the youth director (an active Youth Admin) gets access to every event held at Camp Heritage
 * automatically. The real resolver, role lists, event list filter and audit marker run; only the database is faked.
 * Synthetic data only.
 */
vi.mock("server-only", () => ({}));

type Event = { id: string; audience: "CLUB" | "GENERAL"; location: string | null; lodgingKey: string | null; mapSite?: string | null };
type Membership = { eventId: string; userId: string; role: string; status: "ACTIVE" | "INACTIVE"; permissions: string[] };

const db = vi.hoisted(() => ({
  youthGrants: [] as Array<{ userId: string; revokedAt: Date | null }>,
  events: [] as Event[],
  memberships: [] as Membership[],
}));

function matchesCampHeritage(event: Event, where: { OR?: Array<Record<string, unknown>> }) {
  return (where.OR ?? []).some((clause) => {
    if ("location" in clause) return (event.location ?? "").toLowerCase().includes("camp heritage");
    if ("mapSiteOrganization" in clause) return (event.mapSite ?? "").toLowerCase().includes("camp heritage");
    return event.lodgingKey === "camp-heritage";
  });
}

function fakeClient() {
  return {
    clubsAdministratorGrant: { findFirst: async () => null },
    youthAdministratorGrant: {
      findFirst: async ({ where }: { where: { userId: string } }) => (db.youthGrants.find((grant) => grant.userId === where.userId && grant.revokedAt === null) ? { id: "grant" } : null),
    },
    event: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const event = db.events.find((candidate) => candidate.id === where.id);
        return event ? { audience: event.audience } : null;
      },
      findMany: async ({ where }: { where: { id?: { in: string[] } } & { OR?: Array<Record<string, unknown>> } }) =>
        db.events.filter((event) => (!where.id || where.id.in.includes(event.id)) && matchesCampHeritage(event, where)),
    },
    eventMembership: {
      findUnique: async ({ where }: { where: { eventId_userId: { eventId: string; userId: string } } }) =>
        db.memberships.find((m) => m.eventId === where.eventId_userId.eventId && m.userId === where.eventId_userId.userId) ?? null,
      findMany: async ({ where }: { where: { userId: string; eventId: { in: string[] } } }) =>
        db.memberships.filter((m) => m.userId === where.userId && where.eventId.in.includes(m.eventId) && m.status === "ACTIVE"),
    },
  };
}

vi.mock("@/lib/prisma", () => ({ getPrisma: () => fakeClient() }));

import { effectivePermissions, requirePermission, type Session } from "@/modules/access/authorization";
import { campHeritageEventIdsForYouthHealth, campHeritageEventWhere, isCampHeritageEvent } from "@/modules/access/club-event-access";
import { listActiveEventPermissionsForUser, listActiveEventRolesForUser } from "@/modules/access/membership-repository";
import { rolePermissions } from "@/modules/access/permissions";
import { runWithRequestScopedSet } from "@/lib/request-scoped-set";
import { withClubsAdministratorMarker } from "@/modules/audit/clubs-administrator-marker";
import { healthAuditActor } from "@/modules/health-records/domain";
import { healthAuditActor as coordinatorHealthAuditActor } from "@/modules/coordinator-health/domain";
import { eventAccessFilter, findActiveMembership } from "@/modules/events/repository";
import { eventScopeForPermission } from "@/modules/staff-search/service";

const HERITAGE_TEXT = "event-heritage-text";
const HERITAGE_LODGING = "event-heritage-lodging";
const HERITAGE_MAP = "event-heritage-map";
const ELSEWHERE = "event-elsewhere";
const youth = { id: "user-youth", email: "youth.director@example.test", displayName: "Synthetic Youth Director", globalRole: null };
const sessionFor = (user: typeof youth): Session => ({ user });

beforeEach(() => {
  db.youthGrants = [{ userId: youth.id, revokedAt: null }];
  db.events = [
    { id: HERITAGE_TEXT, audience: "GENERAL", location: "camp HERITAGE, Leon, Iowa", lodgingKey: null },
    { id: HERITAGE_LODGING, audience: "CLUB", location: null, lodgingKey: "camp-heritage" },
    { id: HERITAGE_MAP, audience: "GENERAL", location: "Leon, Iowa", lodgingKey: null, mapSite: "CAMP HERITAGE" },
    { id: ELSEWHERE, audience: "GENERAL", location: "Sunnydale Academy, Centralia, Missouri", lodgingKey: "sunnydale", mapSite: "Sunnydale Academy" },
  ];
  db.memberships = [];
});

describe("Youth Admin at Camp Heritage", () => {
  it("is event administrator of an event held at Camp Heritage, by location text, its map venue or its lodging property", async () => {
    for (const eventId of [HERITAGE_TEXT, HERITAGE_LODGING, HERITAGE_MAP]) {
      const membership = await findActiveMembership(youth.id, eventId);
      expect(membership).toMatchObject({ role: "EVENT_ADMIN", status: "ACTIVE", viaYouthAdministrator: true });
      expect(effectivePermissions(youth, membership)).toEqual(expect.arrayContaining([...rolePermissions.EVENT_ADMIN]));
      await expect(requirePermission(sessionFor(youth), eventId, "MANAGE_REGISTRATION", findActiveMembership)).resolves.toBeTruthy();
    }
  });

  it("also holds health information and invoice finalizing, but never the registration-rule override", async () => {
    for (const permission of ["VIEW_HEALTH_INFORMATION", "FINALIZE_INVOICES"] as const) {
      await expect(requirePermission(sessionFor(youth), HERITAGE_TEXT, permission, findActiveMembership)).resolves.toBeTruthy();
    }
    await expect(requirePermission(sessionFor(youth), HERITAGE_TEXT, "OVERRIDE_REGISTRATION_RULES", findActiveMembership)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    const listed = await listActiveEventPermissionsForUser(youth.id, [HERITAGE_TEXT]);
    expect(listed.get(HERITAGE_TEXT)).toEqual(expect.arrayContaining(["VIEW_HEALTH_INFORMATION", "FINALIZE_INVOICES"]));
    expect(listed.get(HERITAGE_TEXT)).not.toContain("OVERRIDE_REGISTRATION_RULES");
  });

  it("also holds the extras on a Camp Heritage event where they are a real Event Admin, and when they are a Clubs Administrator too", async () => {
    db.memberships = [{ eventId: HERITAGE_TEXT, userId: youth.id, role: "EVENT_ADMIN", status: "ACTIVE", permissions: [] }];
    const real = await findActiveMembership(youth.id, HERITAGE_TEXT);
    expect(real?.viaYouthAdministrator).toBeUndefined();
    await expect(requirePermission(sessionFor(youth), HERITAGE_TEXT, "FINALIZE_INVOICES", findActiveMembership)).resolves.toBeTruthy();
    // Still nothing extra on an event held elsewhere.
    db.memberships = [{ eventId: ELSEWHERE, userId: youth.id, role: "EVENT_ADMIN", status: "ACTIVE", permissions: [] }];
    await expect(requirePermission(sessionFor(youth), ELSEWHERE, "FINALIZE_INVOICES", findActiveMembership)).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
  });

  it("labels a health view through the role as Youth Admin work in the audit actor", () => {
    expect(healthAuditActor({ kind: "HEALTH_ROLE", userId: youth.id, eventIds: [HERITAGE_TEXT], viaYouthAdministrator: true }).metadata).toMatchObject({ actorRole: "YOUTH_ADMINISTRATOR" });
    expect(healthAuditActor({ kind: "HEALTH_ROLE", userId: youth.id, eventIds: [HERITAGE_TEXT] }).metadata).not.toHaveProperty("actorRole");
    expect(coordinatorHealthAuditActor({ kind: "HEALTH_ROLE", userId: youth.id, eventIds: [HERITAGE_TEXT], viaYouthAdministrator: true }).metadata).toMatchObject({ actorRole: "YOUTH_ADMINISTRATOR" });
  });

  it("lists the health events of a Youth Admin and nothing for anyone else or after a revoke", async () => {
    expect((await campHeritageEventIdsForYouthHealth(youth.id)).sort()).toEqual([HERITAGE_LODGING, HERITAGE_MAP, HERITAGE_TEXT]);
    expect(await campHeritageEventIdsForYouthHealth("user-plain")).toEqual([]);
    db.youthGrants[0].revokedAt = new Date("2026-12-17T00:00:00Z");
    expect(await campHeritageEventIdsForYouthHealth(youth.id)).toEqual([]);
  });

  it("holds nothing on an event held somewhere else", async () => {
    expect(await findActiveMembership(youth.id, ELSEWHERE)).toBeNull();
    expect((await listActiveEventPermissionsForUser(youth.id, [ELSEWHERE])).size).toBe(0);
  });

  it("is for Youth Admins only, and ends on the next request when the role is revoked", async () => {
    expect(await findActiveMembership("user-plain", HERITAGE_TEXT)).toBeNull();
    db.youthGrants[0].revokedAt = new Date("2026-12-17T00:00:00Z");
    expect(await findActiveMembership(youth.id, HERITAGE_TEXT)).toBeNull();
    expect((await listActiveEventRolesForUser(youth.id, [HERITAGE_TEXT])).size).toBe(0);
  });

  it("lists the role and permissions of every Camp Heritage event for the event switcher", async () => {
    const ids = [HERITAGE_TEXT, HERITAGE_LODGING, HERITAGE_MAP, ELSEWHERE];
    expect([...(await listActiveEventRolesForUser(youth.id, ids)).keys()].sort()).toEqual([HERITAGE_LODGING, HERITAGE_MAP, HERITAGE_TEXT]);
    const permissions = await listActiveEventPermissionsForUser(youth.id, ids);
    expect([...permissions.keys()].sort()).toEqual([HERITAGE_LODGING, HERITAGE_MAP, HERITAGE_TEXT]);
    expect(permissions.get(HERITAGE_TEXT)).toContain("VIEW_HEALTH_INFORMATION");
  });

  it("keeps the extra grants of a real active membership, and ignores an inactive one", async () => {
    db.memberships = [{ eventId: HERITAGE_TEXT, userId: youth.id, role: "READ_ONLY_STAFF", status: "ACTIVE", permissions: ["VIEW_HEALTH_INFORMATION"] }];
    const membership = await findActiveMembership(youth.id, HERITAGE_TEXT);
    expect(membership?.role).toBe("EVENT_ADMIN");
    expect(effectivePermissions(youth, membership)).toContain("VIEW_HEALTH_INFORMATION");
    db.memberships[0].status = "INACTIVE";
    // An inactive membership adds nothing: only the role's own extras remain.
    expect((await findActiveMembership(youth.id, HERITAGE_TEXT))?.permissions).toEqual(["VIEW_HEALTH_INFORMATION", "FINALIZE_INVOICES"]);
  });

  it("marks the audit row of an access that came only through the role", async () => {
    await runWithRequestScopedSet(async () => {
      await findActiveMembership(youth.id, HERITAGE_TEXT);
      expect((withClubsAdministratorMarker({ eventId: HERITAGE_TEXT, actorUserId: youth.id }) as { metadata?: unknown }).metadata).toEqual({ actorRole: "YOUTH_ADMINISTRATOR" });
      expect(withClubsAdministratorMarker({ eventId: ELSEWHERE, actorUserId: youth.id })).toEqual({ eventId: ELSEWHERE, actorUserId: youth.id });
    });
  });

  it("names the venue the same way in the list filter and for an event already read", () => {
    expect(JSON.stringify(campHeritageEventWhere)).toContain("camp heritage");
    expect(isCampHeritageEvent({ location: "Camp Heritage", lodging: null })).toBe(true);
    expect(isCampHeritageEvent({ location: null, lodging: { property: { key: "camp-heritage" } } })).toBe(true);
    expect(isCampHeritageEvent({ location: "Leon, Iowa", mapSiteOrganization: { name: "Camp Heritage", type: "CAMP" }, lodging: null })).toBe(true);
    expect(isCampHeritageEvent({ location: "Leon, Iowa", mapSiteOrganization: { name: "Camp Heritage Pathfinders", type: "CLUB" }, lodging: null })).toBe(false);
    expect(isCampHeritageEvent({ location: "Leon, Iowa", mapSiteOrganization: { name: "Sunnydale Academy", type: "CAMP" }, lodging: null })).toBe(false);
    expect(isCampHeritageEvent({ location: "Heritage Park", lodging: { property: { key: "sunnydale" } } })).toBe(false);
  });

  it("adds Camp Heritage events to the event list filter, and not to the own-assignments-only list or after a revoke", async () => {
    const included = await eventAccessFilter(youth.id, false, "include");
    expect(JSON.stringify(included)).toContain("camp heritage");
    expect(JSON.stringify(included)).toContain("camp-heritage");
    expect(await eventAccessFilter(youth.id, false, "exclude")).toEqual({ memberships: { some: { userId: youth.id, status: "ACTIVE" } } });
    db.youthGrants[0].revokedAt = new Date("2026-12-17T00:00:00Z");
    expect(await eventAccessFilter(youth.id, false, "include")).toEqual({ memberships: { some: { userId: youth.id, status: "ACTIVE" } } });
  });

  it("scopes the header search to Camp Heritage events only when the viewer is a Youth Admin", () => {
    const base = { userId: youth.id, systemAdmin: false, clubsAdministrator: false };
    expect(JSON.stringify(eventScopeForPermission({ ...base, youthAdministrator: true }, "VIEW_SENSITIVE_DATA"))).toContain("camp heritage");
    expect(JSON.stringify(eventScopeForPermission(base, "VIEW_SENSITIVE_DATA"))).not.toContain("camp heritage");
  });
});
