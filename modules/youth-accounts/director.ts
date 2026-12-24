import "server-only";

import { randomInt } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { clubYearFor } from "@/modules/club-rosters/domain";
import {
  YOUTH_CODE_ALPHABET,
  YOUTH_CODE_LENGTH,
  YOUTH_CODE_LIFETIME_DAYS,
  canonicalEmail,
  formatYouthCode,
  isYouthMinor,
  youthAgeProblem,
  youthState,
  type YouthAgeProblem,
  type YouthState,
} from "@/modules/youth-accounts/domain";
import { queueYouthParentEmail } from "@/modules/youth-accounts/email";
import { YouthAccountError, youthNotAvailable } from "@/modules/youth-accounts/errors";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";

/**
 * A director or deputy's side, always for their own club: callers prove that with `requireRosterAccess(organizationId,
 * now, "manageTeam")` before calling in.
 */

export type YouthActor = { accountId: string } | { userId: string };

const auditActor = (actor: YouthActor) => ("userId" in actor ? { actorUserId: actor.userId } : {});
const actorMetadata = (actor: YouthActor) => ("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {});

/**
 * A roster member who may have a youth account: an active youth of this club's current year who is a TLT, or any youth
 * of a Pathfinder club. The age (13 to 17) is checked from the birth date.
 */
export function eligibleYouthWhere(organizationId: string, now: Date) {
  return {
    organizationId,
    clubYear: clubYearFor(now),
    status: "ACTIVE" as const,
    attendeeType: "YOUTH" as const,
    OR: [{ isTlt: true }, { organization: { is: { clubKind: "PATHFINDER" as const } } }],
  };
}

/** Everyone active on this club's current roster: what a director may see and act on. */
export function currentRosterWhere(organizationId: string, now: Date) {
  return { organizationId, clubYear: clubYearFor(now), status: "ACTIVE" } as const;
}

/** An account whose email was verified. An abandoned sign-up doesn't count against the one account a person may have. */
export function verifiedYouthAccountWhere(personId: string) {
  return { personId, account: { status: "ACTIVE" } } as const;
}

function newCode() {
  return Array.from({ length: YOUTH_CODE_LENGTH }, () => YOUTH_CODE_ALPHABET[randomInt(YOUTH_CODE_ALPHABET.length)]).join("");
}

/** Makes a code, replacing any unused one for the same member. The code is returned once; only its hash is kept. */
export async function createYouthCode(organizationId: string, actor: YouthActor, rosterMemberId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  const prisma = getPrisma();
  const member = await prisma.clubRosterMember.findFirst({
    where: { id: rosterMemberId, ...eligibleYouthWhere(organizationId, now) },
    select: { id: true, personId: true, sealedBirthDate: true },
  });
  if (!member?.personId) throw new YouthAccountError("NOT_FOUND", "That person could not be found on your roster.");
  const problem = youthAgeProblem(openBirthDateOrNull(member.sealedBirthDate), now);
  if (problem) {
    throw new YouthAccountError("NOT_POSSIBLE", "A youth account needs a roster birth date showing an age from 13 to 17.");
  }
  if (await prisma.youthAccount.findFirst({ where: verifiedYouthAccountWhere(member.personId), select: { id: true } })) {
    throw new YouthAccountError("NOT_POSSIBLE", "This person already has an account.");
  }
  const code = newCode();
  const expiresAt = new Date(now.getTime() + YOUTH_CODE_LIFETIME_DAYS * 86_400_000);
  await prisma.$transaction(async (tx) => {
    await tx.youthAccountCode.updateMany({ where: { organizationId, rosterMemberId, usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    const created = await tx.youthAccountCode.create({
      data: {
        organizationId,
        rosterMemberId,
        codeHash: hashOpaqueToken(code),
        expiresAt,
        ...("accountId" in actor ? { createdByAccountId: actor.accountId } : { createdByUserId: actor.userId }),
      },
      select: { id: true },
    });
    await writeAuditLog({
      ...auditActor(actor),
      action: "YOUTH_ACCOUNT_CODE_CREATED",
      entityType: "YouthAccountCode",
      entityId: created.id,
      summary: "Made a youth account code.",
      metadata: { organizationId, rosterMemberId, ...actorMetadata(actor) },
    }, tx);
  });
  return { code: formatYouthCode(code), expiresAt: expiresAt.toISOString() };
}

export async function revokeYouthCode(organizationId: string, actor: YouthActor, rosterMemberId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  await getPrisma().$transaction(async (tx) => {
    const result = await tx.youthAccountCode.updateMany({
      where: { organizationId, rosterMemberId, usedAt: null, revokedAt: null },
      data: { revokedAt: now },
    });
    if (result.count === 0) throw new YouthAccountError("NOT_FOUND", "There is no open code to cancel.");
    await writeAuditLog({
      ...auditActor(actor),
      action: "YOUTH_ACCOUNT_CODE_REVOKED",
      entityType: "ClubRosterMember",
      entityId: rosterMemberId,
      summary: "Cancelled a youth account code.",
      metadata: { organizationId, ...actorMetadata(actor) },
    }, tx);
  });
}

/** A minor's youth account whose person is active on this club's current roster; anything else is "not found". */
async function findOwnYouthAccount(tx: Prisma.TransactionClient, organizationId: string, youthAccountId: string, now: Date) {
  const notFound = () => new YouthAccountError("NOT_FOUND", "That account could not be found.");
  const row = await tx.youthAccount.findUnique({
    where: { id: youthAccountId },
    select: {
      id: true,
      accountId: true,
      personId: true,
      sealedBirthDate: true,
      parentEmail: true,
      approvedAt: true,
      firstApprovedAt: true,
      firstDeclinedAt: true,
      declinedAt: true,
      switchedOffAt: true,
      person: { select: { firstName: true, lastName: true } },
      account: { select: { displayName: true, status: true } },
    },
  });
  // An adult's account is their own; a club can't act on it.
  if (!row?.personId || !isYouthMinor(openBirthDateOrNull(row.sealedBirthDate), now)) throw notFound();
  const member = await tx.clubRosterMember.findFirst({
    where: { personId: row.personId, ...currentRosterWhere(organizationId, now) },
    select: { organization: { select: { name: true } } },
  });
  if (!member) throw notFound();
  return { ...row, clubName: member.organization.name };
}

async function auditDirector(tx: Prisma.TransactionClient, actor: YouthActor, organizationId: string, youthAccountId: string, action: string, summary: string) {
  await writeAuditLog({
    ...auditActor(actor),
    action,
    entityType: "YouthAccount",
    entityId: youthAccountId,
    summary,
    metadata: { organizationId, by: "DIRECTOR", ...actorMetadata(actor) },
  }, tx);
}

export async function switchOffYouthAccountAsDirector(organizationId: string, actor: YouthActor, youthAccountId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  await getPrisma().$transaction(async (tx) => {
    await findOwnYouthAccount(tx, organizationId, youthAccountId, now);
    const result = await tx.youthAccount.updateMany({ where: { id: youthAccountId, switchedOffAt: null }, data: { switchedOffAt: now } });
    if (result.count !== 1) throw new YouthAccountError("NOT_POSSIBLE", "That account is already off.");
    await auditDirector(tx, actor, organizationId, youthAccountId, "YOUTH_ACCOUNT_SWITCHED_OFF", "A club director switched a youth account off.");
  });
}

/** The parent address of an account that was declined or switched off, for the restart's sending limit. */
export async function getRestartParentEmail(organizationId: string, youthAccountId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  return (await findOwnYouthAccount(getPrisma(), organizationId, youthAccountId, now)).parentEmail;
}

/** Asks the parent afresh after a decline or a switch-off. Only the parent's new approval makes the account work again. */
export async function restartYouthApproval(organizationId: string, actor: YouthActor, youthAccountId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  return getPrisma().$transaction(async (tx) => {
    const row = await findOwnYouthAccount(tx, organizationId, youthAccountId, now);
    if (youthState(row) !== "OFF" || !row.parentEmail || youthAgeProblem(openBirthDateOrNull(row.sealedBirthDate), now)) {
      throw new YouthAccountError("NOT_POSSIBLE", "The parent can't be asked again for this account.");
    }
    const result = await tx.youthAccount.updateMany({
      where: { id: row.id, OR: [{ declinedAt: { not: null } }, { switchedOffAt: { not: null } }] },
      data: { organizationId, approvedAt: null, declinedAt: null, switchedOffAt: null },
    });
    if (result.count !== 1) throw new YouthAccountError("NOT_POSSIBLE", "The parent can't be asked again for this account.");
    await auditDirector(tx, actor, organizationId, row.id, "YOUTH_ACCOUNT_APPROVAL_RESTARTED", "A club director asked the parent to approve a youth account again.");
    return queueYouthParentEmail(tx, {
      youthAccountId: row.id,
      parentEmail: row.parentEmail,
      youthName: row.person ? formatPersonName(row.person) : row.account.displayName,
      clubName: row.clubName,
    });
  });
}

/** A wrong address can be taken off while the parent has never said no, and nobody has both approved and used it. */
function canRemove(row: { firstApprovedAt: Date | null; firstDeclinedAt: Date | null; declinedAt: Date | null }, emailConfirmed: boolean) {
  return !row.declinedAt && !row.firstDeclinedAt && (!row.firstApprovedAt || !emailConfirmed);
}

/**
 * Takes such a sign-up off the youth, for an address that turned out to be wrong. The
 * account is left unverified, with nothing to sign in with, so the address has to be signed up and verified again.
 */
export async function removeUnapprovedYouthAccount(organizationId: string, actor: YouthActor, youthAccountId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  await getPrisma().$transaction(async (tx) => {
    const row = await findOwnYouthAccount(tx, organizationId, youthAccountId, now);
    const refused = () => new YouthAccountError("NOT_POSSIBLE", "This account can't be removed: a parent declined it, or approved it and it was confirmed. Switch it off instead.");
    const emailConfirmed = row.account.status === "ACTIVE";
    if (!canRemove(row, emailConfirmed)) throw refused();
    // The same conditions again, so a decision made a moment ago still counts.
    const removed = await tx.youthAccount.deleteMany({
      where: { id: row.id, declinedAt: null, firstDeclinedAt: null, OR: [{ firstApprovedAt: null }, { account: { status: { not: "ACTIVE" } } }] },
    });
    if (removed.count !== 1) throw refused();
    const accountId = row.accountId;
    await tx.attendeeAccountToken.updateMany({ where: { accountId, usedAt: null }, data: { usedAt: now, codeHash: null, sealedCode: null } });
    await tx.attendeeStepUpCode.updateMany({ where: { accountId, consumedAt: null }, data: { consumedAt: now, codeHash: null, sealedCode: null } });
    await tx.attendeeCredential.deleteMany({ where: { accountId } });
    await tx.attendeeSession.deleteMany({ where: { accountId } });
    await tx.attendeeIdentity.deleteMany({ where: { accountId } });
    await tx.attendeePasskey.deleteMany({ where: { accountId } });
    await tx.attendeeMfaEnrollment.deleteMany({ where: { accountId } });
    await tx.attendeeAccount.update({ where: { id: accountId }, data: { status: "PENDING_VERIFICATION", emailVerifiedAt: null } });
    await auditDirector(tx, actor, organizationId, row.id, "YOUTH_ACCOUNT_REMOVED", "A club director removed a youth sign-up.");
  });
}

export type YouthPanelRow = {
  /** Null for an account whose person is on the roster but not one who can be given a code. */
  rosterMemberId: string | null;
  name: string;
  ageProblem: YouthAgeProblem | null;
  codeExpiresAt: string | null;
  account: {
    id: string;
    state: YouthState;
    parentEmail: string | null;
    /** The roster has parent or guardian addresses and none is this one. */
    parentEmailMismatch: boolean;
    emailConfirmed: boolean;
    removable: boolean;
  } | null;
};

/** The club's teens and their accounts, for its director or deputy. Null while the feature is off. */
export async function getYouthAccountPanel(organizationId: string, now = new Date()): Promise<YouthPanelRow[] | null> {
  if (!(await youthAccountsEnabled())) return null;
  const prisma = getPrisma();
  const contactEmails = { select: { email: true } } as const;
  const [members, codes] = await Promise.all([
    prisma.clubRosterMember.findMany({
      where: currentRosterWhere(organizationId, now),
      select: {
        id: true,
        personId: true,
        sealedBirthDate: true,
        attendeeType: true,
        isTlt: true,
        reportedAge: true,
        organization: { select: { clubKind: true } },
        person: { select: { firstName: true, lastName: true } },
        parents: contactEmails,
        guardians: contactEmails,
      },
    }),
    prisma.youthAccountCode.findMany({
      where: { organizationId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      select: { rosterMemberId: true, expiresAt: true },
    }),
  ]);
  const personIds = members.flatMap((member) => (member.personId ? [member.personId] : []));
  const accounts = await prisma.youthAccount.findMany({
    where: { personId: { in: personIds } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      personId: true,
      sealedBirthDate: true,
      parentEmail: true,
      approvedAt: true,
      firstApprovedAt: true,
      firstDeclinedAt: true,
      declinedAt: true,
      switchedOffAt: true,
      account: { select: { status: true } },
    },
  });
  const codeFor = new Map(codes.map((row) => [row.rosterMemberId, row.expiresAt.toISOString()]));
  const rows: YouthPanelRow[] = [];
  for (const member of members) {
    const eligible = member.attendeeType === "YOUTH" && (member.isTlt || member.organization.clubKind === "PATHFINDER");
    const ageProblem = youthAgeProblem(openBirthDateOrNull(member.sealedBirthDate), now);
    const all = accounts.filter((account) => account.personId === member.personId);
    const minors = all.filter((account) => isYouthMinor(openBirthDateOrNull(account.sealedBirthDate), now));
    // Someone whose account is an adult's needs nothing here.
    if (minors.length === 0) {
      if (!eligible || all.some((account) => account.account.status === "ACTIVE")) continue;
      // A whole Pathfinder club is mostly under 13: only TLTs are listed when their age rules them out.
      if (!member.isTlt && (ageProblem === "UNDER_13" || ageProblem === "ADULT")) continue;
      // Imported rosters may hold only an age as reported. It can be a year old, so leave a margin below 13.
      const reported = ageProblem === "NO_BIRTH_DATE" ? member.reportedAge : null;
      if (!member.isTlt && reported !== null && (reported < 12 || reported >= 18)) continue;
    }
    const name = member.person ? formatPersonName(member.person) : "Name not available";
    const onRoster = [...member.parents, ...member.guardians].flatMap((contact) => (contact.email ? [canonicalEmail(contact.email)] : []));
    const base = {
      rosterMemberId: eligible ? member.id : null,
      name,
      ageProblem,
      codeExpiresAt: codeFor.get(member.id) ?? null,
    };
    // An unconfirmed sign-up is listed so it can be removed; a code can still be made beside it.
    for (const account of minors) {
      rows.push({
        ...base,
        account: {
          id: account.id,
          state: youthState(account),
          parentEmail: account.parentEmail,
          parentEmailMismatch: Boolean(account.parentEmail) && onRoster.length > 0 && !onRoster.includes(canonicalEmail(account.parentEmail!)),
          emailConfirmed: account.account.status === "ACTIVE",
          removable: canRemove(account, account.account.status === "ACTIVE"),
        },
      });
    }
    if (eligible && !all.some((account) => account.account.status === "ACTIVE")) rows.push({ ...base, account: null });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
