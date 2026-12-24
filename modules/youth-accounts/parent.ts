import "server-only";

import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { openBirthDateOrNull } from "@/modules/club-rosters/birth-dates";
import { assertParentEmailDiffers } from "@/modules/youth-accounts/signup";
import { isYouthMinor, youthState } from "@/modules/youth-accounts/domain";
import { parentMessageDelivered, queueYouthParentEmail } from "@/modules/youth-accounts/email";
import { YouthAccountError, invalidParentLink, youthNotAvailable } from "@/modules/youth-accounts/errors";
import { youthAccountsEnabled } from "@/modules/youth-accounts/gate";

const parentSelect = {
  id: true,
  organizationId: true,
  sealedBirthDate: true,
  approvedAt: true,
  declinedAt: true,
  switchedOffAt: true,
  linkExpiresAt: true,
  person: { select: { firstName: true, lastName: true } },
  organization: { select: { name: true } },
  account: { select: { displayName: true } },
} as const;

/**
 * What a parent's link may do now. Before a decision it expires; after approval it switches the account off until the
 * youth turns 18. Every other case is the same refusal. `evenWhenOff` is for withdrawing a permission, which never
 * waits on a switch.
 */
export async function usableParentLink(token: string, now: Date, options: { evenWhenOff?: boolean } = {}) {
  if (!options.evenWhenOff && !(await youthAccountsEnabled())) throw invalidParentLink();
  const prisma = getPrisma();
  const hash = hashOpaqueToken(token);
  let link: { tokenHash: string } | { previousTokenHash: string } = { tokenHash: hash };
  let row = await prisma.youthAccount.findUnique({ where: { tokenHash: hash }, select: parentSelect });
  if (!row) {
    // The link before a club chat email, only while that email has not been sent.
    const earlier = await prisma.youthAccount.findFirst({ where: { previousTokenHash: hash }, select: { ...parentSelect, parentMessageId: true } });
    if (earlier && youthState(earlier) === "ACTIVE" && !(await parentMessageDelivered(prisma, earlier.parentMessageId))) {
      row = earlier;
      link = { previousTokenHash: hash };
    }
  }
  if (!row || !isYouthMinor(openBirthDateOrNull(row.sealedBirthDate), now)) throw invalidParentLink();
  const state = youthState(row);
  if (state === "OFF" || (state === "WAITING" && (!row.linkExpiresAt || row.linkExpiresAt <= now))) throw invalidParentLink();
  return { row, state, link };
}

export async function resolveParentLink(token: string, now = new Date()) {
  const { row, state } = await usableParentLink(token, now);
  return {
    youthName: row.person ? formatPersonName(row.person) : row.account.displayName,
    clubName: row.organization?.name ?? "their club",
    state,
  };
}

export type ParentDecision = "approve" | "decline" | "switch-off";

export async function decideAsParent(token: string, decision: ParentDecision, now = new Date()) {
  const { row, state, link } = await usableParentLink(token, now);
  if ((decision === "switch-off") !== (state === "ACTIVE")) throw invalidParentLink();
  const change = {
    approve: { data: { approvedAt: now }, action: "YOUTH_ACCOUNT_APPROVED", summary: "A parent approved a youth account." },
    decline: { data: { declinedAt: now }, action: "YOUTH_ACCOUNT_DECLINED", summary: "A parent declined a youth account." },
    "switch-off": { data: { switchedOffAt: now }, action: "YOUTH_ACCOUNT_SWITCHED_OFF", summary: "A parent switched a youth account off." },
  }[decision];
  await getPrisma().$transaction(async (tx) => {
    const result = await tx.youthAccount.updateMany({
      // The state read above must still hold, so a link acts once.
      where: {
        id: row.id,
        ...link,
        declinedAt: null,
        switchedOffAt: null,
        approvedAt: state === "ACTIVE" ? { not: null } : null,
      },
      data: change.data,
    });
    if (result.count !== 1) throw invalidParentLink();
    if (decision === "approve") await tx.youthAccount.updateMany({ where: { id: row.id, firstApprovedAt: null }, data: { firstApprovedAt: now } });
    // A parent's no, by either button, is kept for good.
    if (decision !== "approve") await tx.youthAccount.updateMany({ where: { id: row.id, firstDeclinedAt: null }, data: { firstDeclinedAt: now } });
    await writeAuditLog({
      action: change.action,
      entityType: "YouthAccount",
      entityId: row.id,
      summary: change.summary,
      metadata: { organizationId: row.organizationId, by: "PARENT" },
    }, tx);
  });
  return { decision };
}

/** From the waiting page: sends the parent a new link, to a corrected address if one is given. */
export async function resendParentEmail(youthAccountId: string, newParentEmail: string | undefined, now = new Date()) {
  if (!(await youthAccountsEnabled())) throw youthNotAvailable();
  const prisma = getPrisma();
  const row = await prisma.youthAccount.findUnique({
    where: { id: youthAccountId },
    select: { ...parentSelect, parentEmail: true, account: { select: { id: true, email: true, displayName: true } } },
  });
  if (!row?.parentEmail || youthState(row) !== "WAITING" || !isYouthMinor(openBirthDateOrNull(row.sealedBirthDate), now)) {
    throw new YouthAccountError("NOT_POSSIBLE", "There is nothing waiting for a parent.");
  }
  const previous = row.parentEmail;
  const parentEmail = newParentEmail?.trim().toLowerCase() || previous;
  assertParentEmailDiffers(row.account.email, parentEmail);
  return prisma.$transaction(async (tx) => {
    const changed = parentEmail !== previous;
    // The state read above must still hold: a decision made meanwhile is left alone.
    const kept = await tx.youthAccount.updateMany({
      where: { id: row.id, approvedAt: null, declinedAt: null, switchedOffAt: null },
      data: { parentEmail },
    });
    if (kept.count !== 1) throw new YouthAccountError("NOT_POSSIBLE", "There is nothing waiting for a parent.");
    await writeAuditLog({
      action: changed ? "YOUTH_ACCOUNT_PARENT_EMAIL_CHANGED" : "YOUTH_ACCOUNT_PARENT_EMAIL_RESENT",
      entityType: "YouthAccount",
      entityId: row.id,
      summary: changed ? "Changed the parent address and asked again." : "Asked the parent again.",
      metadata: { organizationId: row.organizationId, actorAttendeeAccountId: row.account.id },
    }, tx);
    return queueYouthParentEmail(tx, {
      youthAccountId: row.id,
      parentEmail,
      youthName: row.person ? formatPersonName(row.person) : row.account.displayName,
      clubName: row.organization?.name ?? "their club",
    });
  });
}
