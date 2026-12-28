import "server-only";

import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { matchingRegistrationIdsForVerifiedEmail } from "@/modules/attendee-accounts/registrations-repository";
import { matchPeopleByEmailAndName } from "@/modules/event-adults/repository";
import { loadPersonTrees } from "@/modules/people/person-tree";
import { allAccountNames } from "@/modules/youth-accounts/roster-match";
import { writeAuditLog } from "@/modules/audit/audit-service";
import {
  communityBadgeKinds,
  earnedCommunityBadges,
  summarizeCommunityPoints,
  type CommunityBadgeKey,
  type CommunityPointKind,
} from "@/modules/community/points-domain";
import { adultSharers, ownerSelect } from "@/modules/profile-photos/shared-photos";

/**
 * The community points ledger: one row per account, event and kind, kept after the posts, votes and photos behind it
 * are deleted. Rows are written when the thing is done, and filled in from what is still held when the owner opens their
 * page and before an event's posts are pruned. Points and history are only ever shown to the owner; others see badges,
 * and only when the account turned that on.
 */

type Db = Prisma.TransactionClient;
type Award = { accountId: string; eventId: string; kind: CommunityPointKind; earnedAt: Date; sourceId?: string };
type SourcedKind = "FIRST_POST" | "FIRST_REPLY" | "PHOTO_SHARED";

/** Points are secondary: a failure is logged and never fails what the person or staff did. A later sync fills the gap. */
export async function quietly(work: () => Promise<unknown>, what = "Could not update community points") {
  try {
    await work();
  } catch (error) {
    logError(what, error);
  }
}

/**
 * The only place rows are created. It writes what is not already there (the unique key makes repeats harmless) and
 * nothing for an account whose personal data was removed. The account rows are held while writing, so a removal running
 * at the same time deletes afterwards. Call it after the action's own transaction has committed.
 */
export async function awardCommunityPoints(awards: Award[]) {
  if (awards.length === 0) return;
  const accountIds = [...new Set(awards.map((award) => award.accountId))];
  await getPrisma().$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "AttendeeAccount"
      WHERE "id" = ANY(${accountIds}) AND "communityPointsErasedAt" IS NULL
      ORDER BY "id" FOR SHARE`;
    const anonymized = await tx.attendeeAccountPersonLink.findMany({
      where: { accountId: { in: accountIds }, person: { is: { anonymizedAt: { not: null } } } },
      select: { accountId: true },
    });
    const refused = new Set(anonymized.map((link) => link.accountId));
    const allowed = new Set(rows.map((row) => row.id).filter((id) => !refused.has(id)));
    const data = awards.filter((award) => allowed.has(award.accountId));
    if (data.length > 0) await tx.communityPointAward.createMany({ data, skipDuplicates: true });
  });
}

/**
 * A post or reply that counts: shown (a photo post only once its photo was approved), or emptied only because its photo
 * reached the end of its keeping period. One that staff hid or removed does not count.
 */
const countingPost = {
  OR: [
    { status: "PUBLISHED", OR: [{ photoId: null }, { photo: { is: { status: "APPROVED" } } }] },
    { photoExpiredAt: { not: null }, moderatedAt: null },
  ],
} satisfies Prisma.CommunityPostWhereInput;

/**
 * Staff took the post or photo `sourceId` out. Only the award that rests on it is touched: it moves to another one that
 * still counts, or else goes. An award resting on something else is kept, even if that has since been deleted. If this
 * is missed, the next sync does it, for as long as the source is still held.
 */
async function replaceSource(
  db: Db,
  key: { accountId: string; eventId: string; kind: SourcedKind },
  sourceId: string,
  other: { id: string; earnedAt: Date } | null,
) {
  const where = { ...key, sourceId };
  if (other) await db.communityPointAward.updateMany({ where, data: { sourceId: other.id, earnedAt: other.earnedAt } });
  else await db.communityPointAward.deleteMany({ where });
}

/** After staff hide, remove or restore the post `postId`. */
export async function recheckPostAward(input: { eventId: string; accountId: string; reply: boolean; postId: string }) {
  const db = getPrisma();
  const key = { accountId: input.accountId, eventId: input.eventId, kind: input.reply ? "FIRST_REPLY" as const : "FIRST_POST" as const };
  const where = { eventId: input.eventId, authorAccountId: input.accountId, parentId: input.reply ? { not: null } : null, ...countingPost };
  const select = { id: true, createdAt: true } as const;
  const same = await db.communityPost.findFirst({ where: { ...where, id: input.postId }, select });
  if (same) {
    await awardCommunityPoints([{ ...key, earnedAt: same.createdAt, sourceId: same.id }]);
    return;
  }
  const other = await db.communityPost.findFirst({ where, orderBy: { createdAt: "asc" }, select });
  await replaceSource(db, key, input.postId, other && { id: other.id, earnedAt: other.createdAt });
}

/** After staff take the photo `photoId` down. */
export async function recheckPhotoAward(input: { eventId: string; accountId: string; photoId: string }) {
  const db = getPrisma();
  const other = await db.eventPhoto.findFirst({
    where: { id: { not: input.photoId }, eventId: input.eventId, uploaderAccountId: input.accountId, status: "APPROVED", removalRequiredAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, createdAt: true, decidedAt: true },
  });
  await replaceSource(db, { accountId: input.accountId, eventId: input.eventId, kind: "PHOTO_SHARED" }, input.photoId, other && { id: other.id, earnedAt: other.decidedAt ?? other.createdAt });
}

/** Fills in posts, replies, poll votes and approved photos from what is held, for one account or one event's accounts. */
export async function syncCommunityActivity(scope: { accountId: string } | { eventId: string }) {
  const db = getPrisma();
  const accountId = "accountId" in scope ? scope.accountId : undefined;
  const eventId = "eventId" in scope ? scope.eventId : undefined;
  const [posts, votes, photos] = await Promise.all([
    db.communityPost.findMany({
      where: { eventId, authorAccountId: accountId, ...countingPost },
      select: { id: true, eventId: true, authorAccountId: true, parentId: true, createdAt: true },
    }),
    db.communityPollVote.findMany({
      where: { accountId, post: { eventId } },
      select: { accountId: true, createdAt: true, post: { select: { eventId: true } } },
    }),
    db.eventPhoto.findMany({
      where: {
        eventId,
        uploaderAccountId: accountId ?? { not: null },
        status: "APPROVED",
        removalRequiredAt: null,
        event: { communitySettings: { is: { isEnabled: true } } },
      },
      select: { id: true, eventId: true, uploaderAccountId: true, decidedAt: true, createdAt: true },
    }),
  ]);
  const awards: Award[] = [
    ...posts.map((post) => ({
      accountId: post.authorAccountId,
      eventId: post.eventId,
      kind: post.parentId ? "FIRST_REPLY" as const : "FIRST_POST" as const,
      earnedAt: post.createdAt,
      sourceId: post.id,
    })),
    ...votes.map((vote) => ({ accountId: vote.accountId, eventId: vote.post.eventId, kind: "FIRST_POLL_VOTE" as const, earnedAt: vote.createdAt })),
    ...photos.map((photo) => ({ accountId: photo.uploaderAccountId!, eventId: photo.eventId, kind: "PHOTO_SHARED" as const, earnedAt: photo.decidedAt ?? photo.createdAt, sourceId: photo.id })),
  ];
  // Earliest first: of several in one event, the first one written is the one kept.
  await awardCommunityPoints(awards.sort((a, b) => a.earnedAt.getTime() - b.earnedAt.getTime()));
  await dropRemovedSources(scope);
}

/**
 * Catches a removal that did not reach the points. Only a source that is still held and that staff hid, removed or did
 * not approve counts; one that is gone or that its author deleted changes nothing.
 */
async function dropRemovedSources(scope: { accountId: string } | { eventId: string }) {
  const db = getPrisma();
  const held = await db.communityPointAward.findMany({
    where: { ...scope, kind: { in: ["FIRST_POST", "FIRST_REPLY", "PHOTO_SHARED"] }, sourceId: { not: null } },
    select: { accountId: true, eventId: true, kind: true, sourceId: true },
  });
  if (held.length === 0) return;
  const ids = held.map((award) => award.sourceId!);
  const [posts, photos] = await Promise.all([
    db.communityPost.findMany({ where: { id: { in: ids }, status: { not: "PUBLISHED" }, moderatedAt: { not: null }, photoExpiredAt: null }, select: { id: true } }),
    db.eventPhoto.findMany({ where: { id: { in: ids }, status: "REJECTED" }, select: { id: true } }),
  ]);
  const removed = new Set([...posts, ...photos].map((source) => source.id));
  for (const award of held.filter((item) => removed.has(item.sourceId!))) {
    const key = { accountId: award.accountId, eventId: award.eventId };
    if (award.kind === "PHOTO_SHARED") await recheckPhotoAward({ ...key, photoId: award.sourceId! });
    else await recheckPostAward({ ...key, reply: award.kind === "FIRST_REPLY", postId: award.sourceId! });
  }
}

/**
 * The person the account is: the linked person, or else one with the same email and a name the account has had, with
 * records merged into them. A check-in of anyone else on the account's registrations (a child, a spouse) is not theirs.
 */
async function ownIdentity(db: Db, accountId: string) {
  const account = await db.attendeeAccount.findUnique({
    where: { id: accountId },
    select: { id: true, email: true, firstName: true, lastName: true, displayName: true, personLink: { select: { personId: true } } },
  });
  if (!account) return null;
  const names = (await allAccountNames(db, [account])).get(account.id) ?? [];
  const seeds = account.personLink
    ? [account.personLink.personId]
    : (await matchPeopleByEmailAndName(db, [{ ...account, pastNames: names }])).get(account.id) ?? [];
  const personIds = seeds.length === 0 ? [] : [...new Set([...(await loadPersonTrees(db, seeds)).values()].flatMap((tree) => [...tree]))];
  return { linked: Boolean(account.personLink), personIds };
}

/** Ends the source of attendance found through a person link; one found by email and name has none. */
const linkMark = "#link";

/**
 * Adds attendance from check-ins. A standing award is taken back only when the check-in it rests on was undone, or it
 * was found through a person link and that link no longer covers it. Editing a name, or deleting records, keeps it.
 */
async function syncAttendance(accountId: string) {
  const db = getPrisma();
  const identity = await ownIdentity(db, accountId);
  if (!identity) return;
  const own = new Set(identity.personIds);
  const standing = own.size === 0 ? [] : await db.checkIn.findMany({
    where: { undoneAt: null, attendee: { personId: { in: identity.personIds }, person: { anonymizedAt: null } } },
    orderBy: { checkedInAt: "asc" },
    select: { id: true, eventId: true, checkedInAt: true, event: { select: { communitySettings: { select: { isEnabled: true } } } } },
  });
  const sourceOf = (checkInId: string) => (identity.linked ? `${checkInId}${linkMark}` : checkInId);

  const held = await db.communityPointAward.findMany({ where: { accountId, kind: "ATTENDED" }, select: { id: true, eventId: true, sourceId: true } });
  for (const award of held) {
    const current = standing.find((checkIn) => checkIn.eventId === award.eventId);
    if (current) {
      if (sourceOf(current.id) !== award.sourceId) await db.communityPointAward.updateMany({ where: { id: award.id }, data: { sourceId: sourceOf(current.id), earnedAt: current.checkedInAt } });
      continue;
    }
    if (!award.sourceId) continue;
    const source = await db.checkIn.findUnique({
      where: { id: award.sourceId.replace(linkMark, "") },
      select: { undoneAt: true, attendee: { select: { personId: true } } },
    });
    const linkCorrected = source && award.sourceId.endsWith(linkMark) && !own.has(source.attendee.personId);
    if (source?.undoneAt || linkCorrected) await db.communityPointAward.deleteMany({ where: { id: award.id } });
  }

  await awardCommunityPoints(standing
    .filter((checkIn) => checkIn.event.communitySettings?.isEnabled)
    .map((checkIn) => ({ accountId, eventId: checkIn.eventId, kind: "ATTENDED" as const, earnedAt: checkIn.checkedInAt, sourceId: sourceOf(checkIn.id) })));
}

/** The owner's own page. Call it only with the signed-in adult account's id. */
export async function getCommunityPoints(accountId: string) {
  // Saved history still shows if filling in fails.
  await Promise.all([quietly(() => syncCommunityActivity({ accountId })), quietly(() => syncAttendance(accountId))]);
  const rows = await getPrisma().communityPointAward.findMany({
    where: { accountId },
    select: { kind: true, earnedAt: true, event: { select: { id: true, name: true, startsAt: true } } },
  });
  return summarizeCommunityPoints(rows);
}

/** Whether the profile links to the page: they hold a point, or are registered for an event with a community. */
export async function hasCommunityPoints(account: { id: string; verifiedEmail: string }) {
  const db = getPrisma();
  if (await db.communityPointAward.findFirst({ where: { accountId: account.id }, select: { id: true } })) return true;
  const registrationIds = await matchingRegistrationIdsForVerifiedEmail(account.verifiedEmail);
  if (registrationIds.length === 0) return false;
  const registration = await db.registration.findFirst({
    where: { id: { in: registrationIds }, event: { communitySettings: { is: { isEnabled: true } } } },
    select: { id: true },
  });
  return Boolean(registration);
}

/**
 * Of these accounts, the badges of those that chose to show them, are adults and may still use the account. Callers
 * decide, under their own rules, that the viewer already sees each name. A failure shows no badges.
 */
export async function sharedBadges(accountIds: readonly string[], now = new Date()): Promise<Map<string, CommunityBadgeKey[]>> {
  const result = new Map<string, CommunityBadgeKey[]>();
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return result;
  await quietly(async () => {
    const db = getPrisma();
    const owners = await db.attendeeAccount.findMany({
      where: { id: { in: ids }, showBadgesToMembers: true, communityPointsErasedAt: null, status: "ACTIVE", disabledAt: null },
      select: ownerSelect,
    });
    const adults = await adultSharers(owners, now);
    if (adults.size === 0) return;
    const rows = await db.communityPointAward.findMany({
      where: { accountId: { in: [...adults] }, kind: { in: communityBadgeKinds } },
      select: { accountId: true, kind: true },
    });
    for (const accountId of adults) {
      const badges = earnedCommunityBadges(rows.filter((row) => row.accountId === accountId).map((row) => row.kind));
      if (badges.length > 0) result.set(accountId, badges);
    }
  }, "Could not load community badges");
  return result;
}

/** The choice on the points page: null when this account is not offered it. */
export async function getBadgeSharing(accountId: string): Promise<boolean | null> {
  const account = await getPrisma().attendeeAccount.findUnique({ where: { id: accountId }, select: { ...ownerSelect, showBadgesToMembers: true } });
  if (!account || !(await adultSharers([account], new Date())).has(account.id)) return null;
  return account.showBadgesToMembers;
}

/** Turns the choice on or off. Turning off always works; false means turning on was refused. */
export async function setBadgeSharing(accountId: string, on: boolean) {
  const prisma = getPrisma();
  if (on) {
    const account = await prisma.attendeeAccount.findUnique({ where: { id: accountId }, select: ownerSelect });
    if (!account || !(await adultSharers([account], new Date())).has(account.id)) return false;
  }
  await prisma.$transaction(async (tx) => {
    await tx.attendeeAccount.updateMany({ where: { id: accountId }, data: { showBadgesToMembers: on } });
    await writeAuditLog({
      action: "COMMUNITY_BADGE_SHARING_CHANGED",
      entityType: "AttendeeAccount",
      entityId: accountId,
      summary: on ? "An account chose to show its community badges to other members." : "An account stopped showing its community badges to other members.",
      metadata: { on, actorAttendeeAccountId: accountId },
    }, tx);
  });
  return true;
}
