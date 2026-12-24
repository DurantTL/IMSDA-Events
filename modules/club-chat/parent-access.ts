import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { MESSAGE_PAGE, PARENT_PERMISSION_TEXT, PARENT_PERMISSION_VERSION } from "@/modules/club-chat/domain";
import { clubChatEligibility } from "@/modules/club-chat/eligibility";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { lockChatGroup } from "@/modules/club-chat/group-safety";
import { hasParentPermission, isClubChatTeensOn } from "@/modules/club-chat/teens";
import { usableParentLink } from "@/modules/youth-accounts/parent";

/**
 * The parent's side, on the same private link as the account approval: give or withdraw permission for club chat, and
 * read the groups their child is in. Never post. Every call checks the link again, so a switched-off account, a youth
 * who has turned 18 or a replaced link ends it at once. Withdrawing never waits on a switch.
 */

async function parentRow(token: string, now: Date) {
  const { row, state } = await usableParentLink(token, now, { evenWhenOff: true });
  if (state !== "ACTIVE") return null;
  return getPrisma().youthAccount.findUnique({
    where: { id: row.id },
    select: {
      id: true, accountId: true, approvedAt: true,
      chatPermissionAt: true, chatPermissionVersion: true, chatPermissionWithdrawnAt: true,
    },
  });
}

/** The groups the child is in and can use today. */
async function childGroups(accountId: string, now: Date) {
  const memberships = await getPrisma().clubChatMembership.findMany({
    where: { accountId, removedAt: null, leftAt: null },
    select: { personId: true, accountEmail: true, addedAt: true, firstAddedAt: true, group: { select: { id: true, name: true, ministry: true, teensAllowed: true } } },
  });
  const allowed = [];
  for (const membership of memberships) {
    const approval = { personId: membership.personId, accountEmail: membership.accountEmail, ministry: membership.group.ministry, teensAllowed: membership.group.teensAllowed };
    if ((await clubChatEligibility(accountId, approval, now)).eligible) allowed.push(membership);
  }
  return allowed.sort((a, b) => a.group.name.localeCompare(b.group.name));
}

export type ParentChat = {
  /** Whether permission can be given now (teens are switched on). */
  open: boolean;
  permitted: boolean;
  version: number;
  text: string;
  groups: { id: string; name: string }[];
};

/** Null when there is nothing about club chat to show this parent. */
export async function getParentChat(token: string, now = new Date()): Promise<ParentChat | null> {
  const open = await isClubChatTeensOn();
  const row = await parentRow(token, now);
  if (!row) return null;
  // A permission on file can always be withdrawn, even while teens are switched off.
  const permitted = hasParentPermission(row);
  if (!open && !permitted) return null;
  const groups = open && permitted ? (await childGroups(row.accountId, now)).map((membership) => ({ id: membership.group.id, name: membership.group.name })) : [];
  return { open, permitted, version: PARENT_PERMISSION_VERSION, text: PARENT_PERMISSION_TEXT, groups };
}

/** Takes the child out of every group and drops waiting requests. */
async function endMemberships(tx: Prisma.TransactionClient, accountId: string, now: Date) {
  const memberships = await tx.clubChatMembership.findMany({ where: { accountId, removedAt: null, leftAt: null }, select: { groupId: true } });
  for (const { groupId } of [...memberships].sort((a, b) => a.groupId.localeCompare(b.groupId))) await lockChatGroup(tx, groupId);
  await tx.clubChatMembership.updateMany({ where: { accountId, removedAt: null, leftAt: null }, data: { leftAt: now, role: "MEMBER" } });
  await tx.clubChatJoinRequest.deleteMany({ where: { accountId, status: "PENDING" } });
}

export async function allowClubChat(token: string, version: number, now = new Date()) {
  const row = await isClubChatTeensOn() ? await parentRow(token, now) : null;
  if (!row) throw chatNotFound();
  if (version !== PARENT_PERMISSION_VERSION) throw new ClubChatError("CONFLICT", "The wording has changed. Read it again.");
  await getPrisma().$transaction(async (tx) => {
    // A new permission after one lapsed does not put the child back: staff approve each group again.
    if (!hasParentPermission(row)) await endMemberships(tx, row.accountId, now);
    const changed = await tx.youthAccount.updateMany({
      where: { id: row.id, approvedAt: { not: null }, declinedAt: null, switchedOffAt: null },
      data: { chatPermissionAt: now, chatPermissionVersion: version, chatPermissionWithdrawnAt: null },
    });
    if (changed.count !== 1) throw chatNotFound();
    await writeAuditLog({
      action: "CLUB_CHAT_PARENT_ALLOWED",
      entityType: "YouthAccount",
      entityId: row.id,
      summary: "A parent gave permission for club chat.",
      metadata: { by: "PARENT", wordingVersion: version },
    }, tx);
  });
}

/** Out at once: permission, memberships, waiting requests and notification devices all end together. */
export async function withdrawClubChat(token: string, now = new Date()) {
  const row = await parentRow(token, now);
  if (!row?.chatPermissionAt) throw chatNotFound();
  await getPrisma().$transaction(async (tx) => {
    await tx.youthAccount.updateMany({ where: { id: row.id }, data: { chatPermissionWithdrawnAt: now, chatAgreementVersion: null, chatAgreementAt: null } });
    await endMemberships(tx, row.accountId, now);
    await tx.clubChatPushSubscription.deleteMany({ where: { accountId: row.accountId } });
    await writeAuditLog({
      action: "CLUB_CHAT_PARENT_WITHDREW",
      entityType: "YouthAccount",
      entityId: row.id,
      summary: "A parent withdrew permission for club chat.",
      metadata: { by: "PARENT", wordingVersion: row.chatPermissionVersion },
    }, tx);
  });
}

export type ParentMessage = { id: string; authorName: string; createdAt: string; state: "shown" | "deleted" | "hidden"; body: string };

/** One of the child's groups, read only, from when the child joined. Null when it is not one of them. */
export async function readParentGroup(token: string, groupId: string, before: string | null, now = new Date()) {
  if (!(await isClubChatTeensOn())) return null;
  const row = await parentRow(token, now);
  if (!row || !hasParentPermission(row)) return null;
  const membership = (await childGroups(row.accountId, now)).find((entry) => entry.group.id === groupId);
  if (!membership) return null;
  const prisma = getPrisma();
  const since = { groupId, minorsNoticed: true, createdAt: { gte: membership.firstAddedAt ?? membership.addedAt } };
  const anchor = before ? await prisma.clubChatMessage.findFirst({ where: { id: before, ...since }, select: { id: true, createdAt: true } }) : null;
  const rows = await prisma.clubChatMessage.findMany({
    where: { ...since, ...(anchor ? { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] } : {}) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MESSAGE_PAGE + 1,
    select: { id: true, body: true, createdAt: true, deletedAt: true, hiddenAt: true, author: { select: { displayName: true } } },
  });
  const page = rows.slice(0, MESSAGE_PAGE).reverse();
  const messages: ParentMessage[] = page.map((message) => {
    const state = message.deletedAt ? "deleted" : message.hiddenAt ? "hidden" : "shown";
    return { id: message.id, authorName: message.author.displayName, createdAt: message.createdAt.toISOString(), state, body: state === "shown" ? message.body : "" };
  });
  return { name: membership.group.name, messages, olderThan: rows.length > MESSAGE_PAGE ? page[0]!.id : null };
}
