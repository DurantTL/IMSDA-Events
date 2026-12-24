import type { Prisma, PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { recordClubsAdministratorAccess, recordUnionAdministratorAccess, recordUnionAdministratorActor, recordYouthAdministratorAccess } from "@/lib/clubs-administrator-access-record";
import type { MembershipRecord } from "@/modules/access/authorization";
import { rolePermissions } from "@/modules/access/permissions";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";

/**
 * Clubs Administrators on club events (#1643, Caleb, 2026-11-07: "They should be able to handle everything that is club
 * events"). An active Clubs Administrator holds the EVENT_ADMIN role's permission set on every event whose audience is
 * CLUB, with no staff assignment, and nowhere else. This file is the one place that rule lives: the membership lookup
 * every event route and page passes to `requirePermission` (`findActiveMembership`), the shell's per-event permission
 * and role maps, the event list and the audit marker (`modules/audit/clubs-administrator-marker.ts`) read it. Everything is read from the database on each call,
 * never cached, so a revoke takes effect on the next request. Real memberships still apply: a Clubs Administrator
 * who is also staff on a club event keeps that membership's extra grants (health information, invoice finalizing) and
 * gets the EVENT_ADMIN role on top; on any other event only the real membership counts.
 *
 * Union Admins (#2365, `modules/access/union-copy.ts`: a union's copy only) hold the EVENT_ADMIN role's permission set on
 * every event and count as a Clubs Administrator in the club areas. The role itself carries no health information and no
 * invoice finalizing: those are only what a system administrator granted on their own assignment to that event, and the
 * club health record areas ask `hasOwnClubsAdministratorGrant`, which a Union Admin grant does not satisfy.
 */

/**
 * Youth Admins at Camp Heritage (Caleb, 2026-12-16: "youth director gets access to all events at Camp Heritage
 * automatically"). An active Youth Admin holds the EVENT_ADMIN role's permission set on every event held at Camp Heritage,
 * whatever its audience, with no staff assignment, plus health information and invoice finalizing (Caleb, same day; the
 * registration-rule override stays a system administrator's one-by-one grant). Same rules as above: read from
 * the database on every call, real memberships still apply and keep their extra grants, and nowhere else.
 *
 * An event is "held at Camp Heritage" when its location text names Camp Heritage, its map venue (the host site chosen
 * for the public map pin, #1212, of type camp) is named Camp Heritage, or it books lodging at the Camp Heritage property
 * (`campHeritageEventWhere`; Caleb, 2026-12-17: match by text, lodging and map venue).
 */

type Client = Prisma.TransactionClient | PrismaClient;

/** The lodging property key of Camp Heritage (`modules/lodging/templates/camp-heritage.ts`). */
const CAMP_HERITAGE_LODGING_KEY = "camp-heritage";

/** The events held at Camp Heritage: the location text or the map venue's name names it (any capitals), or the event books Camp Heritage lodging. */
export const campHeritageEventWhere: Prisma.EventWhereInput = {
  OR: [
    { location: { contains: "camp heritage", mode: "insensitive" } },
    { mapSiteOrganization: { is: { type: "CAMP", name: { contains: "camp heritage", mode: "insensitive" } } } },
    { lodging: { is: { property: { is: { key: CAMP_HERITAGE_LODGING_KEY } } } } },
  ],
};

/** Whether this staff user holds an active Clubs Administrator grant of their own (not through the Union Admin role). */
export async function hasOwnClubsAdministratorGrant(userId: string, client: Client = getPrisma()): Promise<boolean> {
  const grant = await client.clubsAdministratorGrant.findFirst({ where: { userId, revokedAt: null }, select: { id: true } });
  return Boolean(grant);
}

/**
 * Whether this staff user may work as a Clubs Administrator: an active (not revoked) grant (#1225), or an active Union
 * Admin (#2365). Read fresh on every call.
 */
export async function hasActiveClubsAdministratorGrant(userId: string, client: Client = getPrisma()): Promise<boolean> {
  if (await hasOwnClubsAdministratorGrant(userId, client)) return true;
  if (!(await hasActiveUnionAdministratorGrant(userId, client))) return false;
  // Remembered for this request so audit rows name the role that was really used.
  recordUnionAdministratorActor(userId);
  return true;
}

/**
 * Whether the only reason this person works as a Clubs Administrator is the Union Admin role. Never true for a system
 * administrator. Such a person has no club health records and cannot hand out club roles.
 */
export async function isUnionOnlyClubsAdministrator(userId: string, client: Client = getPrisma()): Promise<boolean> {
  if (!(await hasActiveUnionAdministratorGrant(userId, client))) return false;
  if (await hasOwnClubsAdministratorGrant(userId, client)) return false;
  const user = await client.user.findUnique({ where: { id: userId }, select: { globalRole: true } });
  return user?.globalRole !== "SYSTEM_ADMIN";
}

/** Whether this staff user holds an active (not revoked) Youth Admin grant (#1685). Read fresh on every call. */
export async function hasActiveYouthAdministratorGrant(userId: string, client: Client = getPrisma()): Promise<boolean> {
  const grant = await client.youthAdministratorGrant.findFirst({ where: { userId, revokedAt: null }, select: { id: true } });
  return Boolean(grant);
}

/** `campHeritageEventWhere` for an event already read: its location text and, when read, its map venue name and lodging property key. */
export function isCampHeritageEvent(event: {
  location: string | null;
  mapSiteOrganization?: { name: string; type: string } | null;
  lodging?: { property: { key: string } } | null;
}): boolean {
  return (
    Boolean(event.location?.toLowerCase().includes("camp heritage")) ||
    (event.mapSiteOrganization?.type === "CAMP" && event.mapSiteOrganization.name.toLowerCase().includes("camp heritage")) ||
    event.lodging?.property.key === CAMP_HERITAGE_LODGING_KEY
  );
}

/** Whether the event's audience is CLUB, read from the database and never from the request. */
export async function isClubEvent(eventId: string, client: Client): Promise<boolean> {
  const event = await client.event.findUnique({ where: { id: eventId }, select: { audience: true } });
  return event?.audience === "CLUB";
}

/** The ids among `eventIds` that are club events this user administers through the Clubs Administrator role; empty for anyone else. */
export async function clubEventIdsAdministeredAsClubsAdministrator(userId: string, eventIds: readonly string[], client: Client = getPrisma()): Promise<Set<string>> {
  if (eventIds.length === 0 || !(await hasActiveClubsAdministratorGrant(userId, client))) return new Set();
  const events = await client.event.findMany({ where: { id: { in: [...eventIds] }, audience: "CLUB" }, select: { id: true } });
  return new Set(events.map((event) => event.id));
}

/** The ids among `eventIds` held at Camp Heritage that this user administers through the Youth Admin role; empty for anyone else. */
export async function campHeritageEventIdsAdministeredAsYouthAdministrator(userId: string, eventIds: readonly string[], client: Client = getPrisma()): Promise<Set<string>> {
  if (eventIds.length === 0 || !(await hasActiveYouthAdministratorGrant(userId, client))) return new Set();
  const events = await client.event.findMany({ where: { id: { in: [...eventIds] }, ...campHeritageEventWhere }, select: { id: true } });
  return new Set(events.map((event) => event.id));
}

/** Whether the event is the hidden conference billing container (#1688), which the Union Admin role does not open. */
async function isBillingContainerEvent(eventId: string, client: Client): Promise<boolean> {
  const event = await client.event.findUnique({ where: { id: eventId }, select: { isBillingContainer: true } });
  return event?.isBillingContainer === true;
}

/** The ids among `eventIds` this user administers through the Union Admin role (every one but the billing container); empty for anyone else. */
export async function eventIdsAdministeredAsUnionAdministrator(userId: string, eventIds: readonly string[], client: Client = getPrisma()): Promise<Set<string>> {
  if (eventIds.length === 0 || !(await hasActiveUnionAdministratorGrant(userId, client))) return new Set();
  const events = await client.event.findMany({ where: { id: { in: [...eventIds] }, isBillingContainer: false }, select: { id: true } });
  return new Set(events.map((event) => event.id));
}

/** The membership an active Union Admin holds on any event: EVENT_ADMIN, plus the extra grants of a real active membership. */
export function unionAdministratorMembership(userId: string, eventId: string, real: MembershipRecord | null): MembershipRecord {
  return {
    eventId,
    userId,
    role: "EVENT_ADMIN",
    status: "ACTIVE",
    permissions: real?.status === "ACTIVE" ? real.permissions : [],
    viaUnionAdministrator: true,
  };
}

/**
 * What a Youth Admin holds on a Camp Heritage event beyond the EVENT_ADMIN role: health information and invoice finalizing
 * (Caleb, 2026-12-16: "they will need health stuff and invoice finalizing"). Never part of a role, so they are added here, for
 * this role on these events only. The override of registration rules stays a system administrator's one-by-one grant.
 */
export const youthAdministratorExtraPermissions = ["VIEW_HEALTH_INFORMATION", "FINALIZE_INVOICES"] as const;

/** The permissions a Youth Admin holds on a Camp Heritage event: the EVENT_ADMIN set, the extras above, and a real membership's grants. */
export function youthAdministratorPermissions(realExtra: readonly MembershipRecord["permissions"][number][] = []) {
  return [...new Set([...rolePermissions.EVENT_ADMIN, ...youthAdministratorExtraPermissions, ...realExtra])];
}

/**
 * The ids of every open event held at Camp Heritage when this user is an active Youth Admin; empty for anyone else. The health
 * viewers read it as the events whose health information they may open (the event's own window and notice rules still apply).
 */
export async function campHeritageEventIdsForYouthHealth(userId: string, client: Client = getPrisma()): Promise<string[]> {
  if (!(await hasActiveYouthAdministratorGrant(userId, client))) return [];
  const events = await client.event.findMany({ where: { archivedAt: null, isBillingContainer: false, ...campHeritageEventWhere }, select: { id: true } });
  return events.map((event) => event.id);
}

/** The membership an active Youth Admin holds on a Camp Heritage event: EVENT_ADMIN, plus the extras above and the grants of a real active membership. */
export function youthAdministratorMembership(userId: string, eventId: string, real: MembershipRecord | null): MembershipRecord {
  return {
    eventId,
    userId,
    role: "EVENT_ADMIN",
    status: "ACTIVE",
    permissions: [...new Set([...(real?.status === "ACTIVE" ? real.permissions : []), ...youthAdministratorExtraPermissions])],
    viaYouthAdministrator: true,
  };
}

/** The membership an active Clubs Administrator holds on a club event: EVENT_ADMIN, plus the extra grants of a real active membership. */
export function clubsAdministratorMembership(userId: string, eventId: string, real: MembershipRecord | null): MembershipRecord {
  return {
    eventId,
    userId,
    role: "EVENT_ADMIN",
    status: "ACTIVE",
    permissions: real?.status === "ACTIVE" ? real.permissions : [],
    viaClubsAdministrator: true,
  };
}

/** The permissions a Clubs Administrator holds on a club event: the EVENT_ADMIN set plus a real membership's extra grants. */
export function clubsAdministratorPermissions(realExtra: readonly MembershipRecord["permissions"][number][] = []) {
  return [...new Set([...rolePermissions.EVENT_ADMIN, ...realExtra])];
}

/**
 * The membership this user holds on this event, as the permission checks see it: their real membership, raised to
 * EVENT_ADMIN when they are an active Clubs Administrator and the event is a club event, or an active Youth Admin and the event is
 * held at Camp Heritage (who then also holds health information and invoice finalizing there, even with a real assignment).
 * Null when they hold neither.
 */
export async function findEffectiveMembership(client: Client, userId: string, eventId: string): Promise<MembershipRecord | null> {
  const real = await client.eventMembership.findUnique({
    where: { eventId_userId: { eventId, userId } },
    select: { eventId: true, userId: true, role: true, status: true, permissions: true },
  });
  const realAdmin = real?.status === "ACTIVE" && real.role === "EVENT_ADMIN";
  // An active Youth Admin on a Camp Heritage event also holds the role's extras (health information, invoice finalizing),
  // whatever else they hold there, so this is read even when a real Event Admin assignment exists.
  const atCampHeritage = (await campHeritageEventIdsAdministeredAsYouthAdministrator(userId, [eventId], client)).has(eventId);
  const withExtras = (membership: MembershipRecord): MembershipRecord => (atCampHeritage ? { ...membership, permissions: [...new Set([...membership.permissions, ...youthAdministratorExtraPermissions])] } : membership);
  if (realAdmin) return withExtras(real);
  if ((await hasActiveUnionAdministratorGrant(userId, client)) && !(await isBillingContainerEvent(eventId, client))) {
    recordUnionAdministratorActor(userId);
    recordUnionAdministratorAccess(userId, eventId);
    return withExtras(unionAdministratorMembership(userId, eventId, real));
  }
  if ((await hasActiveClubsAdministratorGrant(userId, client)) && (await isClubEvent(eventId, client))) {
    // Remembered for this request so the audit rows it writes for this event carry the role (no query at write time).
    recordClubsAdministratorAccess(userId, eventId);
    return withExtras(clubsAdministratorMembership(userId, eventId, real));
  }
  if (atCampHeritage) {
    recordYouthAdministratorAccess(userId, eventId);
    return youthAdministratorMembership(userId, eventId, real);
  }
  return real;
}
