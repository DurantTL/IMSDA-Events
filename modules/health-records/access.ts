import "server-only";

import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { AccessDeniedError } from "@/modules/access/authorization";
import { getCurrentSession } from "@/modules/access/current-session";
import { campHeritageEventIdsForYouthHealth, hasOwnClubsAdministratorGrant } from "@/modules/access/club-event-access";
import { getCurrentAttendee } from "@/modules/attendee-accounts/current-attendee";
import { passkeysConfigured } from "@/modules/attendee-accounts/passkeys";
import { ROSTER_UNLOCK_HOURS, RosterAccessError, requireRosterAccess } from "@/modules/club-rosters/access";
import { coordinatorMinistriesForAccount, currentAreaCoordinator, isAreaCoordinator } from "@/modules/organizations/area-coordinators";
import { listDirectedClubs } from "@/modules/organizations/director-access";
import { currentStaffActingContext } from "@/modules/organizations/staff-act-as";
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

/** What was being tried when access was refused, as stored on the audit row. */
export type AttemptedHealthAction =
  | "CLUB_HEALTH_ACCESS"
  | "STAFF_HEALTH_ACCESS"
  | "COORDINATOR_HEALTH_ACCESS"
  | "VIEW_RECORD"
  | "SAVE_RECORD"
  | "CONFIRM_RECORD"
  | "SEND_LINK"
  | "LIST_LINKS"
  | "REVOKE_LINK"
  | "IMPORT_PREVIEW"
  | "IMPORT_APPLY"
  | "ACKNOWLEDGE_NOTICE";

/** What the request was aimed at, by id, when the route knows it. */
export type HealthAccessTarget = { organizationId?: string; memberId?: string; eventId?: string; attempted?: AttemptedHealthAction };

type RefusedAccessReason = "ROLE_NOT_ALLOWED" | "CLUB_NOT_FOUND" | "SIGN_IN_REQUIRED" | "OWN_SESSION_REQUIRED";

type RefusedHealthAccess = HealthAccessTarget & { attempted: AttemptedHealthAction; reason?: RefusedAccessReason };

type RefusedActor = { userId?: string; actAsId?: string; accountId?: string };

async function writeRefusedAccess(actor: RefusedActor, input: RefusedHealthAccess) {
  const save = input.attempted === "SAVE_RECORD" || input.attempted === "CONFIRM_RECORD";
  await writeAuditLog({
    // No top-level eventId: that column feeds the event staff audit log. The event is in the metadata.
    actorUserId: actor.userId,
    action: save ? "HEALTH_RECORD_SAVE_REFUSED" : "HEALTH_RECORD_ACCESS_REFUSED",
    entityType: "HealthRecord",
    entityId: input.memberId ? idShaped(input.memberId) : input.organizationId ? idShaped(input.organizationId) : "none",
    summary: "A request for health record access was refused.",
    metadata: {
      ...(actor.accountId ? { actorAttendeeAccountId: actor.accountId } : {}),
      ...(actor.actAsId ? { actAsId: actor.actAsId } : {}),
      ...(input.organizationId ? { organizationId: idShaped(input.organizationId) } : {}),
      ...(input.memberId ? { rosterMemberId: idShaped(input.memberId) } : {}),
      ...(input.eventId ? { eventId: idShaped(input.eventId) } : {}),
      attempted: input.attempted,
      reason: input.reason ?? "ROLE_NOT_ALLOWED",
    },
  });
}

/** A coordinator by grant, on their own attendee session, who only still owes the second sign-in step. */
async function coordinatorSecondStepPending() {
  const { account, via } = await getCurrentAttendee();
  if (!account || via !== "attendee") return false;
  // Asked only after `currentAreaCoordinator` answered null, so with a grant the second step is what is left.
  return isAreaCoordinator(account.id);
}

/**
 * Audits a refusal on the attendee side (ADR 0005): the attendee account, the staff session, or both. A caller with
 * neither cannot be named and writes nothing. Never throws: the refusal stands.
 */
export async function auditRefusedAttendeeHealthAccess(input: RefusedHealthAccess, options: { unlessCoordinatorStepPending?: boolean } = {}) {
  try {
    if (options.unlessCoordinatorStepPending && await coordinatorSecondStepPending()) return;
    const { account } = await getCurrentAttendee();
    const { user } = await getCurrentSession();
    // A sign-in prompt is recorded only when a staff session says who was asked.
    if (!user && (!account || input.reason === "SIGN_IN_REQUIRED")) return;
    const acting = user ? await currentStaffActingContext() : null;
    await writeRefusedAccess({ accountId: account?.id, userId: user?.id, actAsId: acting?.actAsId }, input);
  } catch (error) {
    const action = "Auditing a refused health record access failed";
    logError(action, error);
  }
}

/** The roster gate's answers that are refusals. Its second-step and confirm-again prompts are not. */
const ROSTER_REFUSALS: Partial<Record<RosterAccessError["code"], RefusedAccessReason>> = {
  NOT_FOUND: "CLUB_NOT_FOUND",
  ROLE_NOT_ALLOWED: "ROLE_NOT_ALLOWED",
  // Recorded only when there is a staff session: without one there is nobody to name.
  SIGN_IN_REQUIRED: "SIGN_IN_REQUIRED",
  OWN_SESSION_REQUIRED: "OWN_SESSION_REQUIRED",
};

/**
 * For the club portal and its API routes: the club's own director or deputy,
 * or its Registrar (write-only, #923). A system administrator (or a Clubs Administrator, #1232, marked in the audit)
 * "acting as" the director is a system administrator: view-only staff, never an editor of
 * health records.
 */
export async function requireHealthViewerForClub(organizationId: string, now = new Date(), memberId?: string, attempted: AttemptedHealthAction = "CLUB_HEALTH_ACCESS"): Promise<HealthViewer> {
  requireHealthRecordsEnabled();
  const refused = { attempted, organizationId, memberId };
  const access = await requireRosterAccess(organizationId, now).catch(async (error: unknown) => {
    const reason = error instanceof RosterAccessError ? ROSTER_REFUSALS[error.code] : undefined;
    if (reason) await auditRefusedAttendeeHealthAccess({ ...refused, reason });
    throw error;
  });
  if (access.actor.kind === "STAFF_ACTING") {
    // Acting as a director through the Union Admin role (#2365) never opens health records.
    if (access.actor.viaUnionAdministrator) {
      await auditRefusedAttendeeHealthAccess(refused);
      throw new HealthRecordError("FORBIDDEN", "Health records need the health information permission.");
    }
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
export async function requireStaffHealthViewer(target: HealthAccessTarget = {}): Promise<HealthViewer> {
  requireHealthRecordsEnabled();
  const { user } = await getCurrentSession();
  if (!user) throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
  if (user.globalRole === "SYSTEM_ADMIN") return { kind: "SYSTEM_ADMIN", userId: user.id };
  // A Clubs Administrator (#1225, Caleb 2026-10-26) sees what a system administrator sees here: same view-only access,
  // reasons, break-glass and audit. Read from the database now, so a revoke applies at once.
  if (await hasOwnClubsAdministratorGrant(user.id)) return { kind: "SYSTEM_ADMIN", userId: user.id, viaClubsAdministrator: true };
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
      await writeRefusedAccess({ userId: user.id }, { ...target, attempted: target.attempted ?? "STAFF_HEALTH_ACCESS" });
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
export async function requireAreaCoordinatorHealthViewer(now = new Date(), target: HealthAccessTarget = {}): Promise<HealthViewer> {
  requireHealthRecordsEnabled();
  const account = await currentAreaCoordinator();
  if (!account) {
    await auditRefusedAttendeeHealthAccess({ ...target, attempted: target.attempted ?? "COORDINATOR_HEALTH_ACCESS" }, { unlessCoordinatorStepPending: true });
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
    const viewer = await requireStaffHealthViewer({ attempted: "ACKNOWLEDGE_NOTICE" });
    if (viewer.kind !== "SYSTEM_ADMIN" && viewer.kind !== "HEALTH_ROLE") throw new HealthRecordError("FORBIDDEN", "Health records need the health information permission.");
    return { kind: viewer.kind, userId: viewer.userId };
  }
  const { account } = await getCurrentAttendee();
  if (!account) {
    // Recorded only for a staff session with no attendee account; a signed-out visitor cannot be named.
    await auditRefusedAttendeeHealthAccess({ attempted: "ACKNOWLEDGE_NOTICE", reason: "SIGN_IN_REQUIRED" });
    throw new AccessDeniedError("Authentication is required.", 401, "AUTHENTICATION_REQUIRED");
  }
  if (await currentAreaCoordinator()) return { kind: "AREA_COORDINATOR", accountId: account.id };
  const clubs = await listDirectedClubs(account.id, now);
  const broadest = clubs.some((club) => isClubFormsRole(club.role)) ? "CLUB_LEADER" : clubs.some((club) => club.role === "REGISTRAR") ? "CLUB_REGISTRAR" : null;
  if (!broadest) {
    await auditRefusedAttendeeHealthAccess({ attempted: "ACKNOWLEDGE_NOTICE" }, { unlessCoordinatorStepPending: true });
    throw new HealthRecordError("FORBIDDEN", "Health records are for a club's director, deputy or Registrar, an Area Coordinator, or event health staff.");
  }
  return { kind: broadest, accountId: account.id };
}
