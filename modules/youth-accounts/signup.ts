import "server-only";

import { z } from "zod";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { beginAttendeeSignUp, normalizeAttendeeEmail } from "@/modules/attendee-accounts/account-service";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { canonicalEmail, normalizeYouthCode, youthAgeProblem } from "@/modules/youth-accounts/domain";
import { eligibleYouthWhere, verifiedYouthAccountWhere } from "@/modules/youth-accounts/director";
import { queueYouthParentEmail } from "@/modules/youth-accounts/email";
import { YouthAccountError, invalidYouthCode } from "@/modules/youth-accounts/errors";

export const youthSignUpSchema = z.object({
  email: z.string().trim().email().max(254),
  displayName: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(128),
  code: z.string().trim().min(1).max(40),
  parentEmail: z.string().trim().email().max(254),
});

export function assertParentEmailDiffers(email: string, parentEmail: string) {
  if (canonicalEmail(email) === canonicalEmail(parentEmail)) {
    throw new YouthAccountError("PARENT_EMAIL_SAME", "Your parent's email has to be different from yours.");
  }
}

/** The code, if it can be used now: unused, not cancelled or expired, and its member still eligible. */
export async function findUsableYouthCode(typed: string, now = new Date()) {
  const prisma = getPrisma();
  const code = await prisma.youthAccountCode.findUnique({
    where: { codeHash: hashOpaqueToken(normalizeYouthCode(typed)) },
    select: { id: true, organizationId: true, rosterMemberId: true, expiresAt: true, usedAt: true, revokedAt: true },
  });
  if (!code || code.usedAt || code.revokedAt || code.expiresAt <= now) throw invalidYouthCode();
  const member = await prisma.clubRosterMember.findFirst({
    where: { id: code.rosterMemberId, ...eligibleYouthWhere(code.organizationId, now) },
    select: { personId: true, sealedBirthDate: true, person: { select: { firstName: true, lastName: true } }, organization: { select: { name: true, isActive: true } } },
  });
  const birthDate = openBirthDateOrNull(member?.sealedBirthDate ?? null);
  if (!member?.personId || !member.organization.isActive || youthAgeProblem(birthDate, now)) throw invalidYouthCode();
  if (await prisma.youthAccount.findFirst({ where: verifiedYouthAccountWhere(member.personId), select: { id: true } })) throw invalidYouthCode();
  return {
    id: code.id,
    organizationId: code.organizationId,
    personId: member.personId,
    sealedBirthDate: member.sealedBirthDate!,
    youthName: member.person ? formatPersonName(member.person) : "Your child",
    clubName: member.organization.name,
  };
}

/**
 * Spends the code and starts the account with the ordinary attendee sign-up. An address that already has an account is
 * left exactly as it is; the caller answers the same way for both.
 */
export async function beginYouthSignUp(input: z.infer<typeof youthSignUpSchema>, now = new Date()) {
  assertParentEmailDiffers(input.email, input.parentEmail);
  const code = await findUsableYouthCode(input.code, now);
  const prisma = getPrisma();
  const spent = await prisma.youthAccountCode.updateMany({
    where: { id: code.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } },
    data: { usedAt: now },
  });
  if (spent.count !== 1) throw invalidYouthCode();

  try {
    const signUp = await beginAttendeeSignUp({ email: input.email, displayName: input.displayName, password: input.password, now });
    if (signUp.outcome === "existing") return { signUp, parentMessageId: null };

    const parentEmail = normalizeAttendeeEmail(input.parentEmail);
    const values = {
      organizationId: code.organizationId,
      personId: code.personId,
      sealedBirthDate: code.sealedBirthDate,
      parentEmail,
      approvedAt: null,
      declinedAt: null,
      switchedOffAt: null,
    };
    const parentMessageId = await prisma.$transaction(async (tx) => {
      // A sign-up a parent has refused stays with that youth.
      const earlier = await tx.youthAccount.findUnique({ where: { accountId: signUp.accountId }, select: { personId: true, firstDeclinedAt: true } });
      if (earlier?.firstDeclinedAt && earlier.personId !== code.personId) throw invalidYouthCode();
      const row = await tx.youthAccount.upsert({
        where: { accountId: signUp.accountId },
        create: { accountId: signUp.accountId, ...values },
        update: values,
        select: { id: true },
      });
      await writeAuditLog({
        action: "YOUTH_ACCOUNT_CREATED",
        entityType: "YouthAccount",
        entityId: row.id,
        summary: "A youth account was started with a club code.",
        metadata: { organizationId: code.organizationId, actorAttendeeAccountId: signUp.accountId },
      }, tx);
      return queueYouthParentEmail(tx, { youthAccountId: row.id, parentEmail, youthName: code.youthName, clubName: code.clubName });
    });
    return { signUp, parentMessageId };
  } catch (error) {
    // The sign-up did not finish, so the code is made usable again.
    await prisma.youthAccountCode.updateMany({ where: { id: code.id, usedAt: now }, data: { usedAt: null } });
    throw error;
  }
}
