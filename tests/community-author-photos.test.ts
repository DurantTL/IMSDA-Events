import { beforeEach, describe, expect, it, vi } from "vitest";

/** Author photos in the community: only on posts the viewer reads, keyed by a post, never an account. */
const mocks = vi.hoisted(() => ({
  versions: vi.fn(),
  db: {
    event: { findFirst: vi.fn() },
    communityParticipation: { findUnique: vi.fn() },
    communityPost: { findMany: vi.fn(), findFirst: vi.fn() },
    communityNotification: { findMany: vi.fn() },
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/modules/profile-photos/shared-photos", () => ({ sharedPhotoVersions: mocks.versions }));
vi.mock("@/modules/event-photos/visibility", async (original) => ({
  ...await original<typeof import("@/modules/event-photos/visibility")>(),
  readyEventPhotoVisibility: vi.fn(async () => false),
}));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({
  matchingRegistrationIdsForVerifiedEmail: vi.fn(async () => ["registration-1"]),
}));

import { getAttendeeCommunity, getCommunityPhotoAuthor, searchAttendeeCommunityPosts } from "@/modules/community/repository";

const account = { id: "account-1", verifiedEmail: "person@example.test", displayName: "Synthetic Person" };
const settings = { isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1, conductText: "Be kind.", retentionDays: 90, closeAfterDays: 30 };
const event = { id: "event-1", slug: "retreat", name: "Retreat", endsAt: new Date("2030-10-11T17:00:00Z"), communitySettings: settings };
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, parentId: null, body: `Body ${id}`, status: "PUBLISHED", topic: "GENERAL", pinnedAt: null, authorDeletedAt: null, lastEditedAt: null,
  createdAt: new Date("2030-10-10T12:00:00Z"), authorAccountId: "account-2", author: { displayName: "Other Person" },
  reports: [], reactions: [], _count: { reactions: 0 }, mentions: [], pollOptions: [], replies: [], ...over,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.event.findFirst.mockResolvedValue(event);
  mocks.db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 1 });
  mocks.db.communityNotification.findMany.mockResolvedValue([]);
  mocks.db.communityPost.findFirst.mockResolvedValue({ authorAccountId: "account-2" });
  mocks.versions.mockResolvedValue(new Map([["account-2", 7]]));
});

describe("community author photos", () => {
  it("gives each sharing author one address, on visible posts only", async () => {
    mocks.db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([
      row("post-1", { replies: [row("reply-1", { parentId: "post-1" }), row("reply-2", { parentId: "post-1", authorAccountId: "account-3" })] }),
      row("post-2"),
      row("post-3", { status: "REMOVED" }),
      row("post-4", { authorDeletedAt: new Date() }),
    ]);
    const posts = (await getAttendeeCommunity(account, "retreat"))!.posts;
    const url = "/api/attendee/events/event-1/community/posts/post-1/author-photo?v=7";
    expect(posts.map((post) => post.authorPhoto)).toEqual([url, url, null, null]);
    expect(posts[0]!.replies.map((reply) => reply.authorPhoto)).toEqual([url, null]);
    expect(JSON.stringify(posts)).not.toContain("account-2");
  });

  it("puts the same address on search results", async () => {
    mocks.db.communityPost.findMany.mockResolvedValue([row("post-9")]);
    const [result] = await searchAttendeeCommunityPosts(account, "event-1", "body");
    expect(result!.authorPhoto).toBe("/api/attendee/events/event-1/community/posts/post-9/author-photo?v=7");
  });

  it("names the author only for a post this viewer can read", async () => {
    expect(await getCommunityPhotoAuthor(account, "event-1", "post-1")).toBe("account-2");
    expect(mocks.db.communityPost.findFirst.mock.calls[0]![0].where).toMatchObject({ id: "post-1", eventId: "event-1", status: "PUBLISHED", authorDeletedAt: null });
    mocks.db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 0 });
    expect(await getCommunityPhotoAuthor(account, "event-1", "post-1")).toBeNull();
    mocks.db.event.findFirst.mockResolvedValue({ ...event, communitySettings: { ...settings, isEnabled: false } });
    expect(await getCommunityPhotoAuthor(account, "event-1", "post-1")).toBeNull();
    mocks.db.event.findFirst.mockResolvedValue(null);
    await expect(getCommunityPhotoAuthor(account, "event-1", "post-1")).rejects.toMatchObject({ code: "COMMUNITY_NOT_FOUND" });
  });
});
