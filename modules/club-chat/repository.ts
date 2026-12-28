import "server-only";

import type { ClubKind, Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  CHAT_SEARCH_CHECK_MAX,
  CHAT_SEARCH_MAX,
  CHAT_SEARCH_PAGE,
  MESSAGE_PAGE,
  MESSAGE_WINDOW_MAX,
  PINNED_MAX,
  chatReactionKeys,
  type ChatReaction,
  type MemberChatAction,
} from "@/modules/club-chat/domain";
import { hasAcceptedAgreement } from "@/modules/club-chat/agreement";
import { clubChatAccountRefusal, clubChatEligibility } from "@/modules/club-chat/eligibility";
import { chatNotFound, ClubChatError } from "@/modules/club-chat/errors";
import { lockChatGroup, membersForTeens, teenMemberIds } from "@/modules/club-chat/group-safety";
import { queueClubChatAlerts, removeUnusedPushSubscriptions } from "@/modules/club-chat/push";
import { isClubChatPushEnabled } from "@/modules/club-chat/push-settings";
import { isClubChatEnabled } from "@/modules/club-chat/switch";
import { isClubChatTeensOn, isTeenAccountId } from "@/modules/club-chat/teens";
import { sharedPhotoVersions } from "@/modules/profile-photos/shared-photos";

/**
 * The member side of club groups. Every read and write here starts from the signed-in account id and checks the switch,
 * the account's eligibility and its membership itself, so no page or route can skip them.
 */

const activeMembership = { removedAt: null, leftAt: null } as const;

/** What someone under 18, and their parent, may read: posted from their first join, with the under-18 notice showing. */
const teenVisible = (since: Date) => ({ createdAt: { gte: since }, minorsNoticed: true });

async function requireSwitchOn() {
  if (!(await isClubChatEnabled())) throw chatNotFound();
}

async function requireAgreement(accountId: string) {
  if (!(await hasAcceptedAgreement(accountId))) throw new ClubChatError("AGREEMENT", "Accept the current usage agreement first.");
}

async function requireMembership(accountId: string, groupId: string, now: Date) {
  await requireSwitchOn();
  const membership = await getPrisma().clubChatMembership.findFirst({
    where: { groupId, accountId, ...activeMembership },
    select: { id: true, personId: true, accountEmail: true, role: true, mutedAt: true, addedAt: true, firstAddedAt: true, group: { select: { id: true, name: true, description: true, ministry: true, announcementsOnly: true, closedAt: true, teensAllowed: true } } },
  });
  if (!membership || !(await clubChatEligibility(accountId, { ...membership, ministry: membership.group.ministry, teensAllowed: membership.group.teensAllowed }, now)).eligible) throw chatNotFound();
  return membership;
}

export type ChatGroupSummary = {
  id: string;
  name: string;
  closed: boolean;
  muted: boolean;
  unread: number;
  preview: string;
  lastAt: string | null;
};

export async function listChatGroups(accountId: string, now = new Date()): Promise<ChatGroupSummary[]> {
  await requireSwitchOn();
  const prisma = getPrisma();
  const memberships = await prisma.clubChatMembership.findMany({
    where: { accountId, ...activeMembership },
    select: {
      personId: true,
      accountEmail: true,
      mutedAt: true,
      lastReadAt: true,
      addedAt: true,
      firstAddedAt: true,
      group: {
        select: {
          id: true,
          name: true,
          ministry: true,
          teensAllowed: true,
          closedAt: true,
          messages: {
            where: { deletedAt: null, hiddenAt: null },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { body: true, createdAt: true, author: { select: { displayName: true } } },
          },
        },
      },
    },
  });
  // Each group is shown only while the account is eligible with the record chosen for that membership.
  if (memberships.length === 0 && await clubChatAccountRefusal(accountId, now)) throw chatNotFound();
  const checked = new Map<string, boolean>();
  const allowed: typeof memberships = [];
  for (const membership of memberships) {
    const approval = { personId: membership.personId, accountEmail: membership.accountEmail, ministry: membership.group.ministry, teensAllowed: membership.group.teensAllowed };
    const key = JSON.stringify(approval);
    if (!checked.has(key)) checked.set(key, (await clubChatEligibility(accountId, approval, now)).eligible);
    if (checked.get(key)) allowed.push(membership);
  }
  if (memberships.length > 0 && allowed.length === 0) throw chatNotFound();
  // Previews carry message text, so nothing is listed before the agreement is accepted.
  if (allowed.length > 0) await requireAgreement(accountId);
  const teen = await isTeenAccountId(accountId, now);
  const rows = await Promise.all(allowed.map(async (membership) => {
    const since = teen ? teenSince(membership) : null;
    // A teen's preview comes only from what they can read.
    const last = since
      ? await prisma.clubChatMessage.findFirst({
        where: { groupId: membership.group.id, deletedAt: null, hiddenAt: null, ...teenVisible(since) },
        orderBy: { createdAt: "desc" },
        select: { body: true, createdAt: true, author: { select: { displayName: true } } },
      })
      : membership.group.messages[0];
    const read = membership.lastReadAt ?? membership.addedAt;
    const unread = await prisma.clubChatMessage.count({
      where: {
        groupId: membership.group.id,
        authorAccountId: { not: accountId },
        deletedAt: null,
        hiddenAt: null,
        ...(since ? { minorsNoticed: true } : {}),
        createdAt: { gt: since && since > read ? since : read },
      },
    });
    return {
      id: membership.group.id,
      name: membership.group.name,
      closed: Boolean(membership.group.closedAt),
      muted: Boolean(membership.mutedAt),
      unread,
      preview: last ? `${last.author.displayName}: ${last.body.slice(0, 80)}` : "No messages yet",
      lastAt: last?.createdAt.toISOString() ?? null,
    };
  }));
  return rows.sort((a, b) => (b.lastAt ?? "").localeCompare(a.lastAt ?? "") || a.name.localeCompare(b.name));
}

/** A teen reads a group from the first time they joined it, the same start their parent reads from. */
const teenSince = (membership: { addedAt: Date; firstAddedAt?: Date | null }) => membership.firstAddedAt ?? membership.addedAt;

function messageSelect(accountId: string) {
  return {
    id: true,
    body: true,
    createdAt: true,
    deletedAt: true,
    hiddenAt: true,
    pinnedAt: true,
    authorAccountId: true,
    author: { select: { displayName: true } },
    replyTo: { select: { id: true, createdAt: true, minorsNoticed: true, body: true, deletedAt: true, hiddenAt: true, author: { select: { displayName: true } } } },
    reactions: { select: { reaction: true, accountId: true } },
    reports: { where: { reporterAccountId: accountId }, select: { id: true } },
  } as const;
}

type MessageRow = {
  id: string;
  body: string;
  createdAt: Date;
  deletedAt: Date | null;
  hiddenAt: Date | null;
  pinnedAt: Date | null;
  authorAccountId: string;
  author: { displayName: string };
  replyTo: { id: string; createdAt: Date; minorsNoticed: boolean; body: string; deletedAt: Date | null; hiddenAt: Date | null; author: { displayName: string } } | null;
  reactions: { reaction: string; accountId: string }[];
  reports: { id: string }[];
};

export type ChatMessageView = {
  id: string;
  authorName: string;
  /** The author's photo, only when they chose to show it. Keyed by one of their messages, never an account. */
  authorPhoto: string | null;
  isOwn: boolean;
  createdAt: string;
  state: "shown" | "deleted" | "hidden";
  body: string;
  pinned: boolean;
  reported: boolean;
  replyTo: { id: string; authorName: string; snippet: string } | null;
  reactions: { key: ChatReaction; count: number; mine: boolean }[];
};

/** Deleted and hidden messages leave the server as a placeholder, never with their words. */
function messageView(row: MessageRow, accountId: string, since: Date | null = null, photos: ReadonlyMap<string, string> = new Map()): ChatMessageView {
  const state = row.deletedAt ? "deleted" : row.hiddenAt ? "hidden" : "shown";
  const quoted = since && row.replyTo && (row.replyTo.createdAt < since || !row.replyTo.minorsNoticed) ? null : row.replyTo;
  return {
    id: row.id,
    authorName: row.author.displayName,
    authorPhoto: state === "shown" ? photos.get(row.authorAccountId) ?? null : null,
    isOwn: row.authorAccountId === accountId,
    createdAt: row.createdAt.toISOString(),
    state,
    body: state === "shown" ? row.body : "",
    pinned: state === "shown" && Boolean(row.pinnedAt),
    reported: row.reports.length > 0,
    replyTo: state === "shown" && quoted
      ? {
        id: quoted.id,
        authorName: quoted.author.displayName,
        snippet: quoted.deletedAt ? "Message deleted" : quoted.hiddenAt ? "Message removed" : quoted.body.slice(0, 140),
      }
      : null,
    reactions: state === "shown"
      ? chatReactionKeys.flatMap((key) => {
        const rows = row.reactions.filter((reaction) => reaction.reaction === key);
        return rows.length === 0 ? [] : [{ key, count: rows.length, mine: rows.some((reaction) => reaction.accountId === accountId) }];
      })
      : [],
  };
}

/**
 * One photo address for each author who shows their photo, built on the first of their shown messages given, so the
 * browser fetches it once and it stays the same from one refresh to the next.
 */
async function authorPhotos(groupId: string, rows: { id: string; authorAccountId: string; deletedAt: Date | null; hiddenAt: Date | null }[]) {
  const shown = rows.filter((row) => !row.deletedAt && !row.hiddenAt);
  const versions = await sharedPhotoVersions(shown.map((row) => row.authorAccountId));
  const urls = new Map<string, string>();
  for (const row of shown) {
    const version = versions.get(row.authorAccountId);
    if (version === undefined || urls.has(row.authorAccountId)) continue;
    urls.set(row.authorAccountId, `/api/attendee/club-chat/${encodeURIComponent(groupId)}/messages/${encodeURIComponent(row.id)}/photo?v=${version}`);
  }
  return urls;
}

/** What this member may read of one group, for the routes that start from a message rather than the list. */
async function readingAccess(accountId: string, groupId: string, now: Date) {
  const membership = await requireMembership(accountId, groupId, now);
  await requireAgreement(accountId);
  const since = await isTeenAccountId(accountId, now) ? teenSince(membership) : null;
  return { visible: since ? teenVisible(since) : {} };
}

/** Whose message this is, for its author's photo: only a message this member sees with its words now. */
export async function getChatPhotoAuthor(accountId: string, groupId: string, messageId: string, now = new Date()) {
  const { visible } = await readingAccess(accountId, groupId, now);
  const message = await getPrisma().clubChatMessage.findFirst({
    where: { id: messageId, groupId, deletedAt: null, hiddenAt: null, ...visible },
    select: { authorAccountId: true },
  });
  return message?.authorAccountId ?? null;
}

export type ChatSearchResult = { id: string; authorName: string; authorPhoto: string | null; isOwn: boolean; createdAt: string; body: string };

/**
 * Messages of one group holding these words, newest first, a page at a time. Only what the message list would show this
 * member with its words: never a deleted or removed message, and for a teen only what they may read.
 */
export async function searchChatMessages(accountId: string, groupId: string, query: string, before: string | null = null, now = new Date()) {
  const { visible } = await readingAccess(accountId, groupId, now);
  const words = query.trim().slice(0, CHAT_SEARCH_MAX);
  const empty = { results: [] as ChatSearchResult[], olderThan: null as string | null };
  if (!words) return empty;
  const prisma = getPrisma();
  const anchor = before ? await prisma.clubChatMessage.findFirst({ where: { id: before, groupId, ...visible }, select: { id: true, createdAt: true } }) : null;
  if (before && !anchor) return empty;
  const rows = await prisma.clubChatMessage.findMany({
    where: {
      groupId,
      ...visible,
      deletedAt: null,
      hiddenAt: null,
      // Typed % and _ are letters here, not patterns.
      body: { contains: words.replace(/[\\%_]/g, "\\$&"), mode: "insensitive" },
      ...(anchor ? { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: CHAT_SEARCH_PAGE + 1,
    select: { id: true, body: true, createdAt: true, authorAccountId: true, deletedAt: true, hiddenAt: true, author: { select: { displayName: true } } },
  });
  const page = rows.slice(0, CHAT_SEARCH_PAGE);
  const photos = await authorPhotos(groupId, page);
  return {
    results: page.map((row) => ({
      id: row.id,
      authorName: row.author.displayName,
      authorPhoto: photos.get(row.authorAccountId) ?? null,
      isOwn: row.authorAccountId === accountId,
      createdAt: row.createdAt.toISOString(),
      body: row.body,
    })),
    olderThan: rows.length > CHAT_SEARCH_PAGE ? page[page.length - 1]!.id : null,
  };
}

export type ChatConversation = {
  /** Of the message ids asked about, those this member may still see with their words. */
  stillShown: string[];
  group: { id: string; name: string; description: string; announcementsOnly: boolean; closed: boolean; hasMinors: boolean };
  /** `waiting`: a group with members under 18 that does not yet have enough members to post in. */
  me: { admin: boolean; muted: boolean; canSend: boolean; waiting: boolean };
  memberCount: number;
  pinned: ChatMessageView[];
  messages: ChatMessageView[];
  olderThan: string | null;
};

export async function getChatConversation(accountId: string, groupId: string, options: { before?: string | null; from?: string | null; check?: string[] } = {}, now = new Date()): Promise<ChatConversation> {
  const membership = await requireMembership(accountId, groupId, now);
  await requireAgreement(accountId);
  const prisma = getPrisma();
  const anchorId = options.before || options.from;
  const since = await isTeenAccountId(accountId, now) ? teenSince(membership) : null;
  const visible = since ? teenVisible(since) : {};
  const anchor = anchorId ? await prisma.clubChatMessage.findFirst({ where: { id: anchorId, groupId, ...visible }, select: { id: true, createdAt: true } }) : null;
  // `before` pages back from a message. `from` rereads everything already on screen, so later changes reach all of it.
  const window = anchor && !options.before;
  const range = !anchor ? {}
    : window
      ? { OR: [{ createdAt: { gt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { gte: anchor.id } }] }
      : { OR: [{ createdAt: { lt: anchor.createdAt } }, { createdAt: anchor.createdAt, id: { lt: anchor.id } }] };
  const size = window ? MESSAGE_WINDOW_MAX : MESSAGE_PAGE;
  const [rows, pinned, memberCount] = await Promise.all([
    prisma.clubChatMessage.findMany({
      where: { groupId, ...visible, ...range },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: size + 1,
      select: messageSelect(accountId),
    }),
    prisma.clubChatMessage.findMany({
      where: { groupId, ...visible, pinnedAt: { not: null }, deletedAt: null, hiddenAt: null },
      orderBy: { pinnedAt: "desc" },
      take: PINNED_MAX,
      select: messageSelect(accountId),
    }),
    prisma.clubChatMembership.count({ where: { groupId, ...activeMembership } }),
  ]);
  const page = rows.slice(0, size).reverse();
  let more = rows.length > size;
  if (window && !more && page[0]) {
    const first = page[0];
    more = Boolean(await prisma.clubChatMessage.findFirst({
      where: { groupId, ...visible, OR: [{ createdAt: { lt: first.createdAt } }, { createdAt: first.createdAt, id: { lt: first.id } }] },
      select: { id: true },
    }));
  }
  const closed = Boolean(membership.group.closedAt);
  const teens = await teensIn(membership.group, now);
  // Someone under 18 never holds the group admin role.
  const admin = membership.role === "ADMIN" && !teens.ids.has(accountId);
  const waiting = !teens.enough;
  const photos = await authorPhotos(groupId, page);
  // Open search results ask whether their messages may still be shown, by the same rules as the search itself.
  const check = options.check?.slice(0, CHAT_SEARCH_CHECK_MAX) ?? [];
  const stillShown = check.length === 0 ? [] : await prisma.clubChatMessage.findMany({
    where: { id: { in: check }, groupId, ...visible, deletedAt: null, hiddenAt: null },
    select: { id: true },
  });
  return {
    stillShown: stillShown.map((row) => row.id),
    group: { id: membership.group.id, name: membership.group.name, description: membership.group.description, announcementsOnly: membership.group.announcementsOnly, closed, hasMinors: teens.ids.size > 0 },
    me: { admin, muted: Boolean(membership.mutedAt), canSend: !closed && !waiting && (admin || !membership.group.announcementsOnly), waiting },
    memberCount,
    pinned: pinned.map((row) => messageView(row, accountId, since)),
    messages: page.map((row) => messageView(row, accountId, since, photos)),
    olderThan: more ? page[0]!.id : null,
  };
}

const TEEN_WAIT = "This group includes members under 18, so posting waits until at least three members can use it, including an adult.";

/**
 * The group's members under 18, and whether posting is open. Only a group that takes teens can have any, and only while
 * teens are switched on do they count.
 */
async function teensIn(group: { id: string; ministry: ClubKind; teensAllowed: boolean }, now: Date) {
  const guarded = group.teensAllowed && await isClubChatTeensOn();
  const ids = guarded ? await teenMemberIds(group.id, now) : new Set<string>();
  const witnesses = ids.size > 0 ? await membersForTeens(group.id, group.ministry, ids, now) : null;
  return { guarded, ids, witnesses, enough: ids.size === 0 || witnesses !== null };
}

/**
 * Writes a post or reaction. In a group that can hold teens, the members counted above are checked again in the same
 * transaction as the write, with the group's row taken.
 */
async function writeToGroup(groupId: string, teens: Awaited<ReturnType<typeof teensIn>>, now: Date, write: (client: Prisma.TransactionClient, minorsNoticed: boolean) => Promise<unknown>) {
  const prisma = getPrisma();
  if (!teens.guarded) {
    await write(prisma, false);
    return false;
  }
  return prisma.$transaction(async (tx) => {
    await lockChatGroup(tx, groupId);
    // The same test as the "includes members under 18" notice.
    const minorsNoticed = (await teenMemberIds(groupId, now, tx)).size > 0;
    if (minorsNoticed) {
      const counted = teens.witnesses;
      if (!counted || await tx.clubChatMembership.count({ where: { id: { in: counted }, ...activeMembership } }) !== counted.length) {
        throw new ClubChatError("FORBIDDEN", TEEN_WAIT);
      }
    }
    await write(tx, minorsNoticed);
    return minorsNoticed;
  });
}

export async function performMemberChatAction(accountId: string, groupId: string, input: MemberChatAction, now = new Date()) {
  const membership = await requireMembership(accountId, groupId, now);
  // Leaving and erasing one's own words never wait on the agreement.
  if (input.action !== "LEAVE" && input.action !== "DELETE") await requireAgreement(accountId);
  const prisma = getPrisma();
  const teens = await teensIn(membership.group, now);
  const admin = membership.role === "ADMIN" && !teens.ids.has(accountId);
  const open = () => {
    if (membership.group.closedAt) throw new ClubChatError("CLOSED", "This group is closed.");
  };
  const enoughMembers = () => {
    if (!teens.enough) throw new ClubChatError("FORBIDDEN", TEEN_WAIT);
  };
  const groupAdmin = () => {
    if (!admin) throw new ClubChatError("FORBIDDEN", "Only a group admin can do that.");
  };
  const since = await isTeenAccountId(accountId, now) ? teenSince(membership) : null;
  /** A message of this group that this member can still read. */
  const readable = async (messageId: string) => {
    const message = await prisma.clubChatMessage.findFirst({
      where: { id: messageId, groupId, deletedAt: null, hiddenAt: null, ...(since ? teenVisible(since) : {}) },
      select: { id: true, authorAccountId: true, pinnedAt: true },
    });
    if (!message) throw new ClubChatError("NOT_FOUND", "That message is no longer available.");
    return message;
  };

  switch (input.action) {
    case "SEND": {
      open();
      enoughMembers();
      if (membership.group.announcementsOnly && !admin) throw new ClubChatError("FORBIDDEN", "Only group admins can post here.");
      if (input.replyToId) await readable(input.replyToId);
      const minorsNoticed = await writeToGroup(groupId, teens, now, (client, noticed) => client.clubChatMessage.create({ data: { groupId, authorAccountId: accountId, body: input.body, replyToId: input.replyToId ?? null, minorsNoticed: noticed } }));
      await prisma.clubChatMembership.update({ where: { id: membership.id }, data: { lastReadAt: new Date() } });
      queueClubChatAlerts({ groupId, authorAccountId: accountId, fromAdmin: admin, minorsNoticed });
      return;
    }
    case "REACT": {
      open();
      if (input.on) enoughMembers();
      await readable(input.messageId);
      const key = { messageId: input.messageId, accountId, reaction: input.reaction };
      if (input.on) await writeToGroup(groupId, teens, now, (client) => client.clubChatReaction.upsert({ where: { messageId_accountId_reaction: key }, update: {}, create: key }));
      else await prisma.clubChatReaction.deleteMany({ where: key });
      return;
    }
    case "DELETE": {
      // Erases the words. While a report is open they are kept for staff only, until it is resolved. Allowed in a
      // closed group and after staff hid it.
      await prisma.$transaction(async (tx) => {
        const erased = await tx.clubChatMessage.updateMany({
          where: { id: input.messageId, groupId, authorAccountId: accountId, deletedAt: null },
          data: { deletedAt: now, pinnedAt: null },
        });
        if (erased.count === 0) throw new ClubChatError("NOT_FOUND", "That message is no longer available.");
        // Counted after the write above has the row, so a report landing meanwhile is seen.
        if (await tx.clubChatReport.count({ where: { messageId: input.messageId, status: "OPEN" } }) === 0) {
          await tx.clubChatMessage.update({ where: { id: input.messageId }, data: { body: "" } });
        }
        await tx.clubChatReaction.deleteMany({ where: { messageId: input.messageId } });
      });
      return;
    }
    case "PIN": {
      groupAdmin();
      open();
      await readable(input.messageId);
      if (input.pinned && await prisma.clubChatMessage.count({ where: { groupId, pinnedAt: { not: null }, id: { not: input.messageId } } }) >= PINNED_MAX) {
        throw new ClubChatError("CONFLICT", `Only ${PINNED_MAX} messages can be pinned. Unpin one first.`);
      }
      await prisma.clubChatMessage.update({ where: { id: input.messageId }, data: { pinnedAt: input.pinned ? now : null } });
      return;
    }
    case "REPORT": {
      const message = await readable(input.messageId);
      if (message.authorAccountId === accountId) throw new ClubChatError("CONFLICT", "You can delete your own message instead.");
      await prisma.$transaction(async (tx) => {
        // Takes the message row, so a delete and a report never pass each other.
        const held = await tx.clubChatMessage.updateMany({ where: { id: message.id, deletedAt: null }, data: { groupId } });
        if (held.count === 0) throw new ClubChatError("NOT_FOUND", "That message is no longer available.");
        await tx.clubChatReport.upsert({
          where: { messageId_reporterAccountId: { messageId: message.id, reporterAccountId: accountId } },
          update: {},
          create: { messageId: message.id, reporterAccountId: accountId, reason: input.reason, detail: input.detail || null },
        });
      });
      return;
    }
    case "ANNOUNCEMENTS_ONLY": {
      groupAdmin();
      open();
      await prisma.$transaction(async (tx) => {
        await tx.clubChatGroup.update({ where: { id: groupId }, data: { announcementsOnly: input.on } });
        await writeAuditLog({
          action: "CLUB_CHAT_ANNOUNCEMENTS_ONLY",
          entityType: "ClubChatGroup",
          entityId: groupId,
          summary: `A group admin turned announcements only ${input.on ? "on" : "off"}.`,
          metadata: { accountId, on: input.on },
        }, tx);
      });
      return;
    }
    case "MUTE":
      await prisma.clubChatMembership.update({ where: { id: membership.id }, data: { mutedAt: input.muted ? now : null } });
      return;
    case "NOTIFY":
      if (!(await isClubChatPushEnabled())) throw chatNotFound();
      await prisma.clubChatMembership.update({ where: { id: membership.id }, data: { notify: input.level } });
      return;
    case "READ":
      await prisma.clubChatMembership.update({ where: { id: membership.id }, data: { lastReadAt: now } });
      return;
    case "LEAVE":
      await prisma.$transaction(async (tx) => {
        if (membership.group.teensAllowed) await lockChatGroup(tx, groupId);
        await tx.clubChatMembership.update({ where: { id: membership.id }, data: { leftAt: now, role: "MEMBER" } });
        await writeAuditLog({
          action: "CLUB_CHAT_MEMBER_LEFT",
          entityType: "ClubChatGroup",
          entityId: groupId,
          summary: "A member left a club group.",
          metadata: { accountId, membershipId: membership.id },
        }, tx);
      });
      await removeUnusedPushSubscriptions(accountId);
  }
}
