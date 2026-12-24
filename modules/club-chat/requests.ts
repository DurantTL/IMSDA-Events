import "server-only";

import type { ClubKind } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { agreementFor, currentAgreement, hasAcceptedAgreement, recordAcceptance } from "@/modules/club-chat/agreement";
import { type JoinChatAction } from "@/modules/club-chat/domain";
import { clubChatAccountRefusal, clubChatStanding, mayHoldClubRole } from "@/modules/club-chat/eligibility";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { listChatGroups, type ChatGroupSummary } from "@/modules/club-chat/repository";
import { isClubChatEnabled } from "@/modules/club-chat/switch";
import { askParentForClubChat } from "@/modules/club-chat/teen-ask";
import { readTeen, type TeenRead } from "@/modules/club-chat/teens";

/**
 * The Groups page before someone is in a group: asking to join, and being told of a decline or removal. Someone who may
 * ask sees group names and descriptions only.
 */

/** `groupName` is null for someone who no longer holds a club role in the group's ministry. */
export type ChatNotice = { groupName: string | null; kind: "DECLINED" | "REMOVED" };
export type AskableGroup = { id: string; name: string; description: string; requested: boolean };
export type ClubChatHome = {
  /** Null for someone who has only a notice. */
  agreement: { version: number; body: string } | null;
  accepted: boolean;
  member: boolean;
  groups: ChatGroupSummary[];
  askable: AskableGroup[];
  notices: ChatNotice[];
  appealText: string;
  /** A teen whose parent has not given permission: they see no group, only how to ask. */
  needsParent?: true;
  /** The signed-in account is a teen's. */
  teen?: true;
};

const groupFields = { select: { name: true, ministry: true } } as const;

/** Where the account stands with each group, apart from any it is in now. */
async function history(accountId: string) {
  const prisma = getPrisma();
  const [memberships, requests] = await Promise.all([
    prisma.clubChatMembership.findMany({ where: { accountId }, select: { groupId: true, personId: true, removedAt: true, leftAt: true, group: groupFields } }),
    prisma.clubChatJoinRequest.findMany({ where: { accountId }, select: { groupId: true, status: true, group: groupFields } }),
  ]);
  const active = new Set(memberships.filter((row) => !row.removedAt && !row.leftAt).map((row) => row.groupId));
  type Decision = { name: string; ministry: ClubKind; kind: ChatNotice["kind"] };
  const decisions = new Map<string, Decision>();
  for (const row of requests) if (row.status === "DECLINED") decisions.set(row.groupId, { ...row.group, kind: "DECLINED" });
  for (const row of memberships) if (row.removedAt) decisions.set(row.groupId, { ...row.group, kind: "REMOVED" });
  for (const groupId of active) decisions.delete(groupId);
  const pending = new Set(requests.filter((row) => row.status === "PENDING").map((row) => row.groupId));
  const recordIds = [...new Set(memberships.map((row) => row.personId))];
  return { active, pending, decisions, recordIds };
}

/**
 * What an account may be shown besides its own groups: the groups it may ask to join and the decisions to tell it about.
 * Nothing for anyone shown under 18. An account with no decision and no possible club role is settled cheaply.
 */
async function offers(accountId: string, past: Awaited<ReturnType<typeof history>>, now: Date) {
  const none = { askable: [] as AskableGroup[], notices: [] as ChatNotice[] };
  const prisma = getPrisma();
  // Open groups it is not in and has no decision about.
  const open = { closedAt: null, id: { notIn: [...past.active, ...past.decisions.keys()] } };
  if (past.decisions.size === 0 && (await prisma.clubChatGroup.count({ where: open }) === 0 || !(await mayHoldClubRole(accountId, now)))) return none;
  const ministries = await clubChatStanding(accountId, past.recordIds, now);
  if (!ministries) return none;
  const groups = ministries.length === 0
    ? []
    : await prisma.clubChatGroup.findMany({ where: { ...open, ministry: { in: ministries } }, orderBy: { name: "asc" }, select: { id: true, name: true, description: true } });
  return {
    askable: groups.map((group) => ({ ...group, requested: past.pending.has(group.id) })),
    notices: [...past.decisions.values()].map(({ name, ministry, kind }) => ({ groupName: ministries.includes(ministry) ? name : null, kind })),
  };
}

export async function getClubChatHome(accountId: string, now = new Date()): Promise<ClubChatHome> {
  return (await loadHome(accountId, now)).home;
}

/** The member's own groups, and whether they are in one they could use. */
async function ownGroups(accountId: string, active: number, now: Date) {
  let groups: ChatGroupSummary[] = [];
  let member = false;
  if (active > 0) {
    try {
      groups = await listChatGroups(accountId, now);
      member = groups.length > 0;
    } catch (error) {
      if (!(error instanceof ClubChatError) || (error.code !== "AGREEMENT" && error.code !== "NOT_FOUND")) throw error;
      // Eligible but yet to accept; a member who is no longer eligible is told nothing more.
      member = error.code === "AGREEMENT";
    }
  }
  return { groups, member };
}

/**
 * The Groups page for a teen: only groups that take teens, in the ministries of the clubs whose rosters they are on. No
 * decision notices. Without a parent's permission, no group is named.
 */
async function teenHome(accountId: string, read: TeenRead, now: Date) {
  if (!("teen" in read) || read.teen.clubs.length === 0) throw chatNotFound();
  const past = await history(accountId);
  const ministries = read.teen.clubs.map((club) => club.clubKind);
  const takingTeens = { closedAt: null, teensAllowed: true, ministry: { in: ministries } };
  const { appealText } = await currentAgreement();
  const decided = new Set(past.decisions.keys());
  const base = { teen: true as const, notices: [] as ChatNotice[], appealText };
  if (!read.teen.permitted) {
    // Also for a member whose permission lapsed: they can ask again, and are told no group names.
    if (past.active.size === 0 && await getPrisma().clubChatGroup.count({ where: takingTeens }) === 0) throw chatNotFound();
    const home: ClubChatHome = { ...base, needsParent: true, agreement: null, accepted: false, member: false, groups: [], askable: [] };
    return { home, decided };
  }
  const { groups, member } = await ownGroups(accountId, past.active.size, now);
  const askableGroups = await getPrisma().clubChatGroup.findMany({
    where: { ...takingTeens, id: { notIn: [...past.active, ...past.decisions.keys()] } },
    orderBy: { name: "asc" },
    select: { id: true, name: true, description: true },
  });
  // A permitted teen keeps this page with no group on it, so they can always send their parent the link again.
  const askable = askableGroups.map((group) => ({ ...group, requested: past.pending.has(group.id) }));
  const { version, body } = await agreementFor(accountId);
  const home: ClubChatHome = { ...base, agreement: { version, body }, accepted: await hasAcceptedAgreement(accountId), member, groups, askable };
  return { home, decided };
}

async function loadHome(accountId: string, now: Date) {
  const teen = await readTeen(accountId, now);
  if (teen) return teenHome(accountId, teen, now);
  if (!(await isClubChatEnabled()) || await clubChatAccountRefusal(accountId, now)) throw chatNotFound();
  const past = await history(accountId);
  const { groups, member } = await ownGroups(accountId, past.active.size, now);
  const { askable, notices } = await offers(accountId, past, now);
  if (!member && askable.length === 0 && notices.length === 0) throw chatNotFound();
  const { version, body, appealText } = await currentAgreement();
  const shown = member || askable.length > 0;
  const home: ClubChatHome = {
    agreement: shown ? { version, body } : null,
    accepted: shown && await hasAcceptedAgreement(accountId),
    member,
    groups,
    askable,
    notices,
    appealText,
  };
  return { home, decided: new Set(past.decisions.keys()) };
}

/** Whether the Groups page has a request or notice for an account that is in no group it can use. */
export async function hasClubChatNoticeOrRequest(accountId: string, now = new Date()) {
  const teen = await readTeen(accountId, now);
  if (teen) {
    return teenHome(accountId, teen, now).then(() => true, (error: unknown) => {
      if (error instanceof ClubChatError && error.code === "NOT_FOUND") return false;
      throw error;
    });
  }
  if (await clubChatAccountRefusal(accountId, now)) return false;
  const { askable, notices } = await offers(accountId, await history(accountId), now);
  return askable.length > 0 || notices.length > 0;
}

export async function performJoinChatAction(accountId: string, input: JoinChatAction, request: Request, now = new Date()) {
  const { home, decided } = await loadHome(accountId, now);
  if (input.action === "ASK_PARENT") {
    if (!home.teen) throw chatNotFound();
    await askParentForClubChat(accountId, request);
    return;
  }
  if (home.needsParent) throw chatNotFound();
  if (input.action === "ACCEPT_AGREEMENT") {
    // Someone with only a notice has nothing to accept it for.
    if (!home.member && home.askable.length === 0) throw chatNotFound();
    await recordAcceptance(accountId, input.version);
    return;
  }
  if (decided.has(input.groupId)) {
    throw new ClubChatError("FORBIDDEN", "The conference has already decided on this group. You can appeal in writing.");
  }
  if (!home.askable.some((group) => group.id === input.groupId)) throw chatNotFound();
  await recordAcceptance(accountId, input.version);
  await openRequest(accountId, input.groupId, now);
}

/** Conditional writes, so a decline, approval or removal landing meanwhile is never overwritten. */
async function openRequest(accountId: string, groupId: string, now: Date) {
  const requests = getPrisma().clubChatJoinRequest;
  // Only a request left over from a membership the person left opens again.
  const reopened = await requests.updateMany({
    where: { groupId, accountId, status: "APPROVED", group: { memberships: { none: { accountId, OR: [{ leftAt: null }, { removedAt: { not: null } }] } } } },
    data: { status: "PENDING", requestedAt: now, decidedAt: null, decidedByUserId: null },
  });
  if (reopened.count > 0) return;
  await requests.createMany({ data: [{ groupId, accountId, requestedAt: now }], skipDuplicates: true });
  const current = await requests.findUnique({ where: { groupId_accountId: { groupId, accountId } }, select: { status: true } });
  if (current?.status !== "PENDING") throw new ClubChatError("CONFLICT", "The conference has just decided on this. Reload the page.");
}
