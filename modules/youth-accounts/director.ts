import "server-only";

import { randomInt } from "node:crypto";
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
  formatYouthCode,
  isYouthMinor,
  youthAgeProblem,
  youthState,
  type YouthAgeProblem,
  type YouthState,
} from "@/modules/youth-accounts/domain";
import { YouthAccountError, youthNotAvailable } from "@/modules/youth-accounts/errors";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";

/**
 * A director or deputy's side, always for their own club: callers prove that with `requireRosterAccess(organizationId,
 * now, "manageTeam")` before calling in.
 */

export type YouthActor = { accountId: string } | { userId: string };

const auditActor = (actor: YouthActor) => ("userId" in actor ? { actorUserId: actor.userId } : {});
const actorMetadata = (actor: YouthActor) => ("accountId" in actor ? { actorAttendeeAccountId: actor.accountId } : {});

/** A roster member who may have a youth account: an active youth TLT of this club's current year. */
export function eligibleTltWhere(organizationId: string, now: Date) {
  return { organizationId, clubYear: clubYearFor(now), status: "ACTIVE", attendeeType: "YOUTH", isTlt: true } as const;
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
    where: { id: rosterMemberId, ...eligibleTltWhere(organizationId, now) },
    select: { id: true, personId: true, sealedBirthDate: true },
  });
  if (!member?.personId) throw new YouthAccountError("NOT_FOUND", "That TLT could not be found on your roster.");
  const problem = youthAgeProblem(openBirthDateOrNull(member.sealedBirthDate), now);
  if (problem) {
    throw new YouthAccountError("NOT_POSSIBLE", "A youth account needs a roster birth date showing an age from 13 to 17.");
  }
  if (await prisma.youthAccount.findFirst({ where: verifiedYouthAccountWhere(member.personId), select: { id: true } })) {
    throw new YouthAccountError("NOT_POSSIBLE", "This TLT already has an account.");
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

export async function switchOffYouthAccountAsDirector(organizationId: string, actor: YouthActor, youthAccountId: string, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  await getPrisma().$transaction(async (tx) => {
    const row = await tx.youthAccount.findFirst({ where: { id: youthAccountId, organizationId }, select: { sealedBirthDate: true } });
    // An adult's account is their own; a club can't switch it off.
    if (!row || !isYouthMinor(openBirthDateOrNull(row.sealedBirthDate), now)) {
      throw new YouthAccountError("NOT_FOUND", "That account could not be found.");
    }
    const result = await tx.youthAccount.updateMany({ where: { id: youthAccountId, organizationId, switchedOffAt: null }, data: { switchedOffAt: now } });
    if (result.count !== 1) throw new YouthAccountError("NOT_POSSIBLE", "That account is already off.");
    await writeAuditLog({
      ...auditActor(actor),
      action: "YOUTH_ACCOUNT_SWITCHED_OFF",
      entityType: "YouthAccount",
      entityId: youthAccountId,
      summary: "A club director switched a youth account off.",
      metadata: { organizationId, by: "DIRECTOR", ...actorMetadata(actor) },
    }, tx);
  });
}

export type YouthPanelRow = {
  /** Null for an account whose TLT is no longer listed as one on this year's roster. */
  rosterMemberId: string | null;
  name: string;
  ageProblem: YouthAgeProblem | null;
  codeExpiresAt: string | null;
  account: { id: string; state: YouthState } | null;
};

/** The club's TLTs and their accounts, for its director or deputy. Null while the feature is off. */
export async function getYouthAccountPanel(organizationId: string, now = new Date()): Promise<YouthPanelRow[] | null> {
  if (!(await youthAccountsEnabled())) return null;
  const prisma = getPrisma();
  const person = { select: { firstName: true, lastName: true } } as const;
  const [members, accounts, codes] = await Promise.all([
    prisma.clubRosterMember.findMany({ where: eligibleTltWhere(organizationId, now), select: { id: true, personId: true, sealedBirthDate: true, person } }),
    prisma.youthAccount.findMany({
      where: { organizationId, account: { status: "ACTIVE" } },
      orderBy: { createdAt: "asc" },
      select: { id: true, personId: true, sealedBirthDate: true, approvedAt: true, declinedAt: true, switchedOffAt: true, person },
    }),
    prisma.youthAccountCode.findMany({
      where: { organizationId, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
      select: { rosterMemberId: true, expiresAt: true },
    }),
  ]);
  const minors = accounts.filter((row) => isYouthMinor(openBirthDateOrNull(row.sealedBirthDate), now));
  const byPerson = new Map(minors.map((row) => [row.personId, row]));
  const codeFor = new Map(codes.map((row) => [row.rosterMemberId, row.expiresAt.toISOString()]));
  const name = (value: { firstName: string; lastName: string } | null) => (value ? formatPersonName(value) : "Name not available");
  const listed = new Set<string>();
  const rows: YouthPanelRow[] = members.map((member) => {
    const account = member.personId ? byPerson.get(member.personId) : undefined;
    if (account) listed.add(account.id);
    return {
      rosterMemberId: member.id,
      name: name(member.person),
      ageProblem: youthAgeProblem(openBirthDateOrNull(member.sealedBirthDate), now),
      codeExpiresAt: codeFor.get(member.id) ?? null,
      account: account ? { id: account.id, state: youthState(account) } : null,
    };
  });
  for (const account of minors) {
    if (listed.has(account.id)) continue;
    rows.push({ rosterMemberId: null, name: name(account.person), ageProblem: null, codeExpiresAt: null, account: { id: account.id, state: youthState(account) } });
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}
