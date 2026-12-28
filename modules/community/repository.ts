import "server-only";

import { randomUUID } from "node:crypto";
import type {
  CommunityNotificationKind,
  CommunityNotificationPreference,
  CommunityPostStatus,
  CommunityReportReason,
  CommunityReportStatus,
  Prisma,
} from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { matchingRegistrationIdsForVerifiedEmail } from "@/modules/attendee-accounts/registrations-repository";
import {
  eventPhotoState,
  photoStateSelect,
  readyEventPhotoVisibility,
  stillShownToUploader,
  visibleToAttendees,
  type EventPhotoState,
} from "@/modules/event-photos/visibility";
import { sharedPhotoVersions } from "@/modules/profile-photos/shared-photos";
import {
  closeAfterRetentionMessage,
  communityClosesAt,
  communityDeletesAt,
  communityMentionLimit,
  writtenMentions,
  defaultCommunityCloseAfterDays,
  defaultCommunityConduct,
  defaultCommunityRetentionDays,
  isCommunityClosed,
  isCommunityExpired,
  type CommunityTopic,
} from "@/modules/community/domain";
import type { CommunityBadgeKey } from "@/modules/community/points-domain";
import { awardCommunityPoints, quietly, recheckPostAward, sharedBadges, syncCommunityActivity } from "@/modules/community/points";

const activeRegistrationStatuses = ["SUBMITTED", "CONFIRMED"] as const;

export class CommunityError extends Error {
  constructor(
    public readonly code:
      | "COMMUNITY_NOT_FOUND"
      | "COMMUNITY_DISABLED"
      | "COMMUNITY_CLOSED"
      | "COMMUNITY_CLOSES_AFTER_RETENTION"
      | "COMMUNITY_CONDUCT_LOCKED"
      | "COMMUNITY_CONDUCT_REQUIRED"
      | "COMMUNITY_POSTS_DISABLED"
      | "COMMUNITY_REPLIES_DISABLED"
      | "COMMUNITY_POST_NOT_FOUND"
      | "COMMUNITY_POST_NOT_EDITABLE"
      | "COMMUNITY_POLL_NOT_ALLOWED"
      | "COMMUNITY_POLL_LOCKED"
      | "COMMUNITY_ALREADY_REPORTED",
    message: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

type AttendeeIdentity = {
  id: string;
  verifiedEmail: string;
  displayName: string;
};

const defaultSettings = {
  isEnabled: false,
  allowNewPosts: true,
  allowReplies: true,
  conductVersion: 1,
  conductText: defaultCommunityConduct,
  retentionDays: defaultCommunityRetentionDays,
  closeAfterDays: defaultCommunityCloseAfterDays,
};

function settingsRecord(settings: {
  isEnabled: boolean;
  allowNewPosts: boolean;
  allowReplies: boolean;
  conductVersion: number;
  conductText: string;
  retentionDays: number;
  closeAfterDays: number;
} | null) {
  return settings ?? defaultSettings;
}

async function attendeeEventAccess(account: AttendeeIdentity, eventIdOrSlug: {
  id?: string;
  slug?: string;
}) {
  const registrationIds = await matchingRegistrationIdsForVerifiedEmail(account.verifiedEmail);
  if (registrationIds.length === 0) {
    throw new CommunityError("COMMUNITY_NOT_FOUND", "No active event registration was found.", 404);
  }
  const event = await getPrisma().event.findFirst({
    where: {
      ...eventIdOrSlug,
      isPublished: true,
      archivedAt: null,
      registrations: {
        some: {
          id: { in: registrationIds },
          status: { in: [...activeRegistrationStatuses] },
        },
      },
    },
    select: {
      id: true,
      slug: true,
      name: true,
      endsAt: true,
      communitySettings: true,
    },
  });
  if (!event) {
    throw new CommunityError("COMMUNITY_NOT_FOUND", "No active event registration was found.", 404);
  }
  return event;
}

/**
 * Anything that adds to the community goes through this: after the closing date it is refused, whatever the other
 * settings say. The staff moderation view does not use it.
 */
async function openCommunityAccess(account: AttendeeIdentity, eventId: string) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  if (isCommunityClosed(event.endsAt, settings)) {
    throw new CommunityError("COMMUNITY_CLOSED", "This community has closed to new posts.", 409);
  }
  return { event, settings };
}

/**
 * For what stays possible in a closed, read-only community: reporting a post, deleting your own and marking
 * notifications read. It ends when the posts are deleted.
 */
async function keptCommunityAccess(account: AttendeeIdentity, eventId: string) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  if (isCommunityExpired(event.endsAt, settings.retentionDays)) {
    throw new CommunityError("COMMUNITY_CLOSED", "This community has closed.", 409);
  }
  return { event, settings };
}

/**
 * A post that carries an event photo shows to others only while event photos would show that photo to them
 * (modules/event-photos/visibility.ts). Every attendee read and write of posts starts from one of these.
 */
function sharedPost(photosOn: boolean): Prisma.CommunityPostWhereInput {
  return { OR: [{ photoId: null }, ...(photosOn ? [{ photo: { is: visibleToAttendees } }] : [])] };
}

/** A post, and for a reply its post too, that everyone in the community may see as far as photos go. */
function sharedThread(photosOn: boolean): Prisma.CommunityPostWhereInput {
  return { AND: [sharedPost(photosOn), { OR: [{ parentId: null }, { parent: { is: sharedPost(photosOn) } }] }] };
}

/** The feed also lists the viewer's own photo post while it waits for approval or a check. */
function listedPost(photosOn: boolean, accountId: string): Prisma.CommunityPostWhereInput {
  if (!photosOn) return sharedPost(false);
  return { OR: [sharedPost(true), { authorAccountId: accountId, photo: { is: stillShownToUploader } }] };
}

export type CommunityPostRecord = {
  id: string;
  parentId: string | null;
  body: string;
  status: CommunityPostStatus;
  topic: CommunityTopic;
  pinned: boolean;
  amenCount: number;
  hasAmen: boolean;
  createdAt: string;
  authorName: string;
  /** The author's photo, only when they chose to show it. Keyed by one of their posts on the page, never an account. */
  authorPhoto: string | null;
  /** The author's badges, only when they chose to show them. */
  authorBadges: CommunityBadgeKey[];
  isOwn: boolean;
  isReported: boolean;
  authorDeleted: boolean;
  editedAt: string | null;
  /** The event photo the post carries. Any state but SHARED is only ever sent to its uploader. */
  photo: { id: string; state: EventPhotoState } | null;
  /** Names highlighted in the text. */
  mentions: string[];
  poll: CommunityPollRecord | null;
  replies: CommunityPostRecord[];
};

/** Counts only, never who voted. They are null until this viewer may see the results. */
export type CommunityPollRecord = {
  options: Array<{ id: string; text: string; votes: number | null }>;
  totalVotes: number | null;
  myOptionId: string | null;
};

const mentionSelect = { account: { select: { displayName: true } } } satisfies Prisma.CommunityMentionSelect;

/** Only names the text still shows, so a later name change is never passed on. */
function mentionedNames(body: string, mentions: Array<{ account: { displayName: string } }>) {
  return [...writtenMentions(body, mentions.map((mention) => mention.account.displayName))];
}

/** Results show once the viewer has voted, to the author, and to everyone when the community is read-only. */
function pollRecord(
  options: Array<{ id: string; text: string; votes: Array<{ id: string }>; _count: { votes: number } }>,
  isAuthor: boolean,
  closed: boolean,
): CommunityPollRecord | null {
  if (options.length === 0) return null;
  const mine = options.find((option) => option.votes.length > 0)?.id ?? null;
  const show = closed || isAuthor || mine !== null;
  return {
    options: options.map((option) => ({ id: option.id, text: option.text, votes: show ? option._count.votes : null })),
    totalVotes: show ? options.reduce((total, option) => total + option._count.votes, 0) : null,
    myOptionId: mine,
  };
}

/** What one viewer needs about a post. A viewer of "" (staff preview) owns, reports and reacts to nothing. */
function viewerPostSelect(accountId: string) {
  return {
    id: true,
    parentId: true,
    body: true,
    status: true,
    topic: true,
    pinnedAt: true,
    authorDeletedAt: true,
    photoExpiredAt: true,
    lastEditedAt: true,
    createdAt: true,
    authorAccountId: true,
    author: { select: { displayName: true } },
    photo: { select: { id: true, ...photoStateSelect } },
    reports: { where: { reporterAccountId: accountId }, select: { id: true } },
    reactions: { where: { accountId }, select: { id: true } },
    mentions: { select: mentionSelect },
    pollOptions: {
      orderBy: { position: "asc" },
      select: { id: true, text: true, votes: { where: { accountId }, select: { id: true } }, _count: { select: { votes: true } } },
    },
    _count: { select: { reactions: true } },
  } satisfies Prisma.CommunityPostSelect;
}

function feedPostSelect(accountId: string) {
  return {
    ...viewerPostSelect(accountId),
    replies: {
      orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }],
      select: viewerPostSelect(accountId),
    },
  } satisfies Prisma.CommunityPostSelect;
}

type ViewerPost = Prisma.CommunityPostGetPayload<{ select: ReturnType<typeof viewerPostSelect> }> & {
  replies?: ViewerPost[];
};

function postRecord(post: ViewerPost, accountId: string, closed: boolean): CommunityPostRecord {
  const visible = !post.authorDeletedAt && post.status === "PUBLISHED";
  const photo = post.photo ? { id: post.photo.id, state: eventPhotoState(post.photo) } : null;
  // While its photo is not shared, only the uploader has the post, and nobody's Amen or reply shows on it.
  const open = visible && (!photo || photo.state === "SHARED");
  const visibleBody = post.authorDeletedAt
    ? "This post was deleted by its author."
    : post.status === "PUBLISHED"
    ? post.body
    : post.status === "HIDDEN"
      ? "This post was hidden by the event team."
      : post.photoExpiredAt ? "This photo is no longer available." : "This post was removed.";
  return {
    id: post.id,
    parentId: post.parentId,
    body: visibleBody,
    status: post.status,
    topic: post.topic,
    pinned: visible && Boolean(post.pinnedAt),
    amenCount: open ? post._count.reactions : 0,
    hasAmen: open && post.reactions.length > 0,
    createdAt: post.createdAt.toISOString(),
    authorName: post.author.displayName,
    authorPhoto: null,
    authorBadges: [],
    isOwn: post.authorAccountId === accountId,
    isReported: post.reports.length > 0,
    authorDeleted: Boolean(post.authorDeletedAt),
    editedAt: post.lastEditedAt?.toISOString() ?? null,
    photo: visible ? photo : null,
    mentions: visible ? mentionedNames(post.body, post.mentions) : [],
    poll: visible ? pollRecord(post.pollOptions, post.authorAccountId === accountId, closed) : null,
    replies: photo && photo.state !== "SHARED" ? [] : post.replies?.map((reply) => postRecord(reply, accountId, closed)) ?? [],
  };
}

const feedPageSize = 25;

const authorPhotoUrl = (eventId: string, postId: string, version: number) =>
  `/api/attendee/events/${encodeURIComponent(eventId)}/community/posts/${encodeURIComponent(postId)}/author-photo?v=${version}`;

/** A post whose photo route would answer: shown to everyone, under a photo (if it has one) that is shared. */
const openPost = (post: ViewerPost) => post.status === "PUBLISHED" && !post.authorDeletedAt && (!post.photo || eventPhotoState(post.photo) === "SHARED");

/**
 * The photo and badges each author chose to show, for a page of posts. One photo address per author, so the browser
 * fetches it once. Only shown posts carry either.
 */
async function addAuthorExtras(eventId: string, rows: ViewerPost[], records: CommunityPostRecord[]) {
  const flat = rows.flatMap((post) => openPost(post) ? [post, ...(post.replies ?? []).filter(openPost)] : (post.photo ? [] : (post.replies ?? []).filter(openPost)));
  const authors = flat.map((post) => post.authorAccountId);
  const [versions, badges] = await Promise.all([sharedPhotoVersions(authors), sharedBadges(authors)]);
  if (versions.size === 0 && badges.size === 0) return records;
  const byAuthor = new Map<string, string>();
  const byPost = new Map<string, string>();
  const badgesByPost = new Map(flat.map((post) => [post.id, badges.get(post.authorAccountId) ?? []]));
  for (const post of flat) {
    const version = versions.get(post.authorAccountId);
    if (version === undefined) continue;
    if (!byAuthor.has(post.authorAccountId)) byAuthor.set(post.authorAccountId, authorPhotoUrl(eventId, post.id, version));
    byPost.set(post.id, byAuthor.get(post.authorAccountId)!);
  }
  const withPhoto = (record: CommunityPostRecord): CommunityPostRecord =>
    ({ ...record, authorPhoto: byPost.get(record.id) ?? null, authorBadges: badgesByPost.get(record.id) ?? [], replies: record.replies.map(withPhoto) });
  return records.map(withPhoto);
}

/**
 * Pinned posts lead the first page and are left out of the dated pages, so no post shows twice. The dated pages use
 * the last post's time and id as the cursor, which holds even if that post is pinned in between.
 */
async function loadCommunityFeed(
  eventId: string,
  accountId: string,
  { topic, cursor, closed }: { topic?: CommunityTopic | null; cursor?: string; closed: boolean },
) {
  const scope = { eventId, parentId: null, ...(topic ? { topic } : {}) };
  let after: Prisma.CommunityPostWhereInput = {};
  if (cursor) {
    const last = await getPrisma().communityPost.findFirst({
      where: { id: cursor, eventId, parentId: null },
      select: { id: true, createdAt: true },
    });
    if (!last) return { posts: [], nextPostCursor: null };
    after = { OR: [{ createdAt: { lt: last.createdAt } }, { createdAt: last.createdAt, id: { lt: last.id } }] };
  }
  const select = feedPostSelect(accountId);
  const listed = listedPost(await readyEventPhotoVisibility(eventId), accountId);
  const [pinned, dated] = await Promise.all([
    cursor
      ? Promise.resolve([])
      : getPrisma().communityPost.findMany({
          where: { ...scope, pinnedAt: { not: null }, AND: [listed] },
          orderBy: [{ pinnedAt: "desc" }, { id: "desc" }],
          select,
        }),
    getPrisma().communityPost.findMany({
      where: { ...scope, pinnedAt: null, ...after, AND: [listed] },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: feedPageSize + 1,
      select,
    }),
  ]);
  const rows = [...pinned, ...dated.slice(0, feedPageSize)];
  const records = rows.map((post) => postRecord(post, accountId, closed));
  return {
    // The staff preview ("") shows initials.
    posts: accountId ? await addAuthorExtras(eventId, rows, records) : records,
    nextPostCursor: dated.length > feedPageSize ? dated[feedPageSize - 1]!.id : null,
  };
}

export async function getAttendeeCommunity(
  account: AttendeeIdentity,
  eventSlug: string,
  topic?: CommunityTopic | null,
) {
  let event;
  try {
    event = await attendeeEventAccess(account, { slug: eventSlug });
  } catch (error) {
    if (error instanceof CommunityError && error.code === "COMMUNITY_NOT_FOUND") return null;
    throw error;
  }
  const settings = settingsRecord(event.communitySettings);
  const closed = settings.isEnabled && isCommunityClosed(event.endsAt, settings);
  const expired = settings.isEnabled && isCommunityExpired(event.endsAt, settings.retentionDays);
  // A closed community is still read, by the same people, until its posts are deleted.
  const readable = settings.isEnabled && !expired;
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
  });
  const conductAccepted = participation?.acceptedConductVersion === settings.conductVersion;
  const photosOn = readable && conductAccepted && await readyEventPhotoVisibility(event.id);
  const [feed, notifications] = readable && conductAccepted
    ? await Promise.all([
        loadCommunityFeed(event.id, account.id, { topic, closed }),
        getPrisma().communityNotification.findMany({
          where: { eventId: event.id, recipientAccountId: account.id, post: { is: sharedThread(photosOn) } },
          orderBy: { createdAt: "desc" },
          take: 20,
          select: {
            id: true,
            kind: true,
            readAt: true,
            createdAt: true,
            actor: { select: { displayName: true } },
            post: { select: { id: true, body: true, status: true, authorDeletedAt: true } },
          },
        }),
      ])
    : [{ posts: [], nextPostCursor: null }, []];

  return {
    eventId: event.id,
    eventName: event.name,
    closed,
    expired,
    closesAt: communityClosesAt(event.endsAt, settings).toISOString(),
    deletesAt: communityDeletesAt(event.endsAt, settings.retentionDays).toISOString(),
    settings,
    participation: {
      conductAccepted,
      notificationPreference: participation?.notificationPreference ?? "REPLIES",
    },
    photosOn: Boolean(photosOn),
    posts: feed.posts,
    nextPostCursor: feed.nextPostCursor,
    notifications: notifications.map((notification) => ({
      id: notification.id,
      kind: notification.kind,
      read: Boolean(notification.readAt),
      createdAt: notification.createdAt.toISOString(),
      actorName: notification.actor.displayName,
      postId: notification.post.id,
      excerpt: notification.post.status === "PUBLISHED" && !notification.post.authorDeletedAt
        // Only a photo post can have no text.
        ? notification.post.body.slice(0, 120) || "Shared a photo"
        : "This community post is no longer visible.",
    })),
  };
}

/** What the event page's community card needs: no posts, only whether it is there, open, and what is unread. */
export async function getAttendeeCommunitySummary(account: AttendeeIdentity, eventSlug: string) {
  let event;
  try {
    event = await attendeeEventAccess(account, { slug: eventSlug });
  } catch (error) {
    if (error instanceof CommunityError && error.code === "COMMUNITY_NOT_FOUND") return null;
    throw error;
  }
  const settings = settingsRecord(event.communitySettings);
  if (!settings.isEnabled) return null;
  const closed = isCommunityClosed(event.endsAt, settings);
  if (isCommunityExpired(event.endsAt, settings.retentionDays)) return { closed: true, unreadCount: 0, readableUntil: null };
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
    select: { acceptedConductVersion: true },
  });
  const accepted = participation?.acceptedConductVersion === settings.conductVersion;
  const unreadCount = accepted
    ? await getPrisma().communityNotification.count({
        where: { eventId: event.id, recipientAccountId: account.id, readAt: null, post: { is: sharedThread(await readyEventPhotoVisibility(event.id)) } },
      })
    : 0;
  // Only someone who can still read a closed community is told until when.
  const readableUntil = closed && accepted ? communityDeletesAt(event.endsAt, settings.retentionDays).toISOString() : null;
  return { closed, unreadCount, readableUntil };
}

/** The staff preview's event page card: whether attendee discussion is on, open, or read-only. */
export async function getStaffCommunitySummary(eventId: string) {
  const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { endsAt: true, communitySettings: true } });
  if (!event) return null;
  const settings = settingsRecord(event.communitySettings);
  const expired = isCommunityExpired(event.endsAt, settings.retentionDays);
  return {
    isEnabled: settings.isEnabled,
    closed: settings.isEnabled && isCommunityClosed(event.endsAt, settings),
    readableUntil: expired ? null : communityDeletesAt(event.endsAt, settings.retentionDays).toISOString(),
  };
}

/** The staff preview shows the first page as an attendee sees it, read only and with no personal state. */
export async function getStaffCommunityPreview(eventId: string, topic?: CommunityTopic | null) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { id: true, name: true, endsAt: true, communitySettings: true },
  });
  if (!event) return null;
  const settings = settingsRecord(event.communitySettings);
  const closed = settings.isEnabled && isCommunityClosed(event.endsAt, settings);
  const expired = settings.isEnabled && isCommunityExpired(event.endsAt, settings.retentionDays);
  const feed = settings.isEnabled && !expired
    ? await loadCommunityFeed(event.id, "", { topic, closed })
    : { posts: [], nextPostCursor: null };
  return {
    eventId: event.id,
    eventName: event.name,
    closed,
    expired,
    closesAt: communityClosesAt(event.endsAt, settings).toISOString(),
    deletesAt: communityDeletesAt(event.endsAt, settings.retentionDays).toISOString(),
    settings,
    participation: { conductAccepted: true, notificationPreference: "REPLIES" as const },
    photosOn: settings.isEnabled && !expired && await readyEventPhotoVisibility(event.id),
    posts: feed.posts,
    nextPostCursor: feed.nextPostCursor,
    notifications: [],
  };
}

/** Cursor and topic pages repeat the same event, registration, deletion date and conduct boundary as the first page. */
export async function getAttendeeCommunityPostPage(
  account: AttendeeIdentity,
  eventId: string,
  cursor?: string,
  topic?: CommunityTopic | null,
) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  if (!settings.isEnabled || isCommunityExpired(event.endsAt, settings.retentionDays)) {
    return { posts: [], nextPostCursor: null };
  }
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
    select: { acceptedConductVersion: true },
  });
  if (participation?.acceptedConductVersion !== settings.conductVersion) return { posts: [], nextPostCursor: null };
  return loadCommunityFeed(event.id, account.id, { topic, cursor, closed: isCommunityClosed(event.endsAt, settings) });
}

/**
 * Searches only posts the requesting attendee could otherwise read. This is
 * intentionally event-scoped and returns no registration, profile, or
 * membership data, so search cannot turn the community into a directory.
 */
export async function searchAttendeeCommunityPosts(
  account: AttendeeIdentity,
  eventId: string,
  query: string,
) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  // An empty search is the paged board list, never an unpaged dump of every post.
  if (query === "" || !settings.isEnabled || isCommunityExpired(event.endsAt, settings.retentionDays)) return [];
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
    select: { acceptedConductVersion: true },
  });
  if (participation?.acceptedConductVersion !== settings.conductVersion) return [];

  const posts = await getPrisma().communityPost.findMany({
    where: {
      eventId: event.id,
      status: "PUBLISHED",
      authorDeletedAt: null,
      body: { contains: query, mode: "insensitive" },
      AND: [sharedThread(await readyEventPhotoVisibility(event.id))],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      parentId: true,
      body: true,
      topic: true,
      parent: { select: { topic: true } },
      createdAt: true,
      authorAccountId: true,
      author: { select: { displayName: true } },
      mentions: { select: mentionSelect },
    },
  });
  const authors = posts.map((post) => post.authorAccountId);
  const [versions, badges] = await Promise.all([sharedPhotoVersions(authors), sharedBadges(authors)]);
  const byAuthor = new Map<string, string>();
  for (const post of posts) {
    const version = versions.get(post.authorAccountId);
    if (version !== undefined && !byAuthor.has(post.authorAccountId)) byAuthor.set(post.authorAccountId, authorPhotoUrl(event.id, post.id, version));
  }
  return posts.map((post) => ({
    authorPhoto: byAuthor.get(post.authorAccountId) ?? null,
    authorBadges: badges.get(post.authorAccountId) ?? [],
    id: post.id,
    parentId: post.parentId,
    body: post.body,
    topic: post.parent?.topic ?? post.topic,
    createdAt: post.createdAt.toISOString(),
    authorName: post.author.displayName,
    isOwn: post.authorAccountId === account.id,
    mentions: mentionedNames(post.body, post.mentions),
  }));
}

/** Staff see a poll's options and counts, never who voted. */
const staffPollSelect = {
  orderBy: { position: "asc" },
  select: { text: true, _count: { select: { votes: true } } },
} satisfies Prisma.CommunityPost$pollOptionsArgs;

function staffPoll(options: Array<{ text: string; _count: { votes: number } }>) {
  return options.map((option) => ({ text: option.text, votes: option._count.votes }));
}

export async function getStaffCommunity(eventId: string, postCursor?: string) {
  // Staff see every post. This only brings photo states up to date before they are read.
  const photosOn = await readyEventPhotoVisibility(eventId);
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      name: true,
      endsAt: true,
      communitySettings: true,
      communityPosts: {
        where: { parentId: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        cursor: postCursor ? { id: postCursor } : undefined,
        skip: postCursor ? 1 : undefined,
        take: 26,
        select: {
          id: true,
          parentId: true,
          body: true,
          status: true,
          topic: true,
          pinnedAt: true,
          photo: { select: photoStateSelect },
          moderationNote: true,
          authorDeletedAt: true,
          lastEditedAt: true,
          createdAt: true,
          authorAccountId: true,
          author: { select: { displayName: true, email: true } },
          reports: { where: { status: "OPEN" }, select: { id: true } },
          revisions: { orderBy: { createdAt: "asc" }, select: { body: true, createdAt: true } },
          pollOptions: staffPollSelect,
          _count: { select: { reactions: true } },
          replies: {
            orderBy: { createdAt: "asc" },
            select: {
              id: true,
              parentId: true,
              body: true,
              status: true,
              topic: true,
              pinnedAt: true,
              photo: { select: photoStateSelect },
              _count: { select: { reactions: true } },
              moderationNote: true,
              authorDeletedAt: true,
              lastEditedAt: true,
              createdAt: true,
              authorAccountId: true,
              author: { select: { displayName: true, email: true } },
              reports: { where: { status: "OPEN" }, select: { id: true } },
              revisions: { orderBy: { createdAt: "asc" }, select: { body: true, createdAt: true } },
            },
          },
        },
      },
      communityReports: {
        where: { status: "OPEN" },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          postId: true,
          reason: true,
          detail: true,
          createdAt: true,
          reporter: { select: { displayName: true, email: true } },
          post: {
            select: {
              body: true,
              status: true,
              photo: { select: photoStateSelect },
              pollOptions: staffPollSelect,
              author: { select: { displayName: true, email: true } },
            },
          },
        },
      },
      _count: { select: { communityParticipations: true } },
    },
  });
  if (!event) return null;
  const settings = settingsRecord(event.communitySettings);
  const staffPhoto = (photo: { status: string; recheckRequiredAt: Date | null; takedowns: unknown[] } | null) =>
    photo ? { state: eventPhotoState(photo), photosOn } : null;
  const staffPost = (post: typeof event.communityPosts[number] | typeof event.communityPosts[number]["replies"][number]) => ({
    id: post.id,
    parentId: post.parentId,
    body: post.body,
    status: post.status,
    topic: post.topic,
    pinnedAt: post.pinnedAt?.toISOString() ?? null,
    amenCount: post._count.reactions,
    moderationNote: post.moderationNote,
    authorDeletedAt: post.authorDeletedAt?.toISOString() ?? null,
    lastEditedAt: post.lastEditedAt?.toISOString() ?? null,
    createdAt: post.createdAt.toISOString(),
    authorName: post.author.displayName,
    authorEmail: post.author.email,
    openReports: post.reports.length,
    poll: "pollOptions" in post ? staffPoll(post.pollOptions) : [],
    photo: staffPhoto(post.photo),
    revisions: post.revisions.map((revision) => ({
      body: revision.body,
      createdAt: revision.createdAt.toISOString(),
    })),
  });
  return {
    eventId: event.id,
    eventSlug: event.slug,
    eventName: event.name,
    eventEndsAt: event.endsAt.toISOString(),
    settings,
    participantCount: event._count.communityParticipations,
    posts: event.communityPosts.slice(0, 25).map((post) => ({
      ...staffPost(post),
      replies: post.replies.map(staffPost),
    })),
    nextPostCursor: event.communityPosts.length > 25 ? event.communityPosts[24]!.id : null,
    reports: event.communityReports.map((report) => ({
      id: report.id,
      postId: report.postId,
      reason: report.reason,
      detail: report.detail,
      createdAt: report.createdAt.toISOString(),
      reporterName: report.reporter.displayName,
      reporterEmail: report.reporter.email,
      authorName: report.post.author.displayName,
      authorEmail: report.post.author.email,
      postBody: report.post.body,
      postStatus: report.post.status,
      postPhoto: staffPhoto(report.post.photo),
      postPoll: staffPoll(report.post.pollOptions),
    })),
  };
}

async function upsertParticipation(
  eventId: string,
  accountId: string,
  data: {
    acceptedConductVersion?: number;
    conductAcceptedAt?: Date;
    notificationPreference?: CommunityNotificationPreference;
  },
) {
  return getPrisma().communityParticipation.upsert({
    where: { eventId_accountId: { eventId, accountId } },
    create: { eventId, accountId, ...data },
    update: data,
  });
}

export async function acceptCommunityConduct(account: AttendeeIdentity, eventId: string) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) {
    throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  }
  await upsertParticipation(event.id, account.id, {
    acceptedConductVersion: settings.conductVersion,
    conductAcceptedAt: new Date(),
  });
}

export async function updateCommunityNotifications(
  account: AttendeeIdentity,
  eventId: string,
  preference: CommunityNotificationPreference,
) {
  await openCommunityAccess(account, eventId);
  await upsertParticipation(eventId, account.id, { notificationPreference: preference });
}

async function requirePostingParticipation(
  tx: Prisma.TransactionClient,
  eventId: string,
  accountId: string,
  conductVersion: number,
) {
  const participation = await tx.communityParticipation.findUnique({
    where: { eventId_accountId: { eventId, accountId } },
  });
  if (participation?.acceptedConductVersion !== conductVersion) {
    throw new CommunityError(
      "COMMUNITY_CONDUCT_REQUIRED",
      "Accept the current community conduct agreement before posting.",
      409,
    );
  }
}

/**
 * Who may be mentioned: only people whose name the community already shows as the author of one of these posts or
 * replies, so suggestions and mentions reveal nothing about who is registered. Never the writer themself.
 */
function visibleAuthoredPost(eventId: string, photosOn: boolean): Prisma.CommunityPostWhereInput {
  return { eventId, status: "PUBLISHED", authorDeletedAt: null, AND: [sharedThread(photosOn)] };
}

/**
 * The suggestions for "@" while writing, under the same checks as posting. Each person is referred to by one of their
 * visible posts, never by account id.
 */
export async function getCommunityMentionSuggestions(account: AttendeeIdentity, eventId: string, query: string) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  await requirePostingParticipation(getPrisma(), event.id, account.id, settings.conductVersion);
  const visible = visibleAuthoredPost(event.id, await readyEventPhotoVisibility(event.id));
  const people = await getPrisma().attendeeAccount.findMany({
    where: {
      id: { not: account.id },
      communityPosts: { some: visible },
      ...(query ? { displayName: { contains: query, mode: "insensitive" as const } } : {}),
    },
    orderBy: [{ displayName: "asc" }, { id: "asc" }],
    take: 8,
    select: { displayName: true, communityPosts: { where: visible, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { id: true, authorAccountId: true } } },
  });
  const versions = await sharedPhotoVersions(people.flatMap((person) => person.communityPosts.map((post) => post.authorAccountId)));
  return people.flatMap((person) => person.communityPosts.map((post) => {
    const version = versions.get(post.authorAccountId);
    return { ref: post.id, name: person.displayName, photo: version === undefined ? null : authorPhotoUrl(event.id, post.id, version) };
  }));
}

/**
 * Whose post this is, for its author's photo: only when this viewer can read the post now, under the feed's own checks
 * (community on and not deleted, conduct accepted, post visible). Null otherwise.
 */
export async function getCommunityPhotoAuthor(account: AttendeeIdentity, eventId: string, postId: string) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  if (!settings.isEnabled || isCommunityExpired(event.endsAt, settings.retentionDays)) return null;
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
    select: { acceptedConductVersion: true },
  });
  if (participation?.acceptedConductVersion !== settings.conductVersion) return null;
  const post = await getPrisma().communityPost.findFirst({
    where: { id: postId, ...visibleAuthoredPost(event.id, await readyEventPhotoVisibility(event.id)) },
    select: { authorAccountId: true },
  });
  return post?.authorAccountId ?? null;
}

/** Which of these names the text mentions, where a longer name of anyone who could be mentioned takes the place of a shorter. */
async function writtenAmongMentionable(tx: Prisma.TransactionClient, visible: Prisma.CommunityPostWhereInput, body: string, names: string[]) {
  if (names.length === 0) return new Set<string>();
  const longer = await tx.attendeeAccount.findMany({
    where: { communityPosts: { some: visible }, OR: names.map((name) => ({ displayName: { startsWith: name } })) },
    select: { displayName: true },
  });
  return writtenMentions(body, [...names, ...longer.map((person) => person.displayName)]);
}

/**
 * Someone whose unread mention notice an edit took back gets the notice the post would have sent them without it, if
 * their choice still asks for it: a reply to the parent's author or "All", a new post to "All".
 */
async function replaceMentionNotices(
  tx: Prisma.TransactionClient,
  input: { eventId: string; actorId: string; postId: string; parentAuthorId: string | null; accountIds: string[] },
) {
  const participants = await tx.communityParticipation.findMany({
    where: { eventId: input.eventId, accountId: { in: input.accountIds }, notificationPreference: { in: ["REPLIES", "ALL"] } },
    select: { accountId: true, notificationPreference: true },
  });
  const recipients = participants.filter((participant) => (
    participant.notificationPreference === "ALL" || participant.accountId === input.parentAuthorId
  ));
  if (recipients.length === 0) return;
  await tx.communityNotification.createMany({
    data: recipients.map((participant) => ({
      eventId: input.eventId,
      recipientAccountId: participant.accountId,
      actorAccountId: input.actorId,
      postId: input.postId,
      kind: (input.parentAuthorId ? "REPLY" : "NEW_POST") as CommunityNotificationKind,
    })),
    skipDuplicates: true,
  });
}

/**
 * The picked people who pass the suggestion rule and whose "@Name" is in the text, in the order picked. Of two picks
 * with one name the later wins, and a name is not found inside a longer name of someone who could be mentioned.
 */
async function validMentions(
  tx: Prisma.TransactionClient,
  input: { eventId: string; selfId: string; photosOn: boolean; body: string; refs: string[] },
) {
  if (input.refs.length === 0) return [];
  const visible = visibleAuthoredPost(input.eventId, input.photosOn);
  const posts = await tx.communityPost.findMany({
    where: { AND: [{ id: { in: input.refs } }, { authorAccountId: { not: input.selfId } }, visible] },
    select: { id: true, authorAccountId: true, author: { select: { displayName: true } } },
  });
  const byName = new Map<string, string>();
  for (const ref of input.refs) {
    const post = posts.find((item) => item.id === ref);
    if (!post) continue;
    byName.delete(post.author.displayName);
    byName.set(post.author.displayName, post.authorAccountId);
  }
  if (byName.size === 0) return [];
  const written = await writtenAmongMentionable(tx, visible, input.body, [...byName.keys()]);
  return [...byName].filter(([name]) => written.has(name)).map(([name, accountId]) => ({ accountId, name }));
}

/**
 * A mention is directed at the person, like a reply: only "None" turns it off. One post sends at most five such notices
 * in its life, however it is edited. Returns who has one.
 */
async function notifyMentioned(
  tx: Prisma.TransactionClient,
  input: { eventId: string; actorId: string; postId: string; accountIds: string[]; alreadySent: number },
) {
  const left = communityMentionLimit - input.alreadySent;
  if (input.accountIds.length === 0 || left <= 0) return [];
  const participants = await tx.communityParticipation.findMany({
    where: { eventId: input.eventId, accountId: { in: input.accountIds }, notificationPreference: { in: ["REPLIES", "ALL"] } },
    select: { accountId: true },
  });
  const wanting = new Set(participants.map((participant) => participant.accountId));
  const recipients = input.accountIds.filter((accountId) => wanting.has(accountId)).slice(0, left);
  if (recipients.length === 0) return [];
  const { count } = await tx.communityNotification.createMany({
    data: recipients.map((recipientAccountId) => ({
      eventId: input.eventId,
      recipientAccountId,
      actorAccountId: input.actorId,
      postId: input.postId,
      kind: "MENTION" as const,
    })),
    skipDuplicates: true,
  });
  if (count > 0) await tx.communityPost.update({ where: { id: input.postId }, data: { mentionNoticeCount: { increment: count } } });
  return recipients;
}

export async function createCommunityPost(
  account: AttendeeIdentity,
  eventId: string,
  input: { body: string; parentId?: string | null; topic?: CommunityTopic; poll?: { options: string[] }; mentionRefs?: string[] },
) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  if (input.parentId ? !settings.allowReplies : !settings.allowNewPosts) {
    throw new CommunityError(
      input.parentId ? "COMMUNITY_REPLIES_DISABLED" : "COMMUNITY_POSTS_DISABLED",
      input.parentId ? "Replies are currently paused." : "New posts are currently paused.",
      409,
    );
  }

  if (input.parentId && input.poll) {
    throw new CommunityError("COMMUNITY_POLL_NOT_ALLOWED", "A reply cannot have a poll.", 400);
  }

  const mentionRefs = input.mentionRefs ?? [];
  const photosOn = input.parentId || mentionRefs.length > 0 ? await readyEventPhotoVisibility(event.id) : false;
  const created = await getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    const parent = input.parentId
      ? await tx.communityPost.findFirst({
          where: { id: input.parentId, eventId: event.id, parentId: null, status: "PUBLISHED", authorDeletedAt: null, AND: [sharedPost(photosOn)] },
          select: { id: true, authorAccountId: true },
        })
      : null;
    if (input.parentId && !parent) {
      throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That post is no longer available.", 404);
    }
    const post = await tx.communityPost.create({
      data: {
        eventId: event.id,
        authorAccountId: account.id,
        parentId: parent?.id,
        body: input.body,
        // A reply belongs to its post's topic, so it keeps the default.
        topic: parent ? "GENERAL" : input.topic ?? "GENERAL",
        ...(input.poll ? { pollOptions: { create: input.poll.options.map((text, position) => ({ text, position })) } } : {}),
      },
    });
    const mentioned = (await validMentions(tx, {
      eventId: event.id,
      selfId: account.id,
      photosOn: Boolean(photosOn),
      body: input.body,
      refs: mentionRefs,
    })).slice(0, communityMentionLimit).map((mention) => mention.accountId);
    if (mentioned.length > 0) {
      await tx.communityMention.createMany({ data: mentioned.map((accountId) => ({ postId: post.id, accountId })) });
    }
    // One notification each for this post: being mentioned takes the place of the reply or new post one.
    const told = new Set(await notifyMentioned(tx, { eventId: event.id, actorId: account.id, postId: post.id, accountIds: mentioned, alreadySent: 0 }));
    const participants = await tx.communityParticipation.findMany({
      where: {
        eventId: event.id,
        accountId: { not: account.id },
        notificationPreference: parent
          ? { in: ["REPLIES", "ALL"] }
          : "ALL",
      },
      select: { accountId: true, notificationPreference: true },
    });
    const recipients = participants
      .filter((participant) => (
        participant.notificationPreference === "ALL"
        || (parent && participant.accountId === parent.authorAccountId)
      ))
      .map((participant) => participant.accountId)
      .filter((accountId) => !told.has(accountId));
    if (recipients.length > 0) {
      await tx.communityNotification.createMany({
        data: recipients.map((recipientAccountId) => ({
          eventId: event.id,
          recipientAccountId,
          actorAccountId: account.id,
          postId: post.id,
          kind: (parent ? "REPLY" : "NEW_POST") as CommunityNotificationKind,
        })),
        skipDuplicates: true,
      });
    }
    await tx.auditLog.create({
      data: {
        eventId: event.id,
        action: parent ? "COMMUNITY_REPLY_CREATED" : "COMMUNITY_POST_CREATED",
        entityType: "CommunityPost",
        entityId: post.id,
        correlationId: randomUUID(),
        summary: `${account.displayName} added ${parent ? "a reply" : "a community post"}.`,
        metadata: { attendeeAccountId: account.id, parentId: parent?.id ?? null },
      },
    });
    return post;
  });
  await quietly(() => awardCommunityPoints([
    { accountId: account.id, eventId: event.id, kind: input.parentId ? "FIRST_REPLY" : "FIRST_POST", earnedAt: created.createdAt, sourceId: created.id },
  ]));
  return created;
}

/** The checks a photo shared from the community must pass before anything is stored: the same as for a new post. */
export async function requirePhotoPosting(account: AttendeeIdentity, eventId: string) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  if (!settings.allowNewPosts) throw new CommunityError("COMMUNITY_POSTS_DISABLED", "New posts are currently paused.", 409);
  await requirePostingParticipation(getPrisma(), event.id, account.id, settings.conductVersion);
  return { conductVersion: settings.conductVersion };
}

/** The post for a photo shared from the community, stored with the photo. Its text is the photo's description. */
export async function createPhotoPost(
  tx: Prisma.TransactionClient,
  account: AttendeeIdentity,
  eventId: string,
  input: { photoId: string; body: string; conductVersion: number },
) {
  await requirePostingParticipation(tx, eventId, account.id, input.conductVersion);
  const post = await tx.communityPost.create({
    data: { eventId, authorAccountId: account.id, photoId: input.photoId, body: input.body },
    select: { id: true },
  });
  await tx.auditLog.create({
    data: {
      eventId,
      action: "COMMUNITY_POST_CREATED",
      entityType: "CommunityPost",
      entityId: post.id,
      correlationId: randomUUID(),
      summary: "An attendee added a community post with a photo.",
      metadata: { attendeeAccountId: account.id, parentId: null, photoId: input.photoId },
    },
  });
}

/**
 * On a photo's first approval, while the community is open, its post takes that moment as its place in the feed, and the people who asked to hear
 * about all new posts are told. Nothing was sent while it waited.
 */
export async function publishPhotoPost(tx: Prisma.TransactionClient, eventId: string, photoId: string, now: Date) {
  const post = await tx.communityPost.findFirst({
    where: { eventId, photoId },
    select: {
      id: true,
      status: true,
      authorAccountId: true,
      event: { select: { endsAt: true, communitySettings: true } },
    },
  });
  if (!post) return;
  const settings = settingsRecord(post.event.communitySettings);
  // Approved after closing, it keeps its place from when it was shared, and nobody is told of new activity.
  if (isCommunityClosed(post.event.endsAt, settings, now)) return;
  await tx.communityPost.update({ where: { id: post.id }, data: { createdAt: now } });
  if (post.status !== "PUBLISHED" || !settings.isEnabled) return;
  const recipients = await tx.communityParticipation.findMany({
    where: { eventId, accountId: { not: post.authorAccountId }, notificationPreference: "ALL" },
    select: { accountId: true },
  });
  if (recipients.length === 0) return;
  await tx.communityNotification.createMany({
    data: recipients.map(({ accountId }) => ({
      eventId,
      recipientAccountId: accountId,
      actorAccountId: post.authorAccountId,
      postId: post.id,
      kind: "NEW_POST" as const,
    })),
    skipDuplicates: true,
  });
}

/** A photo that is not approved takes its post, which nobody else ever saw, with it. */
export async function removePhotoPost(tx: Prisma.TransactionClient, photoId: string) {
  await tx.communityPost.deleteMany({ where: { photoId } });
}

/** Photos whose post the event team hid or removed; the community's recent photos leave them out. */
export async function moderatedPhotoIds(eventId: string) {
  const posts = await getPrisma().communityPost.findMany({
    where: { eventId, photoId: { not: null }, status: { not: "PUBLISHED" } },
    select: { photoId: true },
  });
  return new Set(posts.map((post) => post.photoId!));
}

/** Edit only an active post the signed-in attendee authored. */
export async function editCommunityPost(
  account: AttendeeIdentity,
  eventId: string,
  input: { postId: string; body: string; mentionRefs?: string[] },
) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  const photosOn = await readyEventPhotoVisibility(event.id);
  return getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    // One edit of a post at a time, so the mention limits hold.
    await tx.$queryRaw`SELECT "id" FROM "CommunityPost" WHERE "id" = ${input.postId} FOR UPDATE`;
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        authorAccountId: account.id,
        status: "PUBLISHED",
        authorDeletedAt: null,
        // A photo post keeps the description staff checked with its photo.
        photoId: null,
        AND: [sharedThread(photosOn)],
      },
      select: {
        id: true,
        body: true,
        parentId: true,
        parent: { select: { status: true, authorDeletedAt: true, authorAccountId: true } },
        mentionNoticeCount: true,
        _count: { select: { pollOptions: true } },
      },
    });
    if (!post) throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "Only your active community posts can be edited.", 409);
    if (post.body === input.body) return post;
    if (post._count.pollOptions > 0) {
      throw new CommunityError("COMMUNITY_POLL_LOCKED", "A poll's question cannot be changed. You can delete the post and start a new one.", 409);
    }
    await tx.communityPostRevision.create({ data: { postId: post.id, body: post.body } });
    const updated = await tx.communityPost.update({
      where: { id: post.id },
      data: { body: input.body, lastEditedAt: new Date() },
    });
    // Mentions follow the text. Only people not already mentioned here are told.
    const before = await tx.communityMention.findMany({
      where: { postId: post.id },
      select: { accountId: true, ...mentionSelect },
    });
    const picked = (await validMentions(tx, {
      eventId: event.id,
      selfId: account.id,
      photosOn,
      body: input.body,
      refs: input.mentionRefs ?? [],
    })).filter((mention) => !before.some((old) => old.accountId === mention.accountId));
    const written = await writtenAmongMentionable(
      tx,
      visibleAuthoredPost(event.id, photosOn),
      input.body,
      [...before.map((mention) => mention.account.displayName), ...picked.map((mention) => mention.name)],
    );
    // Under a hidden or deleted post, nobody is told.
    const parentShown = !post.parent || (post.parent.status === "PUBLISHED" && !post.parent.authorDeletedAt);
    // A new pick takes the place of an earlier mention with the same name.
    const kept = before.filter((mention) => written.has(mention.account.displayName) && !picked.some((pick) => pick.name === mention.account.displayName));
    const dropped = before.filter((mention) => !kept.includes(mention)).map((mention) => mention.accountId);
    if (dropped.length > 0) {
      await tx.communityMention.deleteMany({ where: { postId: post.id, accountId: { in: dropped } } });
      const unread = { postId: post.id, kind: "MENTION" as const, readAt: null, recipientAccountId: { in: dropped } };
      const takenBack = await tx.communityNotification.findMany({ where: unread, select: { recipientAccountId: true } });
      await tx.communityNotification.deleteMany({ where: unread });
      if (parentShown && takenBack.length > 0) {
        await replaceMentionNotices(tx, {
          eventId: event.id,
          actorId: account.id,
          postId: post.id,
          parentAuthorId: post.parent?.authorAccountId ?? null,
          accountIds: takenBack.map((notice) => notice.recipientAccountId),
        });
      }
    }
    const added = picked.filter((mention) => written.has(mention.name)).slice(0, communityMentionLimit - kept.length).map((mention) => mention.accountId);
    if (added.length > 0) {
      await tx.communityMention.createMany({ data: added.map((accountId) => ({ postId: post.id, accountId })) });
      if (parentShown) {
        await notifyMentioned(tx, { eventId: event.id, actorId: account.id, postId: post.id, accountIds: added, alreadySent: post.mentionNoticeCount });
      }
    }
    await tx.auditLog.create({
      data: {
        eventId: event.id,
        action: post.parentId ? "COMMUNITY_REPLY_EDITED" : "COMMUNITY_POST_EDITED",
        entityType: "CommunityPost",
        entityId: post.id,
        correlationId: randomUUID(),
        summary: `${account.displayName} edited ${post.parentId ? "a community reply" : "a community post"}.`,
        metadata: { attendeeAccountId: account.id },
      },
    });
    return updated;
  });
}

/**
 * Author deletion is a tombstone: it never erases the original text, reports,
 * revisions, or audit evidence available to authorized event staff.
 */
export async function deleteCommunityPost(
  account: AttendeeIdentity,
  eventId: string,
  input: { postId: string },
) {
  const { event } = await keptCommunityAccess(account, eventId);
  const photosOn = await readyEventPhotoVisibility(event.id);
  return getPrisma().$transaction(async (tx) => {
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        authorAccountId: account.id,
        status: "PUBLISHED",
        authorDeletedAt: null,
        // A photo post is deleted with its photo, through the photo's own delete.
        photoId: null,
        AND: [sharedThread(photosOn)],
      },
      select: { id: true, parentId: true },
    });
    if (!post) throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "Only your active community posts can be deleted.", 409);
    const updated = await tx.communityPost.update({
      where: { id: post.id },
      data: { authorDeletedAt: new Date(), pinnedAt: null },
    });
    // The poll, its votes and the mentions go. A reported poll keeps its options, like the text, for staff to review.
    await tx.communityPollVote.deleteMany({ where: { postId: post.id } });
    await tx.communityPollOption.deleteMany({ where: { postId: post.id, post: { is: { reports: { none: {} } } } } });
    await tx.communityMention.deleteMany({ where: { postId: post.id } });
    await tx.auditLog.create({
      data: {
        eventId: event.id,
        action: post.parentId ? "COMMUNITY_REPLY_AUTHOR_DELETED" : "COMMUNITY_POST_AUTHOR_DELETED",
        entityType: "CommunityPost",
        entityId: post.id,
        correlationId: randomUUID(),
        summary: `${account.displayName} deleted ${post.parentId ? "a community reply" : "a community post"}.`,
        metadata: { attendeeAccountId: account.id, tombstone: true },
      },
    });
    return updated;
  });
}

export async function reportCommunityPost(
  account: AttendeeIdentity,
  eventId: string,
  input: { postId: string; reason: CommunityReportReason; detail?: string },
) {
  const { settings } = await keptCommunityAccess(account, eventId);
  if (!settings.isEnabled) {
    throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  }
  const post = await getPrisma().communityPost.findFirst({
    where: { id: input.postId, eventId, status: "PUBLISHED", authorDeletedAt: null, AND: [sharedThread(await readyEventPhotoVisibility(eventId))] },
    select: { id: true },
  });
  if (!post) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That post is no longer available.", 404);
  try {
    return await getPrisma().$transaction(async (tx) => {
      const report = await tx.communityReport.create({
        data: {
          eventId,
          postId: post.id,
          reporterAccountId: account.id,
          reason: input.reason,
          detail: input.detail || null,
        },
      });
      await tx.auditLog.create({
        data: {
          eventId,
          action: "COMMUNITY_POST_REPORTED",
          entityType: "CommunityReport",
          entityId: report.id,
          correlationId: randomUUID(),
          summary: "A community post was reported for staff review.",
          metadata: { attendeeAccountId: account.id, postId: post.id, reason: input.reason },
        },
      });
      return report;
    });
  } catch (error) {
    if (
      typeof error === "object"
      && error
      && "code" in error
      && error.code === "P2002"
    ) {
      throw new CommunityError("COMMUNITY_ALREADY_REPORTED", "You already reported this post.", 409);
    }
    throw error;
  }
}

/**
 * Cast, change or take back (`optionId: null`) this account's one vote. It asks for what an Amen asks for. Returns the
 * poll as the voter now sees it.
 */
export async function setCommunityPollVote(
  account: AttendeeIdentity,
  eventId: string,
  input: { postId: string; optionId: string | null },
) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  const photosOn = await readyEventPhotoVisibility(event.id);
  const poll = await getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    // Held against the author deleting the post, so no vote lands after its votes were removed.
    await tx.$queryRaw`SELECT "id" FROM "CommunityPost" WHERE "id" = ${input.postId} FOR SHARE`;
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        parentId: null,
        status: "PUBLISHED",
        authorDeletedAt: null,
        pollOptions: { some: input.optionId ? { id: input.optionId } : {} },
        AND: [sharedThread(photosOn)],
      },
      select: { id: true, authorAccountId: true },
    });
    if (!post) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That poll is no longer available.", 404);
    if (input.optionId) {
      await tx.communityPollVote.upsert({
        where: { postId_accountId: { postId: post.id, accountId: account.id } },
        create: { postId: post.id, accountId: account.id, optionId: input.optionId },
        update: { optionId: input.optionId },
      });
    } else {
      await tx.communityPollVote.deleteMany({ where: { postId: post.id, accountId: account.id } });
    }
    const options = await tx.communityPollOption.findMany({
      where: { postId: post.id },
      orderBy: { position: "asc" },
      select: { id: true, text: true, votes: { where: { accountId: account.id }, select: { id: true } }, _count: { select: { votes: true } } },
    });
    return pollRecord(options, post.authorAccountId === account.id, false);
  });
  if (input.optionId) {
    await quietly(() => awardCommunityPoints([{ accountId: account.id, eventId: event.id, kind: "FIRST_POLL_VOTE", earnedAt: new Date() }]));
  }
  return poll;
}

/**
 * Add or take back one "Amen". It asks for the same access, open community and current conduct acceptance as posting,
 * and only a visible post (and, for a reply, a visible parent) takes a new one.
 */
export async function setCommunityAmen(
  account: AttendeeIdentity,
  eventId: string,
  input: { postId: string; amen: boolean },
) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  const photosOn = await readyEventPhotoVisibility(event.id);
  await getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        status: "PUBLISHED",
        authorDeletedAt: null,
        OR: [{ parentId: null }, { parent: { is: { status: "PUBLISHED", authorDeletedAt: null } } }],
        AND: [sharedThread(photosOn)],
      },
      select: { id: true },
    });
    if (!post) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That post is no longer available.", 404);
    if (input.amen) {
      await tx.communityReaction.createMany({ data: [{ postId: post.id, accountId: account.id }], skipDuplicates: true });
    } else {
      await tx.communityReaction.deleteMany({ where: { postId: post.id, accountId: account.id } });
    }
  });
}

export async function markCommunityNotificationsRead(account: AttendeeIdentity, eventId: string) {
  await keptCommunityAccess(account, eventId);
  return getPrisma().communityNotification.updateMany({
    where: { eventId, recipientAccountId: account.id, readAt: null, post: { is: sharedThread(await readyEventPhotoVisibility(eventId)) } },
    data: { readAt: new Date() },
  });
}

export async function updateCommunitySettings(
  eventId: string,
  actorUserId: string,
  input: {
    isEnabled: boolean;
    allowNewPosts: boolean;
    allowReplies: boolean;
    conductText: string;
    retentionDays: number;
    closeAfterDays?: number;
  },
) {
  // The route passes the parsed discriminated-union member, which also has an
  // `action` key at runtime even though this narrower structural type does not
  // mention it. Whitelist the persisted fields instead of spreading input into
  // Prisma; otherwise `action` reaches the client as an unknown column.
  const settingsInput = {
    isEnabled: input.isEnabled,
    allowNewPosts: input.allowNewPosts,
    allowReplies: input.allowReplies,
    conductText: input.conductText,
    retentionDays: input.retentionDays,
    // Left as it is when a save does not send it.
    ...(input.closeAfterDays === undefined ? {} : { closeAfterDays: input.closeAfterDays }),
  };
  const existing = await getPrisma().eventCommunitySettings.findUnique({ where: { eventId } });
  // Posts cannot stay open past the day they are deleted.
  // Turning the community off is never held up by the two numbers.
  const closeAfterDays = input.closeAfterDays ?? existing?.closeAfterDays ?? defaultCommunityCloseAfterDays;
  if (input.isEnabled && closeAfterDays > input.retentionDays) {
    throw new CommunityError("COMMUNITY_CLOSES_AFTER_RETENTION", closeAfterRetentionMessage(input.retentionDays));
  }
  const textChanged = settingsInput.conductText.trim() !== (existing?.conductText ?? defaultCommunityConduct).trim();
  // Nobody can accept a new version once the community has closed, so a change would take reading away.
  if (textChanged) {
    const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { endsAt: true } });
    if (event && isCommunityClosed(event.endsAt, { closeAfterDays, retentionDays: input.retentionDays })) {
      throw new CommunityError(
        "COMMUNITY_CONDUCT_LOCKED",
        "The community has closed, so the conduct agreement cannot be changed: nobody could accept the new version. Put the saved text back to save your other changes.",
        409,
      );
    }
  }
  const conductChanged = Boolean(existing) && textChanged;
  return getPrisma().$transaction(async (tx) => {
    const settings = await tx.eventCommunitySettings.upsert({
      where: { eventId },
      create: { eventId, updatedByUserId: actorUserId, ...settingsInput },
      update: {
        ...settingsInput,
        updatedByUserId: actorUserId,
        ...(conductChanged ? { conductVersion: { increment: 1 } } : {}),
      },
    });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "COMMUNITY_SETTINGS_UPDATED",
        entityType: "EventCommunitySettings",
        entityId: settings.id,
        correlationId: randomUUID(),
        summary: `Community ${settings.isEnabled ? "enabled" : "disabled"}; posts ${settings.allowNewPosts ? "open" : "paused"}; replies ${settings.allowReplies ? "open" : "paused"}.`,
        metadata: {
          conductVersion: settings.conductVersion,
          retentionDays: settings.retentionDays,
          closeAfterDays: settings.closeAfterDays,
        },
      },
    });
    return settings;
  });
}

export async function moderateCommunityPost(
  eventId: string,
  actorUserId: string,
  input: { postId: string; status: CommunityPostStatus; note?: string },
) {
  const post = await getPrisma().communityPost.findFirst({
    where: { id: input.postId, eventId },
    select: { id: true, parentId: true, body: true, photoId: true, authorAccountId: true },
  });
  if (!post) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That post does not exist.", 404);
  // A top-level post with neither text nor photo is what a deleted photo leaves; there is nothing to show again.
  if (input.status === "PUBLISHED" && post.parentId === null && post.body === "" && post.photoId === null) {
    throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "The photo for this post was deleted, so it cannot be shown again.", 409);
  }
  await getPrisma().$transaction(async (tx) => {
    // The same condition is part of the write, so a photo deleted a moment ago does not leave an empty post shown.
    const written = await tx.communityPost.updateMany({
      where: {
        id: post.id,
        ...(input.status === "PUBLISHED" ? { OR: [{ parentId: { not: null } }, { body: { not: "" } }, { photoId: { not: null } }] } : {}),
      },
      data: {
        status: input.status,
        moderatedAt: new Date(),
        moderatedByUserId: actorUserId,
        moderationNote: input.note || null,
        ...(input.status === "PUBLISHED" ? {} : { pinnedAt: null }),
      },
    });
    if (written.count === 0) {
      throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "That post changed while you were reviewing it. Reload the page.", 409);
    }
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "COMMUNITY_POST_MODERATED",
        entityType: "CommunityPost",
        entityId: post.id,
        correlationId: randomUUID(),
        summary: `Community post marked ${input.status.toLowerCase()}.`,
        metadata: { note: input.note || null },
      },
    });
  });
  await quietly(() => recheckPostAward({ eventId, accountId: post.authorAccountId, reply: post.parentId !== null, postId: post.id }));
}

/** Pinning is for a visible top-level post; unpinning is always allowed. */
export async function pinCommunityPost(
  eventId: string,
  actorUserId: string,
  input: { postId: string; pinned: boolean },
) {
  const post = await getPrisma().communityPost.findFirst({
    where: { id: input.postId, eventId },
    select: { id: true },
  });
  if (!post) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That post does not exist.", 404);
  return getPrisma().$transaction(async (tx) => {
    // The condition is part of the write, so a post hidden or deleted a moment ago is not pinned.
    const updated = await tx.communityPost.updateMany({
      where: {
        id: post.id,
        ...(input.pinned ? { parentId: null, status: "PUBLISHED" as const, authorDeletedAt: null } : {}),
      },
      data: { pinnedAt: input.pinned ? new Date() : null },
    });
    if (updated.count === 0) {
      throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "Only a visible conversation can be pinned.", 409);
    }
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: input.pinned ? "COMMUNITY_POST_PINNED" : "COMMUNITY_POST_UNPINNED",
        entityType: "CommunityPost",
        entityId: post.id,
        correlationId: randomUUID(),
        summary: `Community post ${input.pinned ? "pinned" : "unpinned"}.`,
      },
    });
  });
}

export async function resolveCommunityReport(
  eventId: string,
  actorUserId: string,
  input: { reportId: string; status: Exclude<CommunityReportStatus, "OPEN">; note?: string },
) {
  const report = await getPrisma().communityReport.findFirst({
    where: { id: input.reportId, eventId },
    select: { id: true },
  });
  if (!report) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That report does not exist.", 404);
  return getPrisma().$transaction(async (tx) => {
    const resolved = await tx.communityReport.update({
      where: { id: report.id },
      data: {
        status: input.status,
        resolutionNote: input.note || null,
        resolvedAt: new Date(),
        resolvedByUserId: actorUserId,
      },
    });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "COMMUNITY_REPORT_RESOLVED",
        entityType: "CommunityReport",
        entityId: report.id,
        correlationId: randomUUID(),
        summary: `Community report marked ${input.status.toLowerCase()}.`,
        metadata: { note: input.note || null },
      },
    });
    return resolved;
  });
}

/**
 * Retention is measured from the event end, not from each post. The existing
 * authenticated sweep invokes this routinely, so no second scheduler or secret
 * is introduced. Cascades remove replies, reports, and notifications together. Each event has its own period, one year
 * unless its staff chose another.
 */
export async function pruneExpiredCommunityContent(now = new Date()) {
  const settings = await getPrisma().eventCommunitySettings.findMany({
    select: { eventId: true, retentionDays: true, event: { select: { endsAt: true } } },
  });
  let removedPosts = 0;
  for (const setting of settings) {
    if (!isCommunityExpired(setting.event.endsAt, setting.retentionDays, now)) continue;
    if ((await getPrisma().communityPost.count({ where: { eventId: setting.eventId } })) === 0) continue;
    // Points outlive the posts, so record what is missing first. If that fails the posts are still deleted: keeping
    // them past their retention period would be worse than a missing point.
    await quietly(() => syncCommunityActivity({ eventId: setting.eventId }), `Could not record community points before pruning event ${setting.eventId}`);
    const result = await getPrisma().communityPost.deleteMany({ where: { eventId: setting.eventId } });
    removedPosts += result.count;
  }
  return { removedPosts };
}
