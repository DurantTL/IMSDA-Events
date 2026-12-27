import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  event: { findFirst: vi.fn() },
  communityParticipation: { findUnique: vi.fn(), findMany: vi.fn() },
  communityPost: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  communityPostRevision: { create: vi.fn() },
  communityPollVote: { upsert: vi.fn(), deleteMany: vi.fn() },
  communityPollOption: { findMany: vi.fn(), deleteMany: vi.fn() },
  communityMention: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
  communityNotification: { createMany: vi.fn(), findMany: vi.fn() },
  attendeeAccount: { findMany: vi.fn() },
  auditLog: { create: vi.fn() },
  $queryRaw: vi.fn(),
  $transaction: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/event-photos/visibility", async (original) => ({
  ...await original<typeof import("@/modules/event-photos/visibility")>(),
  readyEventPhotoVisibility: vi.fn(async () => false),
}));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({
  matchingRegistrationIdsForVerifiedEmail: vi.fn(async () => ["registration-1"]),
}));

import { attendeeCommunityActionSchema, splitMentions, textMentions } from "@/modules/community/domain";
import {
  createCommunityPost,
  deleteCommunityPost,
  editCommunityPost,
  getAttendeeCommunityPostPage,
  getCommunityMentionSuggestions,
  setCommunityPollVote,
} from "@/modules/community/repository";

const account = { id: "account-1", verifiedEmail: "person@example.test", displayName: "Synthetic Person" };
const settings = { isEnabled: true, allowNewPosts: true, allowReplies: true, conductVersion: 1, conductText: "Be kind.", retentionDays: 90, closeAfterDays: 30 };
const event = { id: "event-1", slug: "retreat", name: "Retreat", endsAt: new Date("2026-10-11T17:00:00Z"), communitySettings: settings };
const closedDay = new Date("2026-12-01T00:00:00Z");

const person = (id: string, displayName: string) => ({ id, displayName });
const options = (mine: string | null = null) => [["o1", "Morning", 3], ["o2", "Evening", 1]].map(([id, text, votes]) => ({
  id, text, votes: mine === id ? [{ id: "vote-1" }] : [], _count: { votes },
}));

function row(over: Record<string, unknown> = {}) {
  return {
    id: "poll-1", parentId: null, body: "Which time?", status: "PUBLISHED", topic: "GENERAL", pinnedAt: null,
    authorDeletedAt: null, lastEditedAt: null, createdAt: new Date("2026-10-10T12:00:00Z"), authorAccountId: "account-2",
    author: { displayName: "Other Person" }, reports: [], reactions: [], _count: { reactions: 0 }, mentions: [], pollOptions: options(), replies: [], ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-20T12:00:00Z"));
  db.event.findFirst.mockResolvedValue(event);
  db.communityParticipation.findUnique.mockResolvedValue({ acceptedConductVersion: 1 });
  db.communityParticipation.findMany.mockResolvedValue([]);
  db.communityPost.findMany.mockResolvedValue([]);
  db.communityPost.create.mockResolvedValue({ id: "post-new" });
  db.communityPost.findFirst.mockResolvedValue({ id: "poll-1", authorAccountId: "account-2" });
  db.communityPollOption.findMany.mockResolvedValue(options("o1"));
  db.communityMention.findMany.mockResolvedValue([]);
  db.attendeeAccount.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (run) => run(db));
});

describe("poll and mention input", () => {
  const post = (poll: unknown) => attendeeCommunityActionSchema.safeParse({ action: "CREATE_POST", body: "Which time?", poll }).success;

  it("takes two to five different options of up to 80 characters", () => {
    expect(post({ options: ["a", "b"] })).toBe(true);
    expect(post({ options: ["a", "b", "c", "d", "e"] })).toBe(true);
    expect(post({ options: ["a"] })).toBe(false);
    expect(post({ options: ["a", "b", "c", "d", "e", "f"] })).toBe(false);
    expect(post({ options: ["a", " "] })).toBe(false);
    expect(post({ options: ["a", "A"] })).toBe(false);
    expect(post({ options: ["a", "x".repeat(81)] })).toBe(false);
  });

  it("finds a mention only as a whole name after @", () => {
    expect(textMentions("Hi @Ann Lee!", "Ann Lee")).toBe(true);
    expect(textMentions("Hi @Annabel", "Ann")).toBe(false);
    expect(textMentions("mail@Ann.example", "Ann")).toBe(false);
    expect(textMentions("Hi Ann", "Ann")).toBe(false);
    expect(splitMentions("Ask @Ann Lee now", ["Ann", "Ann Lee"])).toEqual([
      { text: "Ask ", mention: false }, { text: "@Ann Lee", mention: true }, { text: " now", mention: false },
    ]);
  });
});

describe("polls", () => {
  it("hides results until the viewer votes, and never says who voted", async () => {
    db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row()]);
    const hidden = (await getAttendeeCommunityPostPage(account, "event-1")).posts[0]!;
    expect(hidden.poll).toEqual({ options: [{ id: "o1", text: "Morning", votes: null }, { id: "o2", text: "Evening", votes: null }], totalVotes: null, myOptionId: null });
    const query = db.communityPost.findMany.mock.calls[1]![0].select.pollOptions.select;
    expect(query.votes.where).toEqual({ accountId: "account-1" });
  });

  it.each([
    ["after voting", { pollOptions: options("o2") }, "o2", null],
    ["to the author", { authorAccountId: "account-1" }, null, null],
    ["to everyone once read-only", {}, null, closedDay],
  ])("shows results %s", async (_label, over, mine, now) => {
    if (now) vi.setSystemTime(now);
    db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row(over)]);
    const post = (await getAttendeeCommunityPostPage(account, "event-1")).posts[0]!;
    expect(post.poll).toMatchObject({ totalVotes: 4, myOptionId: mine });
    expect(post.poll!.options.map((option) => option.votes)).toEqual([3, 1]);
  });

  it("goes with a hidden or deleted post", async () => {
    db.communityPost.findMany.mockResolvedValueOnce([row({ status: "HIDDEN" }), row({ id: "p2", authorDeletedAt: new Date() })]);
    expect((await getAttendeeCommunityPostPage(account, "event-1")).posts.map((post) => post.poll)).toEqual([null, null]);
  });

  it("creates options only on a top-level post", async () => {
    await createCommunityPost(account, "event-1", { body: "Which time?", poll: { options: ["a", "b"] } });
    expect(db.communityPost.create.mock.calls[0]![0].data.pollOptions).toEqual({ create: [{ text: "a", position: 0 }, { text: "b", position: 1 }] });
    await expect(createCommunityPost(account, "event-1", { body: "Which?", parentId: "post-1", poll: { options: ["a", "b"] } }))
      .rejects.toMatchObject({ code: "COMMUNITY_POLL_NOT_ALLOWED" });
  });

  it("keeps one vote per account on a visible top-level poll of this event", async () => {
    await setCommunityPollVote(account, "event-1", { postId: "poll-1", optionId: "o1" });
    expect(db.communityPost.findFirst.mock.calls[0]![0].where).toMatchObject({
      eventId: "event-1", parentId: null, status: "PUBLISHED", authorDeletedAt: null, pollOptions: { some: { id: "o1" } },
    });
    expect(db.communityPollVote.upsert).toHaveBeenCalledWith({
      where: { postId_accountId: { postId: "poll-1", accountId: "account-1" } },
      create: { postId: "poll-1", accountId: "account-1", optionId: "o1" },
      update: { optionId: "o1" },
    });
    await setCommunityPollVote(account, "event-1", { postId: "poll-1", optionId: null });
    expect(db.communityPollVote.deleteMany).toHaveBeenCalledWith({ where: { postId: "poll-1", accountId: "account-1" } });
  });

  it.each([
    ["closed", () => vi.setSystemTime(closedDay), "COMMUNITY_CLOSED"],
    ["turned off", () => db.event.findFirst.mockResolvedValue({ ...event, communitySettings: { ...settings, isEnabled: false } }), "COMMUNITY_DISABLED"],
    ["not agreed", () => db.communityParticipation.findUnique.mockResolvedValue(null), "COMMUNITY_CONDUCT_REQUIRED"],
    ["not registered", () => db.event.findFirst.mockResolvedValue(null), "COMMUNITY_NOT_FOUND"],
    ["hidden or deleted", () => db.communityPost.findFirst.mockResolvedValue(null), "COMMUNITY_POST_NOT_FOUND"],
  ])("takes no vote when %s", async (_label, arrange, code) => {
    arrange();
    await expect(setCommunityPollVote(account, "event-1", { postId: "poll-1", optionId: "o1" })).rejects.toMatchObject({ code });
    expect(db.communityPollVote.upsert).not.toHaveBeenCalled();
  });

  it("does not change the question once there are votes", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "poll-1", body: "Which time?", parentId: null, parent: null, _count: { pollVotes: 1 } });
    await expect(editCommunityPost(account, "event-1", { postId: "poll-1", body: "Another question" })).rejects.toMatchObject({ code: "COMMUNITY_POLL_LOCKED" });
    expect(db.communityPost.update).not.toHaveBeenCalled();
    expect(db.$queryRaw).toHaveBeenCalled();
  });

  it("removes votes, options and mentions with the post, keeping a reported poll's options", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "poll-1", parentId: null });
    await deleteCommunityPost(account, "event-1", { postId: "poll-1" });
    expect(db.communityPollVote.deleteMany).toHaveBeenCalledWith({ where: { postId: "poll-1" } });
    expect(db.communityPollOption.deleteMany).toHaveBeenCalledWith({ where: { postId: "poll-1", post: { is: { reports: { none: {} } } } } });
    expect(db.communityMention.deleteMany).toHaveBeenCalledWith({ where: { postId: "poll-1" } });
  });
});

describe("mentions", () => {
  const visibleAuthor = { some: { eventId: "event-1", status: "PUBLISHED", authorDeletedAt: null } };

  it("suggests only visible authors of this event, never the writer", async () => {
    db.attendeeAccount.findMany.mockResolvedValue([person("account-2", "Other Person")]);
    expect(await getCommunityMentionSuggestions(account, "event-1", "oth")).toEqual([{ id: "account-2", name: "Other Person" }]);
    const query = db.attendeeAccount.findMany.mock.calls[0]![0];
    expect(query.where.AND[0]).toMatchObject({ id: { not: "account-1" }, communityPosts: visibleAuthor });
    expect(query.select).toEqual({ id: true, displayName: true });
    expect(query.take).toBe(8);
  });

  it.each([
    ["closed", () => vi.setSystemTime(closedDay), "COMMUNITY_CLOSED"],
    ["not agreed", () => db.communityParticipation.findUnique.mockResolvedValue(null), "COMMUNITY_CONDUCT_REQUIRED"],
    ["not registered", () => db.event.findFirst.mockResolvedValue(null), "COMMUNITY_NOT_FOUND"],
  ])("suggests nobody when %s", async (_label, arrange, code) => {
    arrange();
    await expect(getCommunityMentionSuggestions(account, "event-1", "")).rejects.toMatchObject({ code });
    expect(db.attendeeAccount.findMany).not.toHaveBeenCalled();
  });

  it("stores checked ids named in the text, at most five, and sends one notification each", async () => {
    const people = [1, 2, 3, 4, 5, 6, 7].map((n) => person(`a${n}`, `Person ${n}`));
    db.attendeeAccount.findMany.mockResolvedValue([...people, person("unnamed", "Not In Text")]);
    // a1 asks for all activity; a1 to a5 take mention notices.
    db.communityParticipation.findMany
      .mockResolvedValueOnce([{ accountId: "a1" }, { accountId: "a2" }])
      .mockResolvedValueOnce([{ accountId: "a1", notificationPreference: "ALL" }, { accountId: "zz", notificationPreference: "ALL" }]);
    await createCommunityPost(account, "event-1", {
      body: people.map((p) => `@${p.displayName}`).join(" "),
      mentionIds: ["unnamed", "stranger", ...people.map((p) => p.id)],
    });
    expect(db.attendeeAccount.findMany.mock.calls[0]![0].where.AND[1]).toMatchObject({ id: { not: "account-1" }, communityPosts: visibleAuthor });
    expect(db.communityMention.createMany.mock.calls[0]![0].data.map((item: { accountId: string }) => item.accountId)).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    expect(db.communityParticipation.findMany.mock.calls[0]![0].where.notificationPreference).toEqual({ in: ["REPLIES", "ALL"] });
    const sent = db.communityNotification.createMany.mock.calls.flatMap((call) => call[0].data);
    expect(sent.map((n: { recipientAccountId: string; kind: string }) => `${n.recipientAccountId}:${n.kind}`)).toEqual(["a1:MENTION", "a2:MENTION", "zz:NEW_POST"]);
  });

  it("tells only newly mentioned people after an edit, and drops names no longer written", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "post-1", body: "@Ann @Bea", parentId: null, parent: null, _count: { pollVotes: 0 } });
    db.communityMention.findMany.mockResolvedValue([
      { accountId: "ann", account: { displayName: "Ann" } }, { accountId: "bea", account: { displayName: "Bea" } },
    ]);
    db.attendeeAccount.findMany.mockResolvedValue([person("cy", "Cy")]);
    db.communityParticipation.findMany.mockResolvedValue([{ accountId: "cy" }]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "@Ann and @Cy", mentionIds: ["ann", "cy"] });
    expect(db.communityMention.deleteMany).toHaveBeenCalledWith({ where: { postId: "post-1", accountId: { in: ["bea"] } } });
    expect(db.communityMention.createMany).toHaveBeenCalledWith({ data: [{ postId: "post-1", accountId: "cy" }] });
    expect(db.communityNotification.createMany.mock.calls[0]![0].data.map((n: { recipientAccountId: string }) => n.recipientAccountId)).toEqual(["cy"]);
  });

  it("tells nobody under a hidden post", async () => {
    db.communityPost.findFirst.mockResolvedValue({ id: "reply-1", body: "Hi", parentId: "post-1", parent: { status: "HIDDEN", authorDeletedAt: null }, _count: { pollVotes: 0 } });
    db.attendeeAccount.findMany.mockResolvedValue([person("cy", "Cy")]);
    db.communityParticipation.findMany.mockResolvedValue([{ accountId: "cy" }]);
    await editCommunityPost(account, "event-1", { postId: "reply-1", body: "Hi @Cy", mentionIds: ["cy"] });
    expect(db.communityNotification.createMany).not.toHaveBeenCalled();
  });

  it("highlights only names the text still shows", async () => {
    db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row({
      body: "Ask @Ann", pollOptions: [], mentions: [{ account: { displayName: "Ann" } }, { account: { displayName: "Renamed Since" } }],
    })]);
    expect((await getAttendeeCommunityPostPage(account, "event-1")).posts[0]!.mentions).toEqual(["Ann"]);
  });
});
