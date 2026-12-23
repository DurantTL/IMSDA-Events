import "server-only";

import { getPrisma } from "@/lib/prisma";
import { currentAgreement, hasAcceptedAgreement, recordAcceptance } from "@/modules/club-chat/agreement";
import { type JoinChatAction } from "@/modules/club-chat/domain";
import { clubChatAccountRefusal, clubChatRequestMinistries } from "@/modules/club-chat/eligibility";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { listChatGroups, type ChatGroupSummary } from "@/modules/club-chat/repository";
import { isClubChatEnabled } from "@/modules/club-chat/switch";

/**
 * The Groups page before someone is in a group: asking to join, and being told of a decline or removal. Someone who may
 * ask sees group names and descriptions only.
 */

export type ChatNotice = { groupId: string; groupName: string; kind: "DECLINED" | "REMOVED" };
export type AskableGroup = { id: string; name: string; description: string; requested: boolean };
export type ClubChatHome = {
  agreement: { version: number; body: string };
  accepted: boolean;
  member: boolean;
  groups: ChatGroupSummary[];
  askable: AskableGroup[];
  notices: ChatNotice[];
  appealText: string;
};

/** Where the account stands with each group, apart from any it is in now. */
async function standing(accountId: string) {
  const prisma = getPrisma();
  const [memberships, requests] = await Promise.all([
    prisma.clubChatMembership.findMany({ where: { accountId }, select: { groupId: true, removedAt: true, leftAt: true, group: { select: { name: true } } } }),
    prisma.clubChatJoinRequest.findMany({ where: { accountId }, select: { groupId: true, status: true, group: { select: { name: true } } } }),
  ]);
  const active = new Set(memberships.filter((row) => !row.removedAt && !row.leftAt).map((row) => row.groupId));
  const notices = new Map<string, ChatNotice>();
  for (const row of requests) if (row.status === "DECLINED") notices.set(row.groupId, { groupId: row.groupId, groupName: row.group.name, kind: "DECLINED" });
  for (const row of memberships) if (row.removedAt) notices.set(row.groupId, { groupId: row.groupId, groupName: row.group.name, kind: "REMOVED" });
  for (const groupId of active) notices.delete(groupId);
  const pending = new Set(requests.filter((row) => row.status === "PENDING").map((row) => row.groupId));
  return { active, pending, notices: [...notices.values()] };
}

/** Open groups this account may ask to join: of a ministry it has a role in, and not one it was declined or removed from. */
async function askableGroups(accountId: string, stands: Awaited<ReturnType<typeof standing>>, now: Date): Promise<AskableGroup[]> {
  const prisma = getPrisma();
  const skip = [...stands.active, ...stands.notices.map((notice) => notice.groupId)];
  const open = { closedAt: null, id: { notIn: skip } };
  if (await prisma.clubChatGroup.count({ where: open }) === 0) return [];
  const ministries = await clubChatRequestMinistries(accountId, now);
  if (ministries.length === 0) return [];
  const groups = await prisma.clubChatGroup.findMany({ where: { ...open, ministry: { in: ministries } }, orderBy: { name: "asc" }, select: { id: true, name: true, description: true } });
  return groups.map((group) => ({ ...group, requested: stands.pending.has(group.id) }));
}

export async function getClubChatHome(accountId: string, now = new Date()): Promise<ClubChatHome> {
  if (!(await isClubChatEnabled()) || await clubChatAccountRefusal(accountId, now)) throw chatNotFound();
  const stands = await standing(accountId);
  let groups: ChatGroupSummary[] = [];
  let member = false;
  if (stands.active.size > 0) {
    try {
      groups = await listChatGroups(accountId, now);
      member = groups.length > 0;
    } catch (error) {
      if (!(error instanceof ClubChatError) || (error.code !== "AGREEMENT" && error.code !== "NOT_FOUND")) throw error;
      // Eligible but yet to accept; a member who is no longer eligible is told nothing more.
      member = error.code === "AGREEMENT";
    }
  }
  const askable = await askableGroups(accountId, stands, now);
  if (!member && askable.length === 0 && stands.notices.length === 0) throw chatNotFound();
  const { version, body, appealText } = await currentAgreement();
  return { agreement: { version, body }, accepted: await hasAcceptedAgreement(accountId), member, groups, askable, notices: stands.notices, appealText };
}

/** Whether the Groups page has a request or notice for an account that is in no group it can use. */
export async function hasClubChatNoticeOrRequest(accountId: string, now = new Date()) {
  if (await clubChatAccountRefusal(accountId, now)) return false;
  const stands = await standing(accountId);
  return stands.notices.length > 0 || (await askableGroups(accountId, stands, now)).length > 0;
}

export async function performJoinChatAction(accountId: string, input: JoinChatAction, now = new Date()) {
  const home = await getClubChatHome(accountId, now);
  if (input.action === "ACCEPT_AGREEMENT") {
    // Someone with only a notice has nothing to accept it for.
    if (!home.member && home.askable.length === 0) throw chatNotFound();
    await recordAcceptance(accountId, input.version);
    return;
  }
  if (home.notices.some((notice) => notice.groupId === input.groupId)) {
    throw new ClubChatError("FORBIDDEN", "The conference has already decided on this group. You can appeal in writing.");
  }
  if (!home.askable.some((group) => group.id === input.groupId)) throw chatNotFound();
  await recordAcceptance(accountId, input.version);
  await getPrisma().clubChatJoinRequest.upsert({
    where: { groupId_accountId: { groupId: input.groupId, accountId } },
    // A request left over from an earlier membership opens again; a declined one never reaches here.
    update: { status: "PENDING", requestedAt: now, decidedAt: null, decidedByUserId: null },
    create: { groupId: input.groupId, accountId, requestedAt: now },
  });
}
