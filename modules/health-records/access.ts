import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AccessDeniedError } from "@/modules/access/authorization";
import { isActiveClubsAdministrator } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { campHeritageEventIdsForYouthHealth } from "@/modules/access/club-event-access";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { passkeysConfigured } from "@/modules/attendee-accounts/passkeys";
import { ROSTER_UNLOCK_HOURS, RosterAccessError, requireRosterAccess } from "@/modules/club-rosters/access";
import { coordinatorMinistriesForAccount, currentAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import type { AcknowledgmentViewer } from "@/modules/health-records/acknowledgment-domain";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { idShaped } from "@/modules/health-records/break-glass";
import { HEALTH_NOT_FOUND_MESSAGE, HealthRecordError } from "@/modules/health-records/errors";
import { requireHealthRecordsEnabled } from "@/modules/health-records/flag";
import type { HealthViewer } from "@/modules/health-records/domain";

/**
 * Turns the current session into a `HealthViewer` (#611). This is the only
 * place a session becomes health-record authority, and the flag is checked
 * first so a switched-off site never reaches a database read.
 *
 * - A club's director or deputy, past the roster's second step: their own
 *   club only, all year.
 * - A club Registrar, past the same second step (owner decision, 2026-10-14,
 *   #923): write-only. The viewer can enter a record, only when none exists, for their own
 *   club; `viewerCan` and the repository refuse every read. A reporter or
 *   another club's director is refused by the roster gate or by the role check.
 * - An Area Coordinator with a verified second sign-in step: view only, and
 *   only for members registered for an event inside its window (checked where
 *   the member is loaded, with the event id).
 * - System administrators: view only. Staff holding VIEW_HEALTH_INFORMATION on
 *   an event membership (the permission #658 introduced; a system administrator
 *   grants it): view only, for that event's attendees. Being an Event Admin or
 *   holding VIEW_SENSITIVE_DATA is not enough.
 */

type RefusedHealthAccess = { attempted: "CLUB_HEALTH_ACCESS" | "STAFF_HEALTH_ACCESS" | "COORDINATOR_HEALTH_ACCESS"; organizationId?: string; memberId?: string };

async function writeRefusedAccess(actor: { userId: string } | { accountId: string }, input: RefusedHealthAccess) {
  await writeAuditLog({
    actorUserId: "userId" in actor ? actor.userId : undefined,
    action: "HEALTH_RECORD_ACCESS_REFUSED",
    entityType: "HealthRecord",
    entityId: input.memberId ? idShaped(input.memberId) : input.organizationId ? idShaped(input.organizationId) : "none",
    summary: "A request for health record access was refused.",
    metadata: {
      ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {}),
      ...(input.organizationId ? { organizationId: idShaped(input.organizationId) } : {}),
      ...(input.memberId ? { rosterMemberId: idShaped(input.memberId) } : {}),
      attempted: input.attempted,
      reason: "ROLE_NOT_ALLOWED",
    },
  });
}

/**
 * Audits a refusal of a signed-in attendee (ADR 0005). A caller with no account
 * cannot be named and writes nothing. Never throws: the refusal stands.
 */
export async function auditRefusedAttendeeHealthAccess(input: RefusedHealthAccess) {
  try {
    const { account } = await getCurrentAttendee();
    if (account) await writeRefusedAccess({ accountId: account.id }, input);
  } catch (error) {
    const action = "Auditing a refused health record access failed";
    logError(action, error);
  }
}

/**
 * For the club portal and its API routes: the club's own director or deputy,
 * or its Registrar (write-only, #923). A system administrator (or a Clubs Administrator, #1232, marked in the audit)
 * "acting as" the director is a system administrator: view-only staff, never an editor of
 * health records.
 */
export async function requireHealthViewerForClub(organizationId: string, now = new Date(), memberId?: string): Promise<HealthViewer> {
  requireHealthRecordsEnabled();
  const refused = { attempted: "CLUB_HEALTH_ACCESS", organizationId, memberId } as const;
  const access = await requireRosterAccess(organizationId, now).catch(async (error: unknown) => {
    // Another club, or a role without the roster. Sign-in and second-step prompts are not refusals.
    if (error instanceof RosterAccessError && (error.code === "NOT_FOUND" || error.code === "ROLE_NOT_ALLOWED")) await auditRefusedAttendeeHealthAccess(refused);
    throw error;
  });
  if (access.actor.kind === "STAFF_ACTING") {
    return {
      kind: "SYSTEM_ADMIN",
      userId: access.actor.userId,
      actAsId: access.actor.actAsId,
      ...(access.actor.viaClubsAdministrator ? { viaClubsAdministrator: true as const } : {}),
    };
  }
  if (access.club.role === "REGISTRAR") {
    return { kind: "CLUB_REGISTRAR", organizationId: access.club.organizationId, accountId: access.actor.accountId };
  }
  if (!isClubFormsRole(access.club.role)) {
    await auditRefusedAttendeeHealthAccess(refused);
    throw new HealthRecordError("FORBIDDEN", "Health records are for the club's director and deputy.");
  }
  return { kind: "CLUB_LEADER", organizationId: access.club.organizationId, accountId: access.actor.accountId };
}

/**
 * For staff routes and pages: a system administrator, an active Clubs Administrator (#1225), or a user whose ACTIVE
 * event membership carries VIEW_HEALTH_INFORMATION (view only, for those events).
 */
export async function requireStaffHealthViewer(): Promise<HealthViewer> {
  requireHealthRecordsEnabled();
  const { user } = await getCurrentSession();
  if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
  if (user.globalRole === "SYSTEM_ADMIN") return { kind: "SYSTEM_ADMIN", userId: user.id };
  // A Clubs Administrator (#1225, Caleb 2026-10-26) sees what a system administrator sees here: same view-only access,
  // reasons, break-glass and audit. Read from the database now, so a revoke applies at once.
  if (await isActiveClubsAdministrator(user.id)) return { kind: "SYSTEM_ADMIN", userId: user.id, viaClubsAdministrator: true };
  const memberships = await getPrisma().eventMembership.findMany({
    where: { userId: user.id, status: "ACTIVE", permissions: { has: "VIEW_HEALTH_INFORMATION" } },
    select: { eventId: true, permissions: true },
  });
  // Re-check the grant itself, so a stale or odd row never widens access.
  const eventIds = memberships
    .filter((membership) => membership.permissions.includes("VIEW_HEALTH_INFORMATION"))
    .map((membership) => membership.eventId);
  // A Youth Admin also holds it on every event held at Camp Heritage (read from the database now, so a revoke applies at once).
  const allEventIds = [...new Set([...eventIds, ...(await campHeritageEventIdsForYouthHealth(user.id))])];
  if (allEventIds.length === 0) {
    try {
      await writeRefusedAccess({ userId: user.id }, { attempted: "STAFF_HEALTH_ACCESS" });
    } catch (error) {
      const action = "Auditing a refused health record access failed";
      logError(action, error);
    }
    throw new HealthRecordError("FORBIDDEN", "Health records need the health information permission.");
  }
  return { kind: "HEALTH_ROLE", userId: user.id, eventIds: allEventIds, ...(eventIds.length === 0 ? { viaYouthAdministrator: true as const } : {}) };
}

/**
 * For the Area Coordinator's event-scoped health view. `currentAreaCoordinator`
 * requires a verified second sign-in step; on top of that the step must have
 * been passed within `ROSTER_UNLOCK_HOURS`, the same as a director opening a
 * roster. Anyone who is not a coordinator is not found; a coordinator whose
 * step is too old is asked to confirm again.
 */
export async function requireAreaCoordinatorHealthViewer(now = new Date()): Promise<HealthViewer> {
  requireHealthRecordsEnabled();
  const account = await currentAreaCoordinator();
  if (!account) {
    await auditRefusedAttendeeHealthAccess({ attempted: "COORDINATOR_HEALTH_ACCESS" });
    throw new HealthRecordError("NOT_FOUND", HEALTH_NOT_FOUND_MESSAGE);
  }
  const { via, sessionId } = await getCurrentAttendee();
  const session = via === "attendee" && sessionId
    ? await getPrisma().attendeeSession.findUnique({ where: { id: sessionId }, select: { secondFactorVerifiedAt: true } })
    : null;
  const verifiedAt = session?.secondFactorVerifiedAt;
  if (!verifiedAt || now.getTime() - verifiedAt.getTime() > ROSTER_UNLOCK_HOURS * 3_600_000) {
    throw new HealthRecordError("STEP_UP_REQUIRED", "Confirm it's you with your authenticator code or passkey to open health records.");
  }
  return { kind: "AREA_COORDINATOR", accountId: account.id, kinds: await coordinatorMinistriesForAccount(account.id) };
}

/**
 * Which second steps the signed-in attendee can use to unlock, for the page that
 * asks a coordinator to confirm again. The same rule the roster's MFA_UNLOCK
 * state uses: an active authenticator, and a passkey once passkeys are on.
 */
export async function attendeeUnlockMethods() {
  const { account } = await getCurrentAttendee();
  if (!account) return { code: false, passkey: false };
  const prisma = getPrisma();
  const [enrollment, passkeyCount, passkeysOn] = await Promise.all([
    prisma.attendeeMfaEnrollment.findUnique({ where: { accountId: account.id }, select: { status: true } }),
    prisma.attendeePasskey.count({ where: { accountId: account.id, revokedAt: null } }),
    passkeysConfigured(),
  ]);
  return { code: enrollment?.status === "ACTIVE", passkey: passkeysOn && passkeyCount > 0 };
}

/**
 * Who is acknowledging the privacy notice (#923): the signed-in person, as a
 * staff user (`STAFF`) or an attendee account (`ATTENDEE`), and only if that
 * person could use health access at all. The acknowledgment grants nothing by
 * itself; this keeps the table to people the notice is for.
 */
export async function resolveAcknowledgmentViewer(as: "STAFF" | "ATTENDEE", now = new Date()): Promise<AcknowledgmentViewer> {
  requireHealthRecordsEnabled();
  if (as === "STAFF") {
    const viewer = await requireStaffHealthViewer();
    if (viewer.kind !== "SYSTEM_ADMIN" && viewer.kind !== "HEALTH_ROLE") throw new HealthRecordError("FORBIDDEN", "Health records need the health information permission.");
    return { kind: viewer.kind, userId: viewer.userId };
  }
  const { account } = await getCurrentAttendee();
  if (!account) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
  if (await currentAreaCoordinator()) return { kind: "AREA_COORDINATOR", accountId: account.id };
  const clubs = await listDirectedClubs(account.id, now);
  const broadest = clubs.some((club) => isClubFormsRole(club.role)) ? "CLUB_LEADER" : clubs.some((club) => club.role === "REGISTRAR") ? "CLUB_REGISTRAR" : null;
  if (!broadest) throw new HealthRecordError("FORBIDDEN", "Health records are for a club's director, deputy or Registrar, an Area Coordinator, or event health staff.");
  return { kind: broadest, accountId: account.id };
}
