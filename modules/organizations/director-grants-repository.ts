import "server-only";

import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { requireMayHandOutClubRoles, UNION_LIMITED_CLUB_ROLES } from "@/modules/access/union-role-limits";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { createClubTeamInvite } from "@/modules/club-imports/invites";
import { ACT_AS_OWN_ACCOUNT_MESSAGE, isActingAdminsOwnEmail } from "@/modules/organizations/act-as-own-account";
import { accountHasTwoStepOn, accountIdsWithTwoStepOn } from "@/modules/attendee-accounts/two-step-status";
import { queueClubRoleGivenEmail } from "@/modules/organizations/club-role-notice";
import {
  clubDirectorRoleLabels,
  clubRoleIsAssignableByClub,
  directorGrantIsActive,
  directorGrantStatus,
  directorGrantWindowsOverlap,
  type ClubRole,
} from "@/modules/organizations/director-grants-domain";
import type { CreateClubTeamGrantInput, CreateDirectorGrantInput } from "@/modules/organizations/director-grants-schemas";
import { OrganizationOperationError } from "@/modules/organizations/repository";
import { VISITING_CLUB_PAST_WINDOW_MESSAGE, visitingClubPastWindow } from "@/modules/visiting-clubs/domain";
import { isYouthLimitedAccountId } from "@/modules/youth-accounts/roster-match";

const grantInclude = {
  attendeeAccount: { select: { id: true, displayName: true, email: true } },
  grantedBy: { select: { id: true, displayName: true } },
  revokedBy: { select: { id: true, displayName: true } },
} satisfies Prisma.ClubDirectorGrantInclude;

type StoredGrant = Prisma.ClubDirectorGrantGetPayload<{ include: typeof grantInclude }>;

function serializeGrant(grant: StoredGrant, now: Date, twoStepOn: boolean) {
  return {
    id: grant.id,
    organizationId: grant.organizationId,
    role: grant.role,
    status: directorGrantStatus(grant, now),
    effectiveFrom: grant.effectiveFrom.toISOString(),
    effectiveTo: grant.effectiveTo?.toISOString() ?? null,
    reason: grant.reason,
    revokedAt: grant.revokedAt?.toISOString() ?? null,
    revokeReason: grant.revokeReason,
    createdAt: grant.createdAt.toISOString(),
    account: grant.attendeeAccount,
    /** Only a yes or no: whether this person has an authenticator app or passkey set up (#1410). */
    twoStepOn,
    grantedBy: grant.grantedBy,
    revokedBy: grant.revokedBy,
  };
}

export type DirectorGrantRecord = ReturnType<typeof serializeGrant>;

async function requireClub(
  tx: Prisma.TransactionClient,
  organizationId: string,
  { mustBeActive }: { mustBeActive: boolean },
) {
  const club = await tx.organization.findUnique({
    where: { id: organizationId },
    select: { id: true, name: true, type: true, isActive: true, clubKind: true, guestEventId: true, guestEvent: { select: { endsAt: true } } },
  });
  if (!club) {
    throw new OrganizationOperationError("ORGANIZATION_NOT_FOUND", "That club could not be found.");
  }
  if (club.type !== "CLUB") {
    throw new OrganizationOperationError("CLUB_REQUIRED", "Directors can only be assigned to clubs.");
  }
  if (mustBeActive && !club.isActive) {
    throw new OrganizationOperationError(
      "CLUB_INACTIVE",
      "That club is inactive. Reactivate it before assigning a director.",
    );
  }
  return club;
}

export async function listDirectorGrants(organizationId: string, now = new Date()) {
  const prisma = getPrisma();
  const club = await requireClub(prisma, organizationId, { mustBeActive: false });
  const grants = await prisma.clubDirectorGrant.findMany({
    where: { organizationId },
    include: grantInclude,
    orderBy: [{ revokedAt: { sort: "desc", nulls: "first" } }, { effectiveFrom: "desc" }],
  });
  const twoStep = await accountIdsWithTwoStepOn(grants.map((grant) => grant.attendeeAccountId));
  return { club, grants: grants.map((grant) => serializeGrant(grant, now, twoStep.has(grant.attendeeAccountId))) };
}

function isSerializationFailure(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
}

/**
 * Serializable so two staff members granting the same person at once cannot
 * both pass the overlap check.
 */
async function serializable<T>(work: (tx: Prisma.TransactionClient) => Promise<T>) {
  const prisma = getPrisma();
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isSerializationFailure(error) || attempt === 2) throw error;
    }
  }
}

export async function createDirectorGrant(
  organizationId: string,
  input: CreateDirectorGrantInput,
  actorUserId: string,
  now = new Date(),
) {
  let given: { accountId: string; displayName: string; email: string; twoStepOn: boolean; messageId: string | null } | null = null as { accountId: string; displayName: string; email: string; twoStepOn: boolean; messageId: string | null } | null;
  const effectiveFrom = input.effectiveFrom ? new Date(input.effectiveFrom) : now;
  const effectiveTo = input.effectiveTo ? new Date(input.effectiveTo) : null;
  if (effectiveTo && (effectiveTo <= effectiveFrom || effectiveTo <= now)) {
    throw new OrganizationOperationError(
      "DIRECTOR_GRANT_WINDOW_INVALID",
      "The end date must be after the start date and in the future.",
    );
  }

  if (UNION_LIMITED_CLUB_ROLES.includes(input.role)) await requireMayHandOutClubRoles(actorUserId);

  await serializable(async (tx) => {
    const club = await requireClub(tx, organizationId, { mustBeActive: true });
    if (visitingClubPastWindow(club, now)) {
      throw new OrganizationOperationError("VISITING_CLUB_PAST_WINDOW", VISITING_CLUB_PAST_WINDOW_MESSAGE);
    }
    const account = await tx.attendeeAccount.findUnique({
      where: { email: input.email },
      select: { id: true, email: true, displayName: true, status: true, emailVerifiedAt: true, disabledAt: true },
    });
    if (!account || account.status !== "ACTIVE" || !account.emailVerifiedAt || account.disabledAt) {
      throw new OrganizationOperationError(
        "ATTENDEE_ACCOUNT_NOT_FOUND",
        "No active, verified account uses that email. Ask the director to create one at /account/sign-up and verify their email, then try again.",
      );
    }

    if (await isYouthLimitedAccountId(tx, account.id, now)) {
      throw new OrganizationOperationError("ATTENDEE_ACCOUNT_NOT_FOUND", "Club roles are for adults.");
    }

    const existing = await tx.clubDirectorGrant.findMany({
      where: { organizationId, attendeeAccountId: account.id, revokedAt: null },
      select: { effectiveFrom: true, effectiveTo: true },
    });
    if (existing.some((grant) => directorGrantWindowsOverlap(grant, { effectiveFrom, effectiveTo }))) {
      throw new OrganizationOperationError(
        "DIRECTOR_GRANT_CONFLICT",
        "This person already has a role in this club during those dates. Revoke or end it first.",
      );
    }

    const grant = await tx.clubDirectorGrant.create({
      data: {
        organizationId,
        attendeeAccountId: account.id,
        role: input.role,
        effectiveFrom,
        effectiveTo,
        reason: input.reason,
        grantedByUserId: actorUserId,
      },
    });
    await writeAuditLog({
      actorUserId,
      action: "CLUB_DIRECTOR_GRANTED",
      entityType: "ClubDirectorGrant",
      entityId: grant.id,
      summary: `Granted ${clubDirectorRoleLabels[input.role].toLocaleLowerCase("en-US")} access to ${club.name}.`,
      metadata: {
        organizationId,
        attendeeAccountId: account.id,
        role: input.role,
        effectiveFrom: effectiveFrom.toISOString(),
        effectiveTo: effectiveTo?.toISOString() ?? null,
      },
    }, tx);
    // One email per grant (#1410), queued with the grant. The person is told about two-step sign-in only if they lack it.
    const twoStepOn = await accountHasTwoStepOn(account.id);
    const messageId = await queueClubRoleGivenEmail(tx, {
      grantId: grant.id,
      accountId: account.id,
      email: account.email,
      displayName: account.displayName,
      organizationId,
      clubName: club.name,
      role: input.role,
      startsOn: input.effectiveFrom ? effectiveFrom : null,
      twoStepOn,
    });
    given = { accountId: account.id, displayName: account.displayName, email: account.email, twoStepOn, messageId };
  });

  return { ...(await listDirectorGrants(organizationId, now)), given };
}

export async function revokeDirectorGrant(
  organizationId: string,
  grantId: string,
  reason: string,
  actorUserId: string,
  now = new Date(),
) {
  await serializable(async (tx) => {
    const club = await requireClub(tx, organizationId, { mustBeActive: false });
    const revoked = await tx.clubDirectorGrant.updateMany({
      where: { id: grantId, organizationId, revokedAt: null },
      data: { revokedAt: now, revokedByUserId: actorUserId, revokeReason: reason },
    });
    if (revoked.count === 0) {
      const grant = await tx.clubDirectorGrant.findFirst({
        where: { id: grantId, organizationId },
        select: { id: true },
      });
      throw grant
        ? new OrganizationOperationError("DIRECTOR_GRANT_ALREADY_REVOKED", "That role was already revoked.")
        : new OrganizationOperationError("DIRECTOR_GRANT_NOT_FOUND", "That role could not be found.");
    }
    await writeAuditLog({
      actorUserId,
      action: "CLUB_DIRECTOR_REVOKED",
      entityType: "ClubDirectorGrant",
      entityId: grantId,
      summary: `Revoked a club role for ${club.name}.`,
      metadata: { organizationId, reason },
    }, tx);
  });

  return listDirectorGrants(organizationId, now);
}

const NO_TEAM_ACCOUNT_MESSAGE =
  "No active, verified account uses that email. Ask them to create one at /account/sign-up and verify their email, then try again.";

/**
 * The club's current team as its own director or deputy sees it (#375):
 * active roles only, with names and account emails. No staff reasons or
 * history, which stay on the staff screen.
 */
export async function listClubTeam(organizationId: string, now = new Date()) {
  const grants = await getPrisma().clubDirectorGrant.findMany({
    where: {
      organizationId,
      revokedAt: null,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
    },
    orderBy: [{ role: "asc" }, { attendeeAccount: { displayName: "asc" } }],
    select: {
      id: true,
      role: true,
      effectiveFrom: true,
      effectiveTo: true,
      revokedAt: true,
      attendeeAccount: { select: { id: true, displayName: true, email: true } },
    },
  });
  return grants
    .filter((grant) => directorGrantIsActive(grant, now))
    .map((grant) => ({
      id: grant.id,
      role: grant.role as ClubRole,
      accountId: grant.attendeeAccount.id,
      displayName: grant.attendeeAccount.displayName,
      email: grant.attendeeAccount.email,
      since: grant.effectiveFrom.toISOString(),
      removableByClub: clubRoleIsAssignableByClub(grant.role),
    }));
}

export type ClubTeamMember = Awaited<ReturnType<typeof listClubTeam>>[number];

/**
 * A club director or deputy gives someone the Registrar or Reporter role
 * (#375). No verified account yet? An invite is created and emailed instead
 * (#425); it becomes this same grant when they sign up and accept it.
 */
/** Never an attendee account credited for a staff action (#442): `userId` (with `actAsId`) for a staff "act as" director. */
export type ClubTeamActor = { accountId: string } | { userId: string; actAsId: string };

export async function grantClubTeamRole(
  organizationId: string,
  input: CreateClubTeamGrantInput,
  actor: ClubTeamActor,
  now = new Date(),
) {
  if (!clubRoleIsAssignableByClub(input.role)) {
    throw new OrganizationOperationError("DIRECTOR_GRANT_ROLE_NOT_ALLOWED", "Only conference staff can assign directors and deputies.");
  }
  if (await isActingAdminsOwnEmail(actor, input.email)) {
    throw new OrganizationOperationError("ACT_AS_OWN_ACCOUNT_NOT_ALLOWED", ACT_AS_OWN_ACCOUNT_MESSAGE);
  }
  if ("userId" in actor && UNION_LIMITED_CLUB_ROLES.includes(input.role)) await requireMayHandOutClubRoles(actor.userId);
  const prisma = getPrisma();
  const account = await prisma.attendeeAccount.findUnique({
    where: { email: input.email },
    select: { id: true, email: true, displayName: true, status: true, emailVerifiedAt: true, disabledAt: true },
  });
  // A disabled or non-ACTIVE account is refused outright (#425), not silently invited: inviting it
  // would let the invite's acceptance route around whatever put the account in that state.
  if (account && (account.status !== "ACTIVE" || account.disabledAt)) {
    throw new OrganizationOperationError(
      "ATTENDEE_ACCOUNT_NOT_FOUND",
      NO_TEAM_ACCOUNT_MESSAGE,
    );
  }
  const hasVerifiedAccount = Boolean(account?.emailVerifiedAt);

  if (!hasVerifiedAccount) {
    const { messageId } = await createClubTeamInvite(organizationId, { email: input.email, role: input.role }, actor, now);
    return { team: await listClubTeam(organizationId, now), invited: true, messageId };
  }
  const accountId = account!.id;

  let messageId: string | null = null;
  await serializable(async (tx) => {
    const club = await requireClub(tx, organizationId, { mustBeActive: true });
    if (visitingClubPastWindow(club, now)) {
      throw new OrganizationOperationError("VISITING_CLUB_PAST_WINDOW", VISITING_CLUB_PAST_WINDOW_MESSAGE);
    }
    if (await isYouthLimitedAccountId(tx, accountId, now)) {
      throw new OrganizationOperationError("ATTENDEE_ACCOUNT_NOT_FOUND", NO_TEAM_ACCOUNT_MESSAGE);
    }
    const existing = await tx.clubDirectorGrant.findMany({
      where: { organizationId, attendeeAccountId: accountId, revokedAt: null },
      select: { effectiveFrom: true, effectiveTo: true },
    });
    if (existing.some((grant) => directorGrantWindowsOverlap(grant, { effectiveFrom: now, effectiveTo: null }))) {
      throw new OrganizationOperationError(
        "DIRECTOR_GRANT_CONFLICT",
        "This person already has a role in this club. Remove it first to change it.",
      );
    }
    const grant = await tx.clubDirectorGrant.create({
      data: {
        organizationId,
        attendeeAccountId: accountId,
        role: input.role,
        effectiveFrom: now,
        reason: "Given by the club's director or deputy.",
        ...("accountId" in actor ? { grantedByAccountId: actor.accountId } : { grantedByUserId: actor.userId }),
      },
      select: { id: true },
    });
    await writeAuditLog({
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "CLUB_ROLE_GRANTED",
      entityType: "ClubDirectorGrant",
      entityId: grant.id,
      summary: `Club leader gave ${clubDirectorRoleLabels[input.role].toLocaleLowerCase("en-US")} access to ${club.name}.`,
      metadata: {
        organizationId,
        attendeeAccountId: accountId,
        role: input.role,
        ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId }),
      },
    }, tx);

    // One email per grant (#1410); the grant stands even where account email isn't configured (local dev).
    messageId = await queueClubRoleGivenEmail(tx, {
      grantId: grant.id,
      accountId,
      email: input.email,
      displayName: account!.displayName,
      organizationId,
      clubName: club.name,
      role: input.role,
      startsOn: null,
      twoStepOn: await accountHasTwoStepOn(accountId),
    });
  });
  return { team: await listClubTeam(organizationId, now), invited: false, messageId };
}

/** A club director or deputy removes a Registrar or Reporter. Directors and deputies are removed by staff only. */
export async function revokeClubTeamRole(
  organizationId: string,
  grantId: string,
  actor: ClubTeamActor,
  now = new Date(),
) {
  await serializable(async (tx) => {
    const club = await requireClub(tx, organizationId, { mustBeActive: false });
    const grant = await tx.clubDirectorGrant.findFirst({
      where: { id: grantId, organizationId },
      select: { id: true, role: true, revokedAt: true, attendeeAccountId: true },
    });
    if (!grant) throw new OrganizationOperationError("DIRECTOR_GRANT_NOT_FOUND", "That role could not be found.");
    if (!clubRoleIsAssignableByClub(grant.role)) {
      throw new OrganizationOperationError("DIRECTOR_GRANT_ROLE_NOT_ALLOWED", "Only conference staff can remove directors and deputies.");
    }
    if (grant.revokedAt) throw new OrganizationOperationError("DIRECTOR_GRANT_ALREADY_REVOKED", "That role was already removed.");
    await tx.clubDirectorGrant.update({
      where: { id: grantId },
      data: {
        revokedAt: now,
        revokeReason: "Removed by the club's director or deputy.",
        ...("accountId" in actor ? { revokedByAccountId: actor.accountId } : { revokedByUserId: actor.userId }),
      },
    });
    await writeAuditLog({
      ...("userId" in actor ? { actorUserId: actor.userId } : {}),
      action: "CLUB_ROLE_REVOKED",
      entityType: "ClubDirectorGrant",
      entityId: grantId,
      summary: `Club leader removed a ${clubDirectorRoleLabels[grant.role].toLocaleLowerCase("en-US")} from ${club.name}.`,
      metadata: {
        organizationId,
        attendeeAccountId: grant.attendeeAccountId,
        role: grant.role,
        ...("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : { actAsId: actor.actAsId }),
      },
    }, tx);
  });
  return listClubTeam(organizationId, now);
}
