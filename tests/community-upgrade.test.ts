import { beforeEach, describe, expect, it, vi } from "vitest";

// The points ledger has its own tests (community-points.test.ts).
vi.mock("@/modules/community/points", () => ({ awardCommunityPoints: vi.fn(), recheckPostAward: vi.fn(), syncCommunityActivity: vi.fn(), quietly: vi.fn(), sharedBadges: vi.fn(async () => new Map()) }));
vi.mock("@/modules/profile-photos/shared-photos", () => ({ sharedPhotoVersions: async () => new Map() }));
vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  event: { findFirst: vi.fn(), findUnique: vi.fn() },
  communityParticipation: { findUnique: vi.fn(), upsert: vi.fn() },
  communityPost: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  eventCommunitySettings: { findUnique: vi.fn(), upsert: vi.fn() },
  communityReaction: { createMany: vi.fn(), deleteMany: vi.fn() },
  communityPollVote: { deleteMany: vi.fn() },
  communityPollOption: { deleteMany: vi.fn() },
  communityMention: { deleteMany: vi.fn() },
  communityNotification: { findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn(), createMany: vi.fn() },
  communityReport: { create: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
// Event photos off here; photo posts are covered in community-photo-posts.test.ts and `npm run test:event-photos`.
vi.mock("@/modules/event-photos/visibility", async (original) => ({
  ...await original<typeof import("@/modules/event-photos/visibility")>(),
  readyEventPhotoVisibility: vi.fn(async () => false),
}));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({
  matchingRegistrationIdsForVerifiedEmail: vi.fn(async () => ["registration-1"]),
}));

import { communityClosesAt, isCommunityClosed, parseCommunityTopic, staffCommunityActionSchema } from "@/modules/community/domain";
import {
  acceptCommunityConduct,
  createCommunityPost,
  deleteCommunityPost,
  editCommunityPost,
  getAttendeeCommunity,
  getAttendeeCommunityPostPage,
  getAttendeeCommunitySummary,
  markCommunityNotificationsRead,
  publishPhotoPost,
  moderateCommunityPost,
  pinCommunityPost,
  reportCommunityPost,
  requirePhotoPosting,
  searchAttendeeCommunityPosts,
  setCommunityAmen,
  updateCommunityNotifications,
  updateCommunitySettings,
} from "@/modules/community/repository";

const account = { id: "account-1", verifiedEmail: "person@example.test", displayName: "Synthetic Person" };
const settings = {
  isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1,
  conductText: "Be kind.", retentionDays: 90, closeAfterDays: 30,
};
const event = { id: "event-1", slug: "retreat", name: "Retreat", endsAt: new Date("2026-10-11T17:00:00Z"), communitySettings: settings };

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id, parentId: null, body: `Body ${id}`, status: "PUBLISHED", topic: "GENERAL", pinnedAt: null,
    authorDeletedAt: null, lastEditedAt: null, createdAt: new Date("2026-10-10T12:00:00Z"), authorAccountId: "account-2",
    author: { displayName: "Other Person" }, reports: [], reactions: [], _count: { reactions: 0 }, mentions: [], pollOptions: [], replies: [], ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T12:00:00Z"));
  db.event.findFirst.mockResolvedValue(event);
  db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 1, notificationPreference: "REPLIES" });
  db.communityPost.findMany.mockResolvedValue([]);
  db.communityPost.create.mockResolvedValue({ id: "post-new" });
  db.communityNotification.findMany.mockResolvedValue([]);
  db.communityPost.updateMany.mockResolvedValue({ count: 1 });
  db.communityParticipation.findUnique.mockClear();
  db.$transaction.mockImplementation(async (run) => run({
    ...db,
    communityParticipation: { ...db.communityParticipation, findMany: vi.fn(async () => []) },
  }));
});

describe("closing period", () => {
  it("counts whole days from the event end", () => {
    const end = new Date("2026-10-11T17:00:00Z");
    const period = { closeAfterDays: 30, retentionDays: 90 };
    expect(communityClosesAt(end, period).toISOString()).toBe("2026-11-10T17:00:00.000Z");
    expect(isCommunityClosed(end, period, new Date("2026-11-10T16:59:59Z"))).toBe(false);
    expect(isCommunityClosed(end, period, new Date("2026-11-10T17:00:00Z"))).toBe(true);
    // Never open past the day posts are deleted.
    expect(communityClosesAt(end, { closeAfterDays: 90, retentionDays: 7 }).toISOString()).toBe("2026-10-18T17:00:00.000Z");
  });

  // The event ends October 11: closed from November 10, posts deleted January 9 (90 days).
  const closedDay = new Date("2026-12-01T00:00:00Z");
  const deletedDay = new Date("2027-02-01T00:00:00Z");

  it("still reads the feed, pages, search and unread count once closed", async () => {
    vi.setSystemTime(closedDay);
    db.communityPost.findMany.mockResolvedValue([row("post-1")]);
    db.communityNotification.count.mockResolvedValue(2);
    const view = await getAttendeeCommunity(account, "retreat", "RIDES");
    expect(view).toMatchObject({ closed: true, expired: false, deletesAt: "2027-01-09T17:00:00.000Z" });
    expect(view!.posts.map((post) => post.id)).toContain("post-1");
    expect(db.communityNotification.findMany).toHaveBeenCalled();
    expect((await getAttendeeCommunityPostPage(account, "event-1")).posts.length).toBeGreaterThan(0);
    expect(await searchAttendeeCommunityPosts(account, "event-1", "ride")).toHaveLength(1);
    expect(await getAttendeeCommunitySummary(account, "retreat")).toEqual({ closed: true, unreadCount: 2, readableUntil: "2027-01-09T17:00:00.000Z" });
  });

  it("reads nothing once closed for someone who had not accepted the agreement, or with the community off", async () => {
    vi.setSystemTime(closedDay);
    db.communityParticipation.findUnique.mockResolvedValue(null);
    expect(await getAttendeeCommunity(account, "retreat")).toMatchObject({ closed: true, posts: [], notifications: [] });
    expect(await getAttendeeCommunityPostPage(account, "event-1")).toEqual({ posts: [], nextPostCursor: null });
    expect(await searchAttendeeCommunityPosts(account, "event-1", "ride")).toEqual([]);
    expect(await getAttendeeCommunitySummary(account, "retreat")).toEqual({ closed: true, unreadCount: 0, readableUntil: null });
    db.event.findFirst.mockResolvedValue({ ...event, communitySettings: { ...settings, isEnabled: false } });
    db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 1 });
    expect(await searchAttendeeCommunityPosts(account, "event-1", "ride")).toEqual([]);
    expect(db.communityPost.findMany).not.toHaveBeenCalled();
  });

  it("gives attendees nothing to read once the posts are due for deletion", async () => {
    vi.setSystemTime(deletedDay);
    expect(await getAttendeeCommunity(account, "retreat")).toMatchObject({ closed: true, expired: true, posts: [], notifications: [], nextPostCursor: null });
    expect(await getAttendeeCommunityPostPage(account, "event-1")).toEqual({ posts: [], nextPostCursor: null });
    expect(await searchAttendeeCommunityPosts(account, "event-1", "ride")).toEqual([]);
    expect(await getAttendeeCommunitySummary(account, "retreat")).toEqual({ closed: true, unreadCount: 0, readableUntil: null });
    expect(db.communityPost.findMany).not.toHaveBeenCalled();
    expect(db.communityNotification.findMany).not.toHaveBeenCalled();
  });

  const adding = [
    ["accept conduct", () => acceptCommunityConduct(account, "event-1")],
    ["notification choice", () => updateCommunityNotifications(account, "event-1", "ALL")],
    ["post", () => createCommunityPost(account, "event-1", { body: "Hello" })],
    ["reply", () => createCommunityPost(account, "event-1", { body: "Hello", parentId: "post-1" })],
    ["edit", () => editCommunityPost(account, "event-1", { postId: "post-1", body: "Hello" })],
    ["amen", () => setCommunityAmen(account, "event-1", { postId: "post-1", amen: true })],
    ["share a photo", () => requirePhotoPosting(account, "event-1")],
  ] as const;
  const kept = [
    ["delete", () => deleteCommunityPost(account, "event-1", { postId: "post-1" })],
    ["report", () => reportCommunityPost(account, "event-1", { postId: "post-1", reason: "SPAM" })],
    ["mark read", () => markCommunityNotificationsRead(account, "event-1")],
  ] as const;

  async function expectRefused(run: () => Promise<unknown>) {
    await expect(run()).rejects.toMatchObject({ code: "COMMUNITY_CLOSED" });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.communityParticipation.upsert).not.toHaveBeenCalled();
    expect(db.communityNotification.updateMany).not.toHaveBeenCalled();
  }

  it.each(adding)("refuses to %s once closed", async (_name, run) => {
    vi.setSystemTime(closedDay);
    await expectRefused(run);
  });

  it.each(kept)("still lets someone %s once closed", async (_name, run) => {
    vi.setSystemTime(closedDay);
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1", parentId: null });
    db.communityPost.update.mockResolvedValue({ id: "post-1" });
    db.communityReport.create.mockResolvedValue({ id: "report-1" });
    db.communityNotification.updateMany.mockResolvedValue({ count: 1 });
    await expect(run()).resolves.not.toThrow();
  });

  it.each([...adding, ...kept])("refuses to %s once the posts are due for deletion", async (_name, run) => {
    vi.setSystemTime(deletedDay);
    await expectRefused(run);
  });

  it.each(adding)("refuses to %s past the deletion date even when the closing setting is later", async (_name, run) => {
    db.event.findFirst.mockResolvedValue({ ...event, communitySettings: { ...settings, closeAfterDays: 90, retentionDays: 7 } });
    await expectRefused(run);
  });

  it("needs a closing period of at least a day", () => {
    const base = { action: "UPDATE_SETTINGS", isEnabled: true, allowNewPosts: true, allowReplies: true, conductText: "x".repeat(40), retentionDays: 30 };
    expect(staffCommunityActionSchema.safeParse({ ...base, closeAfterDays: 0 }).success).toBe(false);
    expect(staffCommunityActionSchema.safeParse({ ...base, closeAfterDays: 30 }).success).toBe(true);
  });
});

describe("a photo approved after closing", () => {
  const run = async (now: string) => {
    const tx = {
      communityPost: { findFirst: vi.fn(async () => ({ id: "post-1", status: "PUBLISHED", authorAccountId: "account-2", event })), update: vi.fn() },
      communityParticipation: { findMany: vi.fn(async () => [{ accountId: "account-1" }]) },
      communityNotification: { createMany: vi.fn() },
    };
    await publishPhotoPost(tx as never, "event-1", "photo-1", new Date(now));
    return tx;
  };

  it("keeps the time it was shared and tells nobody", async () => {
    const tx = await run("2026-12-01T00:00:00Z");
    expect(tx.communityPost.update).not.toHaveBeenCalled();
    expect(tx.communityNotification.createMany).not.toHaveBeenCalled();
  });

  it("takes its place and notifies while open", async () => {
    const tx = await run("2026-10-20T00:00:00Z");
    expect(tx.communityPost.update).toHaveBeenCalledWith({ where: { id: "post-1" }, data: { createdAt: new Date("2026-10-20T00:00:00Z") } });
    expect(tx.communityNotification.createMany).toHaveBeenCalled();
  });
});

describe("closing and deletion", () => {
  const save = { isEnabled: true, allowNewPosts: true, allowReplies: true, conductText: "A new text. ".repeat(5), retentionDays: 90, closeAfterDays: 30 };

  it("will not change the conduct text once closed", async () => {
    vi.setSystemTime(new Date("2026-12-01T00:00:00Z"));
    db.eventCommunitySettings.findUnique.mockResolvedValue(settings);
    db.event.findUnique.mockResolvedValue(event);
    await expect(updateCommunitySettings("event-1", "staff-1", save)).rejects.toMatchObject({ code: "COMMUNITY_CONDUCT_LOCKED" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it.each([
    ["the text is unchanged", "2026-12-01T00:00:00Z", { ...save, conductText: settings.conductText }],
    ["the same save reopens the community", "2026-12-01T00:00:00Z", { ...save, closeAfterDays: 90 }],
    ["the community is still open", "2026-10-20T00:00:00Z", save],
  ])("saves when %s", async (_label, now, input) => {
    vi.setSystemTime(new Date(now));
    db.eventCommunitySettings.findUnique.mockResolvedValue(settings);
    db.event.findUnique.mockResolvedValue(event);
    db.eventCommunitySettings.upsert.mockResolvedValue({ id: "s", ...settings });
    await updateCommunitySettings("event-1", "staff-1", input);
    expect(db.$transaction).toHaveBeenCalled();
  });

  it("will not keep the community open past the day posts are deleted", async () => {
    await expect(updateCommunitySettings("event-1", "staff-1", {
      isEnabled: true, allowNewPosts: true, allowReplies: true, conductText: "x".repeat(40), retentionDays: 7, closeAfterDays: 30,
    })).rejects.toMatchObject({ code: "COMMUNITY_CLOSES_AFTER_RETENTION" });
    expect(db.$transaction).not.toHaveBeenCalled();
  });
});

describe("topics and pinned posts", () => {
  it("reads a topic from the address and ignores anything else", () => {
    expect(parseCommunityTopic("rides")).toBe("RIDES");
    expect(parseCommunityTopic("everything")).toBeNull();
    expect(parseCommunityTopic(null)).toBeNull();
  });

  it("saves the chosen topic on a post and leaves replies at the default", async () => {
    await createCommunityPost(account, "event-1", { body: "Need a ride", topic: "RIDES" });
    expect(db.communityPost.create.mock.calls[0]![0].data).toMatchObject({ topic: "RIDES" });
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1", authorAccountId: "account-2" });
    await createCommunityPost(account, "event-1", { body: "I can help", parentId: "post-1", topic: "PRAYER" });
    expect(db.communityPost.create.mock.calls[1]![0].data).toMatchObject({ topic: "GENERAL" });
  });

  it("filters in the query and shows pinned posts once, first", async () => {
    db.communityPost.findMany
      .mockResolvedValueOnce([row("pinned", { pinnedAt: new Date("2026-10-11T00:00:00Z") })])
      .mockResolvedValueOnce(Array.from({ length: 26 }, (_, index) => row(`dated-${index}`)));
    const page = await getAttendeeCommunityPostPage(account, "event-1", undefined, "PRAYER");
    const [pinnedQuery, datedQuery] = db.communityPost.findMany.mock.calls.map((call) => call[0]);
    expect(pinnedQuery.where).toMatchObject({ topic: "PRAYER", pinnedAt: { not: null } });
    expect(datedQuery.where).toMatchObject({ topic: "PRAYER", pinnedAt: null });
    expect(page.posts.map((post) => post.id).slice(0, 2)).toEqual(["pinned", "dated-0"]);
    expect(page.posts).toHaveLength(26);
    expect(page.nextPostCursor).toBe("dated-24");
  });

  it("leaves pinned posts out of later pages and continues after the cursor post", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "dated-24", createdAt: new Date("2026-10-10T12:00:00Z") });
    await getAttendeeCommunityPostPage(account, "event-1", "dated-24");
    expect(db.communityPost.findMany).toHaveBeenCalledTimes(1);
    expect(db.communityPost.findMany.mock.calls[0]![0].where).toMatchObject({
      pinnedAt: null,
      OR: [{ createdAt: { lt: new Date("2026-10-10T12:00:00Z") } }, { createdAt: new Date("2026-10-10T12:00:00Z"), id: { lt: "dated-24" } }],
    });
  });

  it("pins a visible conversation and audits it", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1", parentId: null, status: "PUBLISHED", authorDeletedAt: null });
    await pinCommunityPost("event-1", "staff-1", { postId: "post-1", pinned: true });
    const write = db.communityPost.updateMany.mock.calls[0]![0];
    expect(write.where).toEqual({ id: "post-1", parentId: null, status: "PUBLISHED", authorDeletedAt: null });
    expect(write.data.pinnedAt).toBeInstanceOf(Date);
    expect(db.auditLog.create.mock.calls[0]![0].data).toMatchObject({ action: "COMMUNITY_POST_PINNED", actorUserId: "staff-1" });
  });

  it("refuses with a conflict, and no audit row, when the post is no longer a visible conversation", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1" });
    db.communityPost.updateMany.mockResolvedValue({ count: 0 });
    await expect(pinCommunityPost("event-1", "staff-1", { postId: "post-1", pinned: true })).rejects.toMatchObject({ code: "COMMUNITY_POST_NOT_EDITABLE", status: 409 });
    expect(db.auditLog.create).not.toHaveBeenCalled();
  });

  it("unpins a post that staff hide", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1" });
    await moderateCommunityPost("event-1", "staff-1", { postId: "post-1", status: "HIDDEN" });
    expect(db.communityPost.updateMany.mock.calls[0]![0].data).toMatchObject({ pinnedAt: null });
  });
});

describe("Amen", () => {
  it("adds once and takes back, on a visible post with a visible parent", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1" });
    await setCommunityAmen(account, "event-1", { postId: "post-1", amen: true });
    expect(db.communityReaction.createMany).toHaveBeenCalledWith({ data: [{ postId: "post-1", accountId: "account-1" }], skipDuplicates: true });
    expect(db.communityPost.findFirst.mock.calls[0]![0].where).toMatchObject({ eventId: "event-1", status: "PUBLISHED", authorDeletedAt: null });
    await setCommunityAmen(account, "event-1", { postId: "post-1", amen: false });
    expect(db.communityReaction.deleteMany).toHaveBeenCalledWith({ where: { postId: "post-1", accountId: "account-1" } });
  });

  it("needs the current conduct agreement", async () => {
    db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 0 });
    await expect(setCommunityAmen(account, "event-1", { postId: "post-1", amen: true })).rejects.toMatchObject({ code: "COMMUNITY_CONDUCT_REQUIRED" });
    expect(db.communityReaction.createMany).not.toHaveBeenCalled();
  });

  it("is refused on a hidden, removed or deleted post", async () => {
    db.communityPost.findFirst.mockResolvedValue(null);
    await expect(setCommunityAmen(account, "event-1", { postId: "post-1", amen: true })).rejects.toMatchObject({ code: "COMMUNITY_POST_NOT_FOUND" });
  });

  it("shows no count on a post that is no longer visible", async () => {
    db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row("h", { status: "HIDDEN", _count: { reactions: 4 }, reactions: [{ id: "x" }] })]);
    const page = await getAttendeeCommunityPostPage(account, "event-1");
    expect(page.posts[0]).toMatchObject({ amenCount: 0, hasAmen: false });
  });
});
