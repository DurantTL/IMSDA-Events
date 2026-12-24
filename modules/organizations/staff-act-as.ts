import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { isActiveClubsAdministrator, isActiveYouthAdministrator } from "@/modules/access/admin-roles";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";
import { getCurrentSession } from "@/modules/access/current-session";
import { isSessionIdle } from "@/modules/access/session-store";

/**
 * Staff "act as" Area Coordinator / club director (#442).
 *
 * Decisions (Caleb, 2026-09-25 and 2026-09-27): the staff user's own
 * attendee/portal account is never touched. Acting works entirely inside the
 * staff session — a `StaffActAs` row tied to it, not a grant on any attendee
 * account. Club and Area Coordinator pages resolve access from that row.
 * Club-director acting has full director powers, attributed to the staff
 * user, never to an attendee account that didn't act. Area Coordinator
 * acting is view only, with two changes allowed (Caleb, 2026-11-09, #1788):
 * emailing a club-form link, and changing the shared club report layouts.
 * Both are recorded under the staff user and the act-as. Every other
 * coordinator change (the optional tool switches, team permission decisions)
 * needs the coordinator's own account. `tests/area-coordinator-act-as-writes-1788.test.ts`
 * pins that list. Only one act-as is active per staff session, and
 * the window lasts two hours unless "Stop acting" or sign-out ends it first.
 *
 * Caleb, 2026-10-26 (#1232): an active Clubs Administrator may also act as a club's DIRECTOR, with the same powers and attribution.
 * Caleb, 2026-11-06: an active Clubs Administrator may also act as an Area Coordinator (the same access as above, same two-hour limit). Such an act-as is valid only while the grant is active: every
 * read re-checks the grant in the database, so a revoke ends it on the next request.
 * Caleb, 2026-11-08 (#1685): an active Youth Admin may act as an Area Coordinator only, never as a club director, with the same re-check.
 */

export const ACT_AS_MINUTES = 120;

export class StaffActAsError extends Error {
  constructor(public readonly code: "CLUB_NOT_FOUND" | "ACT_AS_CONFLICT", message: string) {
    super(message);
    this.name = "StaffActAsError";
  }
}

export type StaffActAsRole = "AREA_COORDINATOR" | "CLUB_DIRECTOR";

export type ActiveStaffActAs = {
  id: string;
  userId: string;
  staffSessionId: string;
  role: StaffActAsRole;
  organizationId: string | null;
  expiresAt: Date;
  /** Set when the acting user is an active Clubs Administrator, not a system administrator (#1232), so audit rows say so. */
  viaClubsAdministrator?: true;
  /** Set when the acting user is an active Youth Admin (#1685), so audit rows say so. Never set together with `viaClubsAdministrator`. */
  viaYouthAdministrator?: true;
  /** Set when `viaClubsAdministrator` comes only from the Union Admin role (#2365), which never opens health records. */
  healthExcluded?: true;
};

/**
 * The staff session's own validity (and that its user is the act-as's user
 * and still a system administrator or an active Clubs Administrator), independent of whether it is expired,
 * revoked, or idle right now — the same rules `getCurrentSession` checks.
 * An act-as is never active once its staff session itself is dead, even
 * before anything writes `endedAt`. Returns who is acting, or null when the session no longer counts.
 */
async function staffSessionIsValid(
  staffSessionId: string,
  actingUserId: string,
  now: Date,
  role: StaffActAsRole,
): Promise<{ viaClubsAdministrator: boolean; viaYouthAdministrator: boolean; healthExcluded: boolean } | null> {
  const session = await getPrisma().userSession.findUnique({
    where: { id: staffSessionId },
    select: {
      expiresAt: true,
      revokedAt: true,
      lastSeenAt: true,
      user: { select: { id: true, globalRole: true, accountStatus: true, credential: { select: { disabledAt: true } } } },
    },
  });
  if (!session || session.revokedAt || session.expiresAt <= now) return null;
  // The act-as belongs to this session's own user, who is still a system administrator, or an active Clubs Administrator
  // (as a club director or, since 2026-11-06, as an Area Coordinator).
  if (session.user.id !== actingUserId) return null;
  // Everyone else is a Clubs Administrator, or a Youth Admin for an Area Coordinator act-as only (#1685). Each is read from the database now.
  let viaClubsAdministrator = false;
  let viaYouthAdministrator = false;
  let healthExcluded = false;
  if (session.user.globalRole !== "SYSTEM_ADMIN") {
    if (await isActiveClubsAdministrator(session.user.id)) {
      viaClubsAdministrator = true;
      healthExcluded = await isUnionOnlyClubsAdministrator(session.user.id);
    }
    else if (role === "AREA_COORDINATOR" && (await isActiveYouthAdministrator(session.user.id))) viaYouthAdministrator = true;
    else return null;
  }
  if (!session.user.credential || session.user.credential.disabledAt) return null;
  if (session.user.accountStatus !== "ACTIVE") return null;
  if (isSessionIdle(session.lastSeenAt, now)) return null;
  return { viaClubsAdministrator, viaYouthAdministrator, healthExcluded };
}

/**
 * The staff session's active act-as, or null. Active means: not ended,
 * `expiresAt` still in the future, and the staff session itself still valid.
 * A row past its `expiresAt` is opportunistically marked `EXPIRED` so it
 * stops showing as active anywhere else that reads it directly, but that
 * write is best-effort — the read above already treats it as inactive.
 */
export async function resolveActiveActAs(staffSessionId: string, now = new Date()): Promise<ActiveStaffActAs | null> {
  const row = await getPrisma().staffActAs.findFirst({
    where: { staffSessionId, endedAt: null },
    select: { id: true, userId: true, staffSessionId: true, role: true, organizationId: true, expiresAt: true },
  });
  if (!row) return null;
  if (row.expiresAt <= now) {
    await getPrisma().staffActAs.updateMany({
      where: { id: row.id, endedAt: null },
      data: { endedAt: now, endedReason: "EXPIRED" },
    }).catch(() => {});
    return null;
  }
  const valid = await staffSessionIsValid(staffSessionId, row.userId, now, row.role);
  if (!valid) return null;
  if (valid.viaClubsAdministrator) return { ...row, viaClubsAdministrator: true, ...(valid.healthExcluded ? { healthExcluded: true as const } : {}) };
  return valid.viaYouthAdministrator ? { ...row, viaYouthAdministrator: true } : row;
}

export type StaffActingContext = {
  userId: string;
  staffSessionId: string;
  actAsId: string;
  role: StaffActAsRole;
  organizationId: string | null;
  expiresAt: Date;
  /** Set when the acting user is an active Clubs Administrator, not a system administrator (#1232), so audit rows say so. */
  viaClubsAdministrator?: true;
  /** Set when the acting user is an active Youth Admin (#1685), so audit rows say so. */
  viaYouthAdministrator?: true;
  /** Set when `viaClubsAdministrator` comes only from the Union Admin role (#2365), which never opens health records. */
  healthExcluded?: true;
};

/**
 * The signed-in staff member's active act-as, from the staff session alone.
 * Only the own act-as on this very session of a still-active system administrator, or of an active Clubs Administrator
 * (as a club director or an Area Coordinator), counts: a row for another user or another session is never used.
 */
export async function currentStaffActingContext(): Promise<StaffActingContext | null> {
  const { user, sessionId } = await getCurrentSession();
  if (!user || !sessionId) return null;
  const active = await resolveActiveActAs(sessionId);
  if (!active || active.userId !== user.id || active.staffSessionId !== sessionId) return null;
  return {
    userId: active.userId,
    staffSessionId: active.staffSessionId,
    actAsId: active.id,
    role: active.role,
    organizationId: active.organizationId,
    expiresAt: active.expiresAt,
    ...(active.viaClubsAdministrator ? { viaClubsAdministrator: true as const } : {}),
    ...(active.viaYouthAdministrator ? { viaYouthAdministrator: true as const } : {}),
    ...(active.healthExcluded ? { healthExcluded: true as const } : {}),
  };
}

async function endActiveActAs(
  tx: Prisma.TransactionClient,
  staffSessionId: string,
  reason: "REPLACED",
  now: Date,
) {
  await tx.staffActAs.updateMany({
    where: { staffSessionId, endedAt: null },
    data: { endedAt: now, endedReason: reason },
  });
}

function isActiveActAsConflict(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * Two starts racing on one staff session: both end "the active act-as" (none
 * yet), then both insert, and the partial unique index (one active row per
 * session) refuses the second. Retry once — the retry ends the winner's row
 * as REPLACED, like any restart — and report a conflict (409) if it races again.
 */
async function startWithRetry<T>(start: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await start();
    } catch (error) {
      if (!isActiveActAsConflict(error)) throw error;
      if (attempt >= 1) {
        throw new StaffActAsError("ACT_AS_CONFLICT", "Another act-as was starting at the same moment. Try again.");
      }
    }
  }
}

type ActAsStaff = { id: string; viaClubsAdministrator?: true; viaYouthAdministrator?: true };

function actorLabel(staff: ActAsStaff) {
  if (staff.viaYouthAdministrator) return "A Youth Admin";
  return staff.viaClubsAdministrator ? "A Clubs Administrator" : "A system administrator";
}

function actorRoleMetadata(staff: ActAsStaff) {
  if (staff.viaYouthAdministrator) return { actorRole: "YOUTH_ADMINISTRATOR" };
  return staff.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {};
}

/** Starts (or restarts) acting as an Area Coordinator for the staff session (#442). Ends any active act-as first. */
export async function actAsAreaCoordinator(staff: { id: string; viaClubsAdministrator?: true; viaYouthAdministrator?: true }, staffSessionId: string, now = new Date()) {
  const expiresAt = new Date(now.getTime() + ACT_AS_MINUTES * 60_000);
  return startWithRetry(() => getPrisma().$transaction(async (tx) => {
    await endActiveActAs(tx, staffSessionId, "REPLACED", now);
    const row = await tx.staffActAs.create({
      data: { userId: staff.id, staffSessionId, role: "AREA_COORDINATOR", organizationId: null, startedAt: now, expiresAt },
      select: { id: true },
    });
    await writeAuditLog({
      actorUserId: staff.id,
      action: "ACT_AS_AREA_COORDINATOR",
      entityType: "StaffActAs",
      entityId: row.id,
      summary: `${actorLabel(staff)} is acting as an Area Coordinator for a limited time.`,
      metadata: { actAsId: row.id, expiresAt: expiresAt.toISOString(), ...actorRoleMetadata(staff) },
    }, tx);
    return { expiresAt, actAsId: row.id };
  }));
}

/** Starts (or restarts) acting as a club's Director for the staff session (#442). Ends any active act-as first. */
export async function actAsClubDirector(staff: { id: string; viaClubsAdministrator?: true }, staffSessionId: string, organizationId: string, now = new Date()) {
  const expiresAt = new Date(now.getTime() + ACT_AS_MINUTES * 60_000);
  return startWithRetry(() => getPrisma().$transaction(async (tx) => {
    const club = await tx.organization.findUnique({ where: { id: organizationId }, select: { type: true, isActive: true, name: true } });
    if (!club || club.type !== "CLUB" || !club.isActive) {
      throw new StaffActAsError("CLUB_NOT_FOUND", "That club could not be found, or it's inactive.");
    }
    await endActiveActAs(tx, staffSessionId, "REPLACED", now);
    const row = await tx.staffActAs.create({
      data: { userId: staff.id, staffSessionId, role: "CLUB_DIRECTOR", organizationId, startedAt: now, expiresAt },
      select: { id: true },
    });
    await writeAuditLog({
      actorUserId: staff.id,
      action: "ACT_AS_CLUB_DIRECTOR",
      entityType: "StaffActAs",
      entityId: row.id,
      summary: `${staff.viaClubsAdministrator ? "A Clubs Administrator" : "A system administrator"} is acting as director of ${club.name} for a limited time.`,
      metadata: { actAsId: row.id, organizationId, expiresAt: expiresAt.toISOString(), ...(staff.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) },
    }, tx);
    return { expiresAt, actAsId: row.id, clubName: club.name };
  }));
}

/**
 * Where "Stop acting" should send the staff member (#466): the club's own
 * staff record when they were acting as its Director (so they land back on
 * a page their still-signed-in staff session can see), otherwise the clubs
 * list (`fallback`: a Clubs Administrator, #1232, has no Clubs and churches
 * list, so the route passes the clubs summary). Never the page they were just
 * acting from — with the act-as gone, that page can belong to the attendee
 * portal and redirect to sign-in.
 */
export function stopActingHref(stopped: { role: StaffActAsRole; organizationId: string | null } | null, fallback = "/admin/organizations") {
  if (stopped?.role === "CLUB_DIRECTOR" && stopped.organizationId) {
    return `/admin/organizations/${encodeURIComponent(stopped.organizationId)}/club`;
  }
  return fallback;
}

/** Ends the staff session's active act-as right away ("Stop acting"). Returns null when nothing was active. */
export async function stopActingAs(staff: { id: string; viaClubsAdministrator?: true; viaYouthAdministrator?: true }, staffSessionId: string, now = new Date()) {
  return getPrisma().$transaction(async (tx) => {
    const active = await tx.staffActAs.findFirst({
      where: { staffSessionId, endedAt: null },
      select: { id: true, role: true, organizationId: true },
    });
    if (!active) return null;
    const ended = await tx.staffActAs.updateMany({ where: { id: active.id, endedAt: null }, data: { endedAt: now, endedReason: "STOPPED" } });
    if (ended.count === 0) return null;
    await writeAuditLog({
      actorUserId: staff.id,
      action: "ACT_AS_STOPPED",
      entityType: "StaffActAs",
      entityId: active.id,
      summary: `${actorLabel(staff)} stopped acting as a club role.`,
      metadata: { actAsId: active.id, role: active.role, organizationId: active.organizationId, ...actorRoleMetadata(staff) },
    }, tx);
    return active;
  });
}

/** Ends the staff session's active act-as because the staff member signed out (#442). Never throws: sign-out must still succeed. */
export async function endActiveActAsOnSignOut(staffSessionId: string, now = new Date()) {
  const prisma = getPrisma();
  const active = await prisma.staffActAs.findFirst({
    where: { staffSessionId, endedAt: null },
    select: { id: true, userId: true, role: true, organizationId: true },
  });
  if (!active) return;
  await prisma.$transaction(async (tx) => {
    // Guarded on `endedAt: null`: a concurrent Stop acting (or restart) that
    // already ended this row keeps its own reason.
    const ended = await tx.staffActAs.updateMany({ where: { id: active.id, endedAt: null }, data: { endedAt: now, endedReason: "SIGNED_OUT" } });
    if (ended.count === 0) return;
    await writeAuditLog({
      actorUserId: active.userId,
      action: "ACT_AS_STOPPED",
      entityType: "StaffActAs",
      entityId: active.id,
      summary: "Acting as a club role ended because the staff member signed out.",
      metadata: { actAsId: active.id, role: active.role, organizationId: active.organizationId, reason: "SIGNED_OUT" },
    }, tx);
  }).catch(() => {});
}
