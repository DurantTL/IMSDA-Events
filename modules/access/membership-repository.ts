import "server-only";

import { isUnionCopy } from "@/modules/access/union-copy";
import { randomUUID } from "node:crypto";
import type { EventPermission, EventRole, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { wouldRemoveLastActiveEventAdmin } from "@/modules/access/membership-rules";
import { hashPassword } from "@/modules/access/passwords";
import { createOpaqueToken } from "@/modules/access/tokens";
import { rolePermissions } from "@/modules/access/permissions";
import { campHeritageEventIdsAdministeredAsYouthAdministrator, clubEventIdsAdministeredAsClubsAdministrator, clubsAdministratorPermissions, eventIdsAdministeredAsUnionAdministrator, youthAdministratorPermissions } from "@/modules/access/club-event-access";
import { stripHealthAccess } from "@/modules/coordinator-health/membership-grants";
import { stripInvoiceFinalizationAccess } from "@/modules/invoices/finalize-access";
import { stripRegistrationOverrideAccess } from "@/modules/staff-registration-drafts/override-access";

export class MembershipOperationError extends Error {
  constructor(
    public readonly code:
      | "MEMBERSHIP_NOT_FOUND"
      | "LAST_EVENT_ADMIN"
      | "USER_NOT_FOUND"
      | "LAST_SYSTEM_ADMIN",
    message: string,
  ) {
    super(message);
    this.name = "MembershipOperationError";
  }
}

export type StaffMembershipRecord = Awaited<ReturnType<typeof listStaffMemberships>>[number];

export async function listActiveEventPermissionsForUser(
  userId: string,
  eventIds: readonly string[],
) {
  if (eventIds.length === 0) return new Map<string, EventPermission[]>();
  const memberships = await getPrisma().eventMembership.findMany({
    where: {
      userId,
      eventId: { in: [...eventIds] },
      status: "ACTIVE",
    },
    select: {
      eventId: true,
      role: true,
      permissions: true,
    },
  });
  const byEvent = new Map(memberships.map((membership) => [
    membership.eventId,
    [...new Set([
      ...rolePermissions[membership.role],
      ...membership.permissions,
    ])] as EventPermission[],
  ]));
  // An active Clubs Administrator holds the EVENT_ADMIN set on every club event (#1643), on top of any real membership's extra grants.
  for (const eventId of await clubEventIdsAdministeredAsClubsAdministrator(userId, eventIds)) {
    const real = memberships.find((membership) => membership.eventId === eventId);
    byEvent.set(eventId, clubsAdministratorPermissions(real?.permissions) as EventPermission[]);
  }
  // An active Youth Admin holds the same set on every event held at Camp Heritage.
  for (const eventId of await campHeritageEventIdsAdministeredAsYouthAdministrator(userId, eventIds)) {
    const real = memberships.find((membership) => membership.eventId === eventId);
    byEvent.set(eventId, youthAdministratorPermissions([...(real?.permissions ?? []), ...(byEvent.get(eventId) ?? [])]) as EventPermission[]);
  }
  // An active Union Admin (#2365) holds the EVENT_ADMIN set on every event.
  for (const eventId of await eventIdsAdministeredAsUnionAdministrator(userId, eventIds)) {
    const real = memberships.find((membership) => membership.eventId === eventId);
    byEvent.set(eventId, [...new Set([...rolePermissions.EVENT_ADMIN, ...(real?.permissions ?? []), ...(byEvent.get(eventId) ?? [])])] as EventPermission[]);
  }
  return byEvent;
}

/** Each event's role for this user, where they have one (#428: club oversight is EVENT_ADMIN only), including a Clubs Administrator's on club events. */
export async function listActiveEventRolesForUser(
  userId: string,
  eventIds: readonly string[],
) {
  if (eventIds.length === 0) return new Map<string, EventRole>();
  const memberships = await getPrisma().eventMembership.findMany({
    where: {
      userId,
      eventId: { in: [...eventIds] },
      status: "ACTIVE",
    },
    select: { eventId: true, role: true },
  });
  const byEvent = new Map(memberships.map((membership) => [membership.eventId, membership.role]));
  // An active Clubs Administrator is the event administrator of every club event (#1643).
  for (const eventId of await clubEventIdsAdministeredAsClubsAdministrator(userId, eventIds)) byEvent.set(eventId, "EVENT_ADMIN");
  for (const eventId of await campHeritageEventIdsAdministeredAsYouthAdministrator(userId, eventIds)) byEvent.set(eventId, "EVENT_ADMIN");
  for (const eventId of await eventIdsAdministeredAsUnionAdministrator(userId, eventIds)) byEvent.set(eventId, "EVENT_ADMIN");
  return byEvent;
}

export async function listStaffMemberships(eventId: string) {
  const rows = await getPrisma().eventMembership.findMany({
    where: { eventId },
    orderBy: [{ status: "asc" }, { role: "asc" }, { user: { displayName: "asc" } }],
    select: {
      id: true,
      role: true,
      status: true,
      permissions: true,
      createdAt: true,
      updatedAt: true,
      user: {
        select: {
          id: true,
          displayName: true,
          email: true,
          jobTitle: true,
          phone: true,
          bio: true,
          globalRole: true,
          accountStatus: true,
          credential: { select: { disabledAt: true } },
          clubsAdministratorGrant: { select: { revokedAt: true } },
          unionAdministratorGrant: { select: { revokedAt: true } },
          // Only the version, never the storage keys (#1640).
          profilePhoto: { select: { storageKey: true, uploadedAt: true } },
        },
      },
    },
  });
  const unionCopy = rows.some((row) => row.user.unionAdministratorGrant && !row.user.unionAdministratorGrant.revokedAt) && (await isUnionCopy());
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    status: row.status,
    permissions: row.permissions,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    user: {
      id: row.user.id,
      displayName: row.user.displayName,
      email: row.user.email,
      jobTitle: row.user.jobTitle ?? "",
      phone: row.user.phone ?? "",
      bio: row.user.bio ?? "",
      globalRole: row.user.globalRole,
      accountStatus: row.user.accountStatus,
      accountDisabled: Boolean(row.user.credential?.disabledAt),
      /** An active Clubs Administrator grant (#1225); shown to system administrators on the Team page. */
      clubsAdministrator: Boolean(row.user.clubsAdministratorGrant && !row.user.clubsAdministratorGrant.revokedAt)
        || (unionCopy && Boolean(row.user.unionAdministratorGrant && !row.user.unionAdministratorGrant.revokedAt)),
      /** Milliseconds since the epoch of the profile photo (#1640), or null when there is none; used in the photo URL. */
      photoVersion: row.user.profilePhoto?.storageKey && row.user.profilePhoto.uploadedAt ? row.user.profilePhoto.uploadedAt.getTime() : null,
    },
  }));
}

type MembershipClient = Prisma.TransactionClient;

/**
 * Nobody — not even the inviting administrator — is handed a password. A staff login is created PENDING_ACTIVATION
 * with a hash of a random value nobody sees, and its owner sets the first password from an activation link.
 */
export async function createUnusableCredentialHash() {
  return hashPassword(`${createOpaqueToken()}-pending-activation`);
}

/**
 * Finds the staff login for an email or creates it (pending activation, unusable credential). Shared by adding a
 * colleague to an event and by the Staff and access invite (#1276), which can create a login with no event at all.
 * `credentialCreated` is true when the person still has to be sent an activation link.
 */
export async function findOrCreatePendingStaffUser(
  tx: MembershipClient,
  input: { email: string; displayName: string },
  unusableHash: string,
) {
  const email = input.email.trim().toLowerCase();
  let user = await tx.user.findUnique({ where: { email }, select: { id: true, credential: { select: { id: true } } } });
  let credentialCreated = false;
  const created = !user;
  if (!user) {
    user = await tx.user.create({
      data: {
        email,
        displayName: input.displayName.trim(),
        accountStatus: "PENDING_ACTIVATION",
        credential: { create: { passwordHash: unusableHash } },
      },
      select: { id: true, credential: { select: { id: true } } },
    });
    credentialCreated = true;
  } else {
    // An existing person keeps their own name; the name given here is only used for a new login.
    if (!user.credential) {
      await tx.authCredential.create({ data: { userId: user.id, passwordHash: unusableHash } });
      await tx.user.update({
        where: { id: user.id },
        data: { accountStatus: "PENDING_ACTIVATION", activatedAt: null },
      });
      credentialCreated = true;
    }
  }
  return { userId: user.id, email, credentialCreated, created };
}

/**
 * An active event role needs two-step sign-in, which is checked at sign-in. So when a membership becomes active for
 * someone with no confirmed authenticator, their open sessions end in the same transaction, as a Clubs Administrator
 * grant does, and the next sign-in asks for the second step. A passkey alone doesn't count: without a role, a
 * password sign-in doesn't ask for it. The actor's own session is never ended.
 */
async function endSessionsWithoutSecondStep(tx: MembershipClient, userId: string, actorUserId: string) {
  if (userId === actorUserId) return;
  const enrollment = await tx.userMfaEnrollment.findUnique({ where: { userId }, select: { status: true } });
  if (enrollment?.status === "ACTIVE") return;
  await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** Gives a staff login a role on an event (creating or reactivating its membership) and writes the audit entry. */
export async function assignEventMembership(
  tx: MembershipClient,
  eventId: string,
  actorUserId: string,
  user: { userId: string; email: string },
  input: { displayName: string; role: EventRole },
) {
  const existing = await tx.eventMembership.findUnique({ where: { eventId_userId: { eventId, userId: user.userId } } });
  // Health information access (#658) never survives a re-add: only a system administrator grants it again.
  if (existing) await stripHealthAccess(tx, existing, actorUserId, "RE_ADDED");
  // Nor does permission to finalize invoices (#167).
  if (existing) await stripInvoiceFinalizationAccess(tx, existing, actorUserId, "RE_ADDED");
  // Nor does permission to override registration rules (#1510).
  if (existing) await stripRegistrationOverrideAccess(tx, existing, actorUserId, "RE_ADDED");
  // The login's stored name, not the name typed in the invite: an existing person keeps their own.
  const stored = await tx.user.findUnique({ where: { id: user.userId }, select: { displayName: true } });
  const membership = existing
    ? await tx.eventMembership.update({ where: { id: existing.id }, data: { role: input.role, status: "ACTIVE" } })
    : await tx.eventMembership.create({ data: { eventId, userId: user.userId, role: input.role, status: "ACTIVE" } });
  if (existing?.status !== "ACTIVE") await endSessionsWithoutSecondStep(tx, user.userId, actorUserId);

  await writeAuditLog({
    eventId,
    actorUserId,
    action: existing ? "EVENT_MEMBERSHIP_REACTIVATED" : "EVENT_MEMBERSHIP_CREATED",
    entityType: "EventMembership",
    entityId: membership.id,
    correlationId: randomUUID(),
    summary: `${stored?.displayName ?? input.displayName.trim()} was assigned as ${input.role.toLowerCase().replaceAll("_", " ")}.`,
    metadata: { userId: user.userId, email: user.email, role: input.role, previousRole: existing?.role ?? null, previousStatus: existing?.status ?? null },
  }, tx);
  return membership;
}

export async function addStaffMembership(eventId: string, actorUserId: string, input: { email: string; displayName: string; role: EventRole }) {
  const email = input.email.trim().toLowerCase();
  const unusableHash = await createUnusableCredentialHash();
  const result = await getPrisma().$transaction(async (tx) => {
    const user = await findOrCreatePendingStaffUser(tx, input, unusableHash);
    await assignEventMembership(tx, eventId, actorUserId, user, input);
    return { credentialCreated: user.credentialCreated };
  });
  return { membership: (await listStaffMemberships(eventId)).find((row) => row.user.email === email)!, credentialCreated: result.credentialCreated };
}

export async function updateStaffMembership(eventId: string, membershipId: string, actorUserId: string, input: { role: EventRole; status: "ACTIVE" | "INACTIVE" }) {
  await getPrisma().$transaction(async (tx) => {
    const current = await tx.eventMembership.findFirst({
      where: { id: membershipId, eventId },
      include: { user: { select: { displayName: true, email: true } } },
    });
    if (!current) throw new MembershipOperationError("MEMBERSHIP_NOT_FOUND", "That staff assignment no longer exists.");

    if (current.role === "EVENT_ADMIN" && current.status === "ACTIVE") {
      const otherActiveAdminCount = await tx.eventMembership.count({
        where: { eventId, id: { not: current.id }, role: "EVENT_ADMIN", status: "ACTIVE" },
      });
      if (wouldRemoveLastActiveEventAdmin(current, input, otherActiveAdminCount)) {
        throw new MembershipOperationError("LAST_EVENT_ADMIN", "Assign another active event administrator before changing this account.");
      }
    }

    // Deactivating, or changing the role, removes health information access (#658); reactivating cannot bring it back.
    if (input.status === "INACTIVE" || current.status !== "ACTIVE" || input.role !== current.role) {
      const reason = input.status === "INACTIVE" ? "DEACTIVATED" : current.status !== "ACTIVE" ? "REACTIVATED" : "ROLE_CHANGED";
      await stripHealthAccess(tx, current, actorUserId, reason);
      // The same for permission to finalize invoices (#167): only a system administrator grants it again.
      await stripInvoiceFinalizationAccess(tx, current, actorUserId, reason);
      await stripRegistrationOverrideAccess(tx, current, actorUserId, reason);
    }
    const updated = await tx.eventMembership.update({ where: { id: current.id }, data: input });
    if (current.status !== "ACTIVE" && input.status === "ACTIVE") await endSessionsWithoutSecondStep(tx, current.userId, actorUserId);
    await writeAuditLog({
      eventId,
      actorUserId,
      action: current.status !== input.status ? "EVENT_MEMBERSHIP_STATUS_CHANGED" : "EVENT_MEMBERSHIP_ROLE_CHANGED",
      entityType: "EventMembership",
      entityId: current.id,
      correlationId: randomUUID(),
      summary: `${current.user.displayName} is now ${input.status.toLowerCase()} as ${input.role.toLowerCase().replaceAll("_", " ")}.`,
      metadata: { userId: current.userId, email: current.user.email, before: { role: current.role, status: current.status }, after: { role: updated.role, status: updated.status } },
    }, tx);
  });
  return (await listStaffMemberships(eventId)).find((row) => row.id === membershipId)!;
}

/**
 * Grants or removes `SYSTEM_ADMIN`. Before this existed, `globalRole` was
 * settable only by `prisma/seed.ts`, which made the seeded fictitious admin
 * load-bearing and impossible to retire. Callers must already have established
 * that the actor is a system administrator.
 *
 * Removing the last one is refused: `SYSTEM_ADMIN` is required to create an
 * event, so an empty set is unrecoverable without shell access.
 */
export async function setGlobalRole(
  targetUserId: string,
  actorUserId: string,
  globalRole: "SYSTEM_ADMIN" | null,
  eventId?: string,
) {
  return getPrisma().$transaction((tx) => applyGlobalRole(tx, targetUserId, actorUserId, globalRole, eventId));
}

/** `setGlobalRole` inside a caller's transaction, so an invite can create the login and its role together (#1276). */
export async function applyGlobalRole(
  tx: MembershipClient,
  targetUserId: string,
  actorUserId: string,
  globalRole: "SYSTEM_ADMIN" | null,
  eventId?: string,
) {
  const target = await tx.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, email: true, displayName: true, globalRole: true },
  });
  if (!target) {
    throw new MembershipOperationError("USER_NOT_FOUND", "That account no longer exists.");
  }
  if (target.globalRole === globalRole) return target;

  if (target.globalRole === "SYSTEM_ADMIN" && globalRole === null) {
    const remaining = await tx.user.count({
      // Only an activated login that can sign in can administer anything: an invited-but-never-activated one, one whose
      // sign-in is off (a cancelled invite), or one waiting for a two-step reset doesn't count.
      where: { globalRole: "SYSTEM_ADMIN", accountStatus: "ACTIVE", id: { not: target.id }, NOT: { credential: { is: { disabledAt: { not: null } } } }, AND: [{ NOT: { credential: { is: { secondStepHeldAt: { not: null } } } } }] },
    });
    if (remaining === 0) {
      throw new MembershipOperationError(
        "LAST_SYSTEM_ADMIN",
        "Grant another account system administrator access before removing this one.",
      );
    }
  }

  const updated = await tx.user.update({
    where: { id: target.id },
    data: { globalRole },
    select: { id: true, email: true, displayName: true, globalRole: true },
  });

  // A change of privilege must not be carried by a session that predates it.
  await tx.userSession.updateMany({
    where: { userId: target.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });

  await writeAuditLog({
    eventId,
    actorUserId,
    action: globalRole ? "SYSTEM_ADMIN_GRANTED" : "SYSTEM_ADMIN_REVOKED",
    entityType: "User",
    entityId: target.id,
    correlationId: randomUUID(),
    summary: globalRole
      ? `${target.displayName} was granted system administrator access.`
      : `${target.displayName} no longer has system administrator access.`,
    metadata: { email: target.email, before: target.globalRole, after: globalRole },
  }, tx);

  return updated;
}
