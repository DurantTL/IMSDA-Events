import "server-only";

import type { ClubKind, Prisma } from "@prisma/client";
import { formatPersonName } from "@/lib/person-name";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { ineligibilityText, type StaffChatAction } from "@/modules/club-chat/domain";
import { clubChatAccountRefusal, clubChatEligibility, listChatMemberRecords } from "@/modules/club-chat/eligibility";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { removeUnusedPushSubscriptions } from "@/modules/club-chat/push";

/**
 * The conference side of club groups. Callers must already have passed `requireClubGroupsStaff` (switch on, Clubs
 * Administrator or system administrator). Staff read a message only when a member has reported it. Audit rows carry ids,
 * never message text.
 */

async function audit(tx: Prisma.TransactionClient, actorUserId: string, action: string, groupId: string, summary: string, metadata: Prisma.InputJsonObject = {}) {
  await writeAuditLog({ actorUserId, action, entityType: "ClubChatGroup", entityId: groupId, summary, metadata }, tx);
}

export async function listStaffChatGroups() {
  const groups = await getPrisma().clubChatGroup.findMany({
    orderBy: [{ closedAt: { sort: "desc", nulls: "first" } }, { name: "asc" }],
    select: {
      id: true,
      name: true,
      ministry: true,
      closedAt: true,
      _count: { select: { memberships: { where: { removedAt: null, leftAt: null } } } },
    },
  });
  return groups.map((group) => ({ id: group.id, name: group.name, ministry: group.ministry, closed: Boolean(group.closedAt), members: group._count.memberships }));
}

export async function createChatGroup(input: { name: string; description: string; ministry: ClubKind; announcementsOnly: boolean }, actorUserId: string) {
  return getPrisma().$transaction(async (tx) => {
    const group = await tx.clubChatGroup.create({ data: { ...input, createdByUserId: actorUserId }, select: { id: true } });
    await audit(tx, actorUserId, "CLUB_CHAT_GROUP_CREATED", group.id, "Created a club group.", { name: input.name });
    return group;
  });
}

export async function getStaffChatGroup(groupId: string, now = new Date()) {
  const group = await getPrisma().clubChatGroup.findUnique({
    where: { id: groupId },
    select: {
      id: true,
      name: true,
      description: true,
      ministry: true,
      announcementsOnly: true,
      closedAt: true,
      memberships: {
        where: { removedAt: null, leftAt: null },
        orderBy: { account: { displayName: "asc" } },
        select: { id: true, role: true, accountId: true, personId: true, accountEmail: true, account: { select: { displayName: true, email: true } } },
      },
    },
  });
  if (!group) throw chatNotFound();
  const people = await getPrisma().person.findMany({
    where: { id: { in: group.memberships.map((membership) => membership.personId) } },
    select: { id: true, firstName: true, lastName: true },
  });
  const recordNames = new Map(people.map((person) => [person.id, formatPersonName(person)]));
  const members = [];
  // One at a time: each check is several reads, and a large group must not take every connection.
  for (const membership of group.memberships) {
    const eligibility = await clubChatEligibility(membership.accountId, { personId: membership.personId, accountEmail: membership.accountEmail, ministry: group.ministry }, now);
    members.push({
      id: membership.id,
      name: membership.account.displayName,
      email: membership.account.email,
      record: recordNames.get(membership.personId) ?? "No longer on file",
      admin: membership.role === "ADMIN",
      noAccess: eligibility.eligible ? null : ineligibilityText[eligibility.reason],
    });
  }
  return {
    id: group.id,
    name: group.name,
    description: group.description,
    ministry: group.ministry,
    announcementsOnly: group.announcementsOnly,
    closed: Boolean(group.closedAt),
    members,
  };
}

export async function listOpenChatReports() {
  const reports = await getPrisma().clubChatReport.findMany({
    where: { status: "OPEN" },
    orderBy: { createdAt: "asc" },
    take: 100,
    select: {
      id: true,
      reason: true,
      detail: true,
      createdAt: true,
      reporter: { select: { displayName: true } },
      message: {
        select: {
          id: true,
          groupId: true,
          body: true,
          deletedAt: true,
          hiddenAt: true,
          createdAt: true,
          author: { select: { displayName: true } },
          group: { select: { name: true } },
        },
      },
    },
  });
  return reports.map((report) => ({
    id: report.id,
    reason: report.reason,
    detail: report.detail,
    createdAt: report.createdAt.toISOString(),
    reporterName: report.reporter.displayName,
    message: {
      id: report.message.id,
      groupId: report.message.groupId,
      groupName: report.message.group.name,
      authorName: report.message.author.displayName,
      createdAt: report.message.createdAt.toISOString(),
      deleted: Boolean(report.message.deletedAt),
      hidden: Boolean(report.message.hiddenAt),
      body: report.message.deletedAt ? "" : report.message.body,
    },
  }));
}

export async function listPendingChatRequests() {
  const requests = await getPrisma().clubChatJoinRequest.findMany({
    where: { status: "PENDING", group: { closedAt: null } },
    orderBy: { requestedAt: "asc" },
    take: 100,
    select: {
      id: true,
      groupId: true,
      requestedAt: true,
      group: { select: { name: true } },
      account: { select: { displayName: true, email: true } },
    },
  });
  return requests.map((request) => ({
    id: request.id,
    groupId: request.groupId,
    groupName: request.group.name,
    name: request.account.displayName,
    email: request.account.email,
    requestedAt: request.requestedAt.toISOString(),
  }));
}

async function accountByEmail(email: string) {
  const account = await getPrisma().attendeeAccount.findUnique({ where: { email }, select: { id: true, email: true, displayName: true } });
  if (!account) throw new ClubChatError("NOT_FOUND", "No account uses that email address. Ask them to create one first.");
  return account;
}

export async function performStaffChatAction(groupId: string, input: StaffChatAction, actorUserId: string, now = new Date()) {
  const prisma = getPrisma();
  const group = await prisma.clubChatGroup.findUnique({ where: { id: groupId }, select: { id: true, ministry: true, closedAt: true } });
  if (!group) throw chatNotFound();

  if (input.action === "FIND_RECORDS") {
    const account = await accountByEmail(input.email);
    const refusal = await clubChatAccountRefusal(account.id, now);
    if (refusal) throw new ClubChatError("NOT_ELIGIBLE", ineligibilityText[refusal]);
    return { accountName: account.displayName, records: await listChatMemberRecords(account.id, now) };
  }

  if (input.action === "ADD_MEMBER") {
    if (group.closedAt) throw new ClubChatError("CLOSED", "Reopen the group before adding members.");
    const account = await accountByEmail(input.email);
    const eligibility = await clubChatEligibility(account.id, { personId: input.personId, accountEmail: account.email, ministry: group.ministry }, now);
    if (!eligibility.eligible) throw new ClubChatError("NOT_ELIGIBLE", `Not added. ${ineligibilityText[eligibility.reason]}`);
    await prisma.$transaction(async (tx) => {
      const approval = { personId: input.personId, accountEmail: account.email, role: input.role, addedByUserId: actorUserId, addedAt: now, removedAt: null, removedByUserId: null, leftAt: null };
      const membership = await tx.clubChatMembership.upsert({
        where: { groupId_accountId: { groupId, accountId: account.id } },
        update: approval,
        create: { ...approval, groupId, accountId: account.id },
        select: { id: true },
      });
      await tx.clubChatJoinRequest.updateMany({ where: { groupId, accountId: account.id }, data: { status: "APPROVED", decidedAt: now, decidedByUserId: actorUserId } });
      await audit(tx, actorUserId, "CLUB_CHAT_MEMBER_ADDED", groupId, "Added a member to a club group.", { accountId: account.id, personId: input.personId, membershipId: membership.id, role: input.role });
    });
    return;
  }

  await prisma.$transaction(async (tx) => {
    switch (input.action) {
      case "UPDATE":
        await tx.clubChatGroup.update({ where: { id: groupId }, data: { name: input.name, description: input.description, ministry: input.ministry, announcementsOnly: input.announcementsOnly } });
        await audit(tx, actorUserId, "CLUB_CHAT_GROUP_UPDATED", groupId, "Updated a club group.", { name: input.name, ministry: input.ministry, announcementsOnly: input.announcementsOnly });
        return;
      case "DECLINE_REQUEST": {
        const changed = await tx.clubChatJoinRequest.updateMany({ where: { id: input.requestId, groupId, status: "PENDING" }, data: { status: "DECLINED", decidedAt: now, decidedByUserId: actorUserId } });
        if (changed.count === 0) throw new ClubChatError("NOT_FOUND", "That request is already closed.");
        await audit(tx, actorUserId, "CLUB_CHAT_REQUEST_DECLINED", groupId, "Declined a request to join a club group.", { requestId: input.requestId });
        return;
      }
      case "SET_CLOSED":
        await tx.clubChatGroup.update({ where: { id: groupId }, data: { closedAt: input.closed ? now : null } });
        await audit(tx, actorUserId, input.closed ? "CLUB_CHAT_GROUP_CLOSED" : "CLUB_CHAT_GROUP_REOPENED", groupId, input.closed ? "Closed a club group." : "Reopened a club group.");
        return;
      case "SET_ROLE":
      case "REMOVE_MEMBER": {
        const data = input.action === "SET_ROLE" ? { role: input.role } : { removedAt: now, removedByUserId: actorUserId, role: "MEMBER" as const };
        const changed = await tx.clubChatMembership.updateMany({ where: { id: input.membershipId, groupId, removedAt: null }, data });
        if (changed.count === 0) throw new ClubChatError("NOT_FOUND", "That member is not in this group.");
        await audit(
          tx,
          actorUserId,
          input.action === "SET_ROLE" ? "CLUB_CHAT_ROLE_CHANGED" : "CLUB_CHAT_MEMBER_REMOVED",
          groupId,
          input.action === "SET_ROLE" ? "Changed a club group member's role." : "Removed a member from a club group.",
          { membershipId: input.membershipId, ...(input.action === "SET_ROLE" ? { role: input.role } : {}) },
        );
        return;
      }
      case "SET_HIDDEN": {
        const changed = await tx.clubChatMessage.updateMany({
          where: { id: input.messageId, groupId },
          data: input.hidden ? { hiddenAt: now, hiddenByUserId: actorUserId, pinnedAt: null } : { hiddenAt: null, hiddenByUserId: null },
        });
        if (changed.count === 0) throw new ClubChatError("NOT_FOUND", "That message was not found.");
        await audit(tx, actorUserId, input.hidden ? "CLUB_CHAT_MESSAGE_HIDDEN" : "CLUB_CHAT_MESSAGE_SHOWN", groupId, input.hidden ? "Hid a club group message." : "Showed a hidden club group message again.", { messageId: input.messageId });
        return;
      }
      case "RESOLVE_REPORT": {
        const changed = await tx.clubChatReport.updateMany({
          where: { id: input.reportId, status: "OPEN", message: { groupId } },
          data: { status: input.status, resolvedAt: now, resolvedByUserId: actorUserId },
        });
        if (changed.count === 0) throw new ClubChatError("NOT_FOUND", "That report is already closed.");
        await audit(tx, actorUserId, "CLUB_CHAT_REPORT_CLOSED", groupId, "Closed a report about a club group message.", { reportId: input.reportId, status: input.status });
      }
    }
  });
  if (input.action === "REMOVE_MEMBER") {
    const removed = await prisma.clubChatMembership.findUnique({ where: { id: input.membershipId }, select: { accountId: true } });
    if (removed) await removeUnusedPushSubscriptions(removed.accountId);
  }
}
