import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/profile-photos/shared-photos", () => ({ sharedPhotoVersions: async () => new Map() }));
vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  event: { findFirst: vi.fn() },
  communityParticipation: { findUnique: vi.fn() },
  communityPost: { findMany: vi.fn(), findFirst: vi.fn() },
}));
const photos = vi.hoisted(() => ({ on: vi.fn(async () => true) }));

vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({
  matchingRegistrationIdsForVerifiedEmail: vi.fn(async () => ["registration-1"]),
}));
vi.mock("@/modules/event-photos/visibility", async (original) => ({
  ...await original<typeof import("@/modules/event-photos/visibility")>(),
  readyEventPhotoVisibility: photos.on,
}));

import { getAttendeeCommunityPostPage, searchAttendeeCommunityPosts } from "@/modules/community/repository";
import { visibleToAttendees } from "@/modules/event-photos/visibility";

const account = { id: "account-1", verifiedEmail: "person@example.test", displayName: "Synthetic Person" };

function row(state: Partial<{ status: string; recheckRequiredAt: Date | null; takedowns: unknown[] }>, authorAccountId = "account-1") {
  return {
    id: "post-1", parentId: null, body: "Sunset", status: "PUBLISHED", topic: "GENERAL", pinnedAt: null,
    authorDeletedAt: null, lastEditedAt: null, createdAt: new Date("2026-10-10T12:00:00Z"), authorAccountId,
    author: { displayName: "Synthetic Person" }, reports: [], reactions: [{ id: "a" }], _count: { reactions: 3 }, mentions: [], pollOptions: [],
    photo: { id: "photo-1", status: "APPROVED", recheckRequiredAt: null, takedowns: [], ...state },
    replies: [{
      id: "reply-1", parentId: "post-1", body: "Lovely", status: "PUBLISHED", topic: "GENERAL", pinnedAt: null,
      authorDeletedAt: null, lastEditedAt: null, createdAt: new Date("2026-10-10T13:00:00Z"), authorAccountId: "account-2",
      author: { displayName: "Other Person" }, reports: [], reactions: [], _count: { reactions: 0 }, mentions: [], pollOptions: [], photo: null,
    }],
  };
}

async function load(state: Parameters<typeof row>[0]) {
  db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row(state)]);
  return (await getAttendeeCommunityPostPage(account, "event-1")).posts[0]!;
}

const listedWhere = () => db.communityPost.findMany.mock.calls[1]![0].where.AND[0];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T12:00:00Z"));
  photos.on.mockResolvedValue(true);
  db.event.findFirst.mockResolvedValue({
    id: "event-1", endsAt: new Date("2026-10-11T17:00:00Z"),
    communitySettings: { isEnabled: true, conductVersion: 1, closeAfterDays: 30 },
  });
  db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 1 });
  db.communityPost.findMany.mockResolvedValue([]);
});

describe("community posts with a photo", () => {
  it.each([
    ["WAITING", { status: "PENDING" }],
    ["HIDDEN", { recheckRequiredAt: new Date("2026-10-12T00:00:00Z") }],
    ["HIDDEN", { takedowns: [{ id: "t" }] }],
  ] as const)("marks the author's %s post and leaves off Amen and replies", async (expected, state) => {
    const post = await load(state as Parameters<typeof row>[0]);
    expect(post).toMatchObject({ photo: { id: "photo-1", state: expected }, amenCount: 0, hasAmen: false, replies: [] });
  });

  it("shows Amen and replies once the photo is shared", async () => {
    const post = await load({});
    expect(post).toMatchObject({ photo: { id: "photo-1", state: "SHARED" }, amenCount: 3, hasAmen: true });
    expect(post.replies).toHaveLength(1);
  });

  it("lists only shared photo posts, plus the viewer's own that are not refused", async () => {
    await load({});
    expect(listedWhere()).toEqual({
      OR: [
        { OR: [{ photoId: null }, { photo: { is: visibleToAttendees } }] },
        { authorAccountId: "account-1", photo: { is: { status: { not: "REJECTED" }, removalRequiredAt: null } } },
      ],
    });
  });

  it("lists no photo post at all with event photos off", async () => {
    photos.on.mockResolvedValue(false);
    await load({});
    expect(listedWhere()).toEqual({ OR: [{ photoId: null }] });
  });

  it("searches without the author exception, for posts and for replies under them", async () => {
    await searchAttendeeCommunityPosts(account, "event-1", "sunset");
    const shared = { OR: [{ photoId: null }, { photo: { is: visibleToAttendees } }] };
    expect(db.communityPost.findMany.mock.calls[0]![0].where.AND).toEqual([
      { AND: [shared, { OR: [{ parentId: null }, { parent: { is: shared } }] }] },
    ]);
  });
});
