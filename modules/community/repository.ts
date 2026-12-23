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
  closeAfterRetentionMessage,
  communityClosesAt,
  defaultCommunityCloseAfterDays,
  defaultCommunityConduct,
  isCommunityClosed,
  type CommunityTopic,
} from "@/modules/community/domain";

const activeRegistrationStatuses = ["SUBMITTED", "CONFIRMED"] as const;

export class CommunityError extends Error {
  constructor(
    public readonly code:
      | "COMMUNITY_NOT_FOUND"
      | "COMMUNITY_DISABLED"
      | "COMMUNITY_CLOSED"
      | "COMMUNITY_CLOSES_AFTER_RETENTION"
      | "COMMUNITY_CONDUCT_REQUIRED"
      | "COMMUNITY_POSTS_DISABLED"
      | "COMMUNITY_REPLIES_DISABLED"
      | "COMMUNITY_POST_NOT_FOUND"
      | "COMMUNITY_POST_NOT_EDITABLE"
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
  retentionDays: 30,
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
 * Every attendee write and read goes through this: after the closing date there is nothing to read or change,
 * whatever the other settings say. The staff moderation view does not use it.
 */
async function openCommunityAccess(account: AttendeeIdentity, eventId: string) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  if (isCommunityClosed(event.endsAt, settings.closeAfterDays)) {
    throw new CommunityError("COMMUNITY_CLOSED", "This community has closed.", 409);
  }
  return { event, settings };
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
  isOwn: boolean;
  isReported: boolean;
  authorDeleted: boolean;
  editedAt: string | null;
  replies: CommunityPostRecord[];
};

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
    lastEditedAt: true,
    createdAt: true,
    authorAccountId: true,
    author: { select: { displayName: true } },
    reports: { where: { reporterAccountId: accountId }, select: { id: true } },
    reactions: { where: { accountId }, select: { id: true } },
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

function postRecord(post: ViewerPost, accountId: string): CommunityPostRecord {
  const visible = !post.authorDeletedAt && post.status === "PUBLISHED";
  const visibleBody = post.authorDeletedAt
    ? "This post was deleted by its author."
    : post.status === "PUBLISHED"
    ? post.body
    : post.status === "HIDDEN"
      ? "This post was hidden by the event team."
      : "This post was removed.";
  return {
    id: post.id,
    parentId: post.parentId,
    body: visibleBody,
    status: post.status,
    topic: post.topic,
    pinned: visible && Boolean(post.pinnedAt),
    amenCount: visible ? post._count.reactions : 0,
    hasAmen: visible && post.reactions.length > 0,
    createdAt: post.createdAt.toISOString(),
    authorName: post.author.displayName,
    isOwn: post.authorAccountId === accountId,
    isReported: post.reports.length > 0,
    authorDeleted: Boolean(post.authorDeletedAt),
    editedAt: post.lastEditedAt?.toISOString() ?? null,
    replies: post.replies?.map((reply) => postRecord(reply, accountId)) ?? [],
  };
}

const feedPageSize = 25;

/**
 * Pinned posts lead the first page and are left out of the dated pages, so no post shows twice. The dated pages use
 * the last post's time and id as the cursor, which holds even if that post is pinned in between.
 */
async function loadCommunityFeed(
  eventId: string,
  accountId: string,
  { topic, cursor }: { topic?: CommunityTopic | null; cursor?: string },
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
  const [pinned, dated] = await Promise.all([
    cursor
      ? Promise.resolve([])
      : getPrisma().communityPost.findMany({
          where: { ...scope, pinnedAt: { not: null } },
          orderBy: [{ pinnedAt: "desc" }, { id: "desc" }],
          select,
        }),
    getPrisma().communityPost.findMany({
      where: { ...scope, pinnedAt: null, ...after },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: feedPageSize + 1,
      select,
    }),
  ]);
  return {
    posts: [...pinned, ...dated.slice(0, feedPageSize)].map((post) => postRecord(post, accountId)),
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
  const closed = settings.isEnabled && isCommunityClosed(event.endsAt, settings.closeAfterDays);
  const open = settings.isEnabled && !closed;
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
  });
  const conductAccepted = participation?.acceptedConductVersion === settings.conductVersion;
  const [feed, notifications] = open && conductAccepted
    ? await Promise.all([
        loadCommunityFeed(event.id, account.id, { topic }),
        getPrisma().communityNotification.findMany({
          where: { eventId: event.id, recipientAccountId: account.id },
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
    closesAt: communityClosesAt(event.endsAt, settings.closeAfterDays).toISOString(),
    settings,
    participation: {
      conductAccepted,
      notificationPreference: participation?.notificationPreference ?? "REPLIES",
    },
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
        ? notification.post.body.slice(0, 120)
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
  if (isCommunityClosed(event.endsAt, settings.closeAfterDays)) return { closed: true, unreadCount: 0 };
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
    select: { acceptedConductVersion: true },
  });
  const unreadCount = participation?.acceptedConductVersion === settings.conductVersion
    ? await getPrisma().communityNotification.count({
        where: { eventId: event.id, recipientAccountId: account.id, readAt: null },
      })
    : 0;
  return { closed: false, unreadCount };
}

/** The staff preview's event page card: whether attendee discussion is on and still open. */
export async function getStaffCommunitySummary(eventId: string) {
  const event = await getPrisma().event.findUnique({ where: { id: eventId }, select: { endsAt: true, communitySettings: true } });
  if (!event) return null;
  const settings = settingsRecord(event.communitySettings);
  return { isEnabled: settings.isEnabled, closed: settings.isEnabled && isCommunityClosed(event.endsAt, settings.closeAfterDays) };
}

/** The staff preview shows the first page as an attendee sees it, read only and with no personal state. */
export async function getStaffCommunityPreview(eventId: string, topic?: CommunityTopic | null) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { id: true, name: true, endsAt: true, communitySettings: true },
  });
  if (!event) return null;
  const settings = settingsRecord(event.communitySettings);
  const closed = settings.isEnabled && isCommunityClosed(event.endsAt, settings.closeAfterDays);
  const feed = settings.isEnabled && !closed
    ? await loadCommunityFeed(event.id, "", { topic })
    : { posts: [], nextPostCursor: null };
  return {
    eventId: event.id,
    eventName: event.name,
    closed,
    closesAt: communityClosesAt(event.endsAt, settings.closeAfterDays).toISOString(),
    settings,
    participation: { conductAccepted: true, notificationPreference: "REPLIES" as const },
    posts: feed.posts,
    nextPostCursor: feed.nextPostCursor,
    notifications: [],
  };
}

/** Cursor and topic pages repeat the same event, registration, closing and conduct boundary as the first page. */
export async function getAttendeeCommunityPostPage(
  account: AttendeeIdentity,
  eventId: string,
  cursor?: string,
  topic?: CommunityTopic | null,
) {
  const event = await attendeeEventAccess(account, { id: eventId });
  const settings = settingsRecord(event.communitySettings);
  if (!settings.isEnabled || isCommunityClosed(event.endsAt, settings.closeAfterDays)) {
    return { posts: [], nextPostCursor: null };
  }
  const participation = await getPrisma().communityParticipation.findUnique({
    where: { eventId_accountId: { eventId: event.id, accountId: account.id } },
    select: { acceptedConductVersion: true },
  });
  if (participation?.acceptedConductVersion !== settings.conductVersion) return { posts: [], nextPostCursor: null };
  return loadCommunityFeed(event.id, account.id, { topic, cursor });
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
  if (query === "" || !settings.isEnabled || isCommunityClosed(event.endsAt, settings.closeAfterDays)) return [];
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
    },
  });
  return posts.map((post) => ({
    id: post.id,
    parentId: post.parentId,
    body: post.body,
    topic: post.parent?.topic ?? post.topic,
    createdAt: post.createdAt.toISOString(),
    authorName: post.author.displayName,
    isOwn: post.authorAccountId === account.id,
  }));
}

export async function getStaffCommunity(eventId: string, postCursor?: string) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: {
      id: true,
      slug: true,
      name: true,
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
          moderationNote: true,
          authorDeletedAt: true,
          lastEditedAt: true,
          createdAt: true,
          authorAccountId: true,
          author: { select: { displayName: true, email: true } },
          reports: { where: { status: "OPEN" }, select: { id: true } },
          revisions: { orderBy: { createdAt: "asc" }, select: { body: true, createdAt: true } },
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
    revisions: post.revisions.map((revision) => ({
      body: revision.body,
      createdAt: revision.createdAt.toISOString(),
    })),
  });
  return {
    eventId: event.id,
    eventSlug: event.slug,
    eventName: event.name,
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

export async function createCommunityPost(
  account: AttendeeIdentity,
  eventId: string,
  input: { body: string; parentId?: string | null; topic?: CommunityTopic },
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

  return getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    const parent = input.parentId
      ? await tx.communityPost.findFirst({
          where: { id: input.parentId, eventId: event.id, parentId: null, status: "PUBLISHED", authorDeletedAt: null },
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
      },
    });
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
      .map((participant) => participant.accountId);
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
}

/** Edit only an active post the signed-in attendee authored. */
export async function editCommunityPost(
  account: AttendeeIdentity,
  eventId: string,
  input: { postId: string; body: string },
) {
  const { event, settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  return getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        authorAccountId: account.id,
        status: "PUBLISHED",
        authorDeletedAt: null,
      },
      select: { id: true, body: true, parentId: true },
    });
    if (!post) throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "Only your active community posts can be edited.", 409);
    if (post.body === input.body) return post;
    await tx.communityPostRevision.create({ data: { postId: post.id, body: post.body } });
    const updated = await tx.communityPost.update({
      where: { id: post.id },
      data: { body: input.body, lastEditedAt: new Date() },
    });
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
  const { event } = await openCommunityAccess(account, eventId);
  return getPrisma().$transaction(async (tx) => {
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        authorAccountId: account.id,
        status: "PUBLISHED",
        authorDeletedAt: null,
      },
      select: { id: true, parentId: true },
    });
    if (!post) throw new CommunityError("COMMUNITY_POST_NOT_EDITABLE", "Only your active community posts can be deleted.", 409);
    const updated = await tx.communityPost.update({
      where: { id: post.id },
      data: { authorDeletedAt: new Date(), pinnedAt: null },
    });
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
  const { settings } = await openCommunityAccess(account, eventId);
  if (!settings.isEnabled) {
    throw new CommunityError("COMMUNITY_DISABLED", "The attendee community is not enabled.", 409);
  }
  const post = await getPrisma().communityPost.findFirst({
    where: { id: input.postId, eventId, status: "PUBLISHED", authorDeletedAt: null },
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
  await getPrisma().$transaction(async (tx) => {
    await requirePostingParticipation(tx, event.id, account.id, settings.conductVersion);
    const post = await tx.communityPost.findFirst({
      where: {
        id: input.postId,
        eventId: event.id,
        status: "PUBLISHED",
        authorDeletedAt: null,
        OR: [{ parentId: null }, { parent: { is: { status: "PUBLISHED", authorDeletedAt: null } } }],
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
  await openCommunityAccess(account, eventId);
  return getPrisma().communityNotification.updateMany({
    where: { eventId, recipientAccountId: account.id, readAt: null },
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
  const conductChanged = Boolean(
    existing && existing.conductText !== settingsInput.conductText,
  );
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
    select: { id: true },
  });
  if (!post) throw new CommunityError("COMMUNITY_POST_NOT_FOUND", "That post does not exist.", 404);
  return getPrisma().$transaction(async (tx) => {
    const updated = await tx.communityPost.update({
      where: { id: post.id },
      data: {
        status: input.status,
        moderatedAt: new Date(),
        moderatedByUserId: actorUserId,
        moderationNote: input.note || null,
        ...(input.status === "PUBLISHED" ? {} : { pinnedAt: null }),
      },
    });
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
    return updated;
  });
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
 * is introduced. Cascades remove replies, reports, and notifications together.
 */
export async function pruneExpiredCommunityContent(now = new Date()) {
  const settings = await getPrisma().eventCommunitySettings.findMany({
    select: { eventId: true, retentionDays: true, event: { select: { endsAt: true } } },
  });
  let removedPosts = 0;
  for (const setting of settings) {
    const expiresAt = new Date(
      setting.event.endsAt.getTime() + setting.retentionDays * 24 * 60 * 60 * 1_000,
    );
    if (expiresAt > now) continue;
    const result = await getPrisma().communityPost.deleteMany({ where: { eventId: setting.eventId } });
    removedPosts += result.count;
  }
  return { removedPosts };
}
