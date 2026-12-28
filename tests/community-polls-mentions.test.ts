import { beforeEach, describe, expect, it, vi } from "vitest";

// The points ledger has its own tests (community-points.test.ts).
vi.mock("@/modules/community/points", () => ({ awardCommunityPoints: vi.fn(), recheckPostAward: vi.fn(), syncCommunityActivity: vi.fn(), quietly: vi.fn(), sharedBadges: vi.fn(async () => new Map()) }));
vi.mock("server-only", () => ({}));

const db = vi.hoisted(() => ({
  event: { findFirst: vi.fn() },
  communityParticipation: { findUnique: vi.fn(), findMany: vi.fn() },
  communityPost: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  communityPostRevision: { create: vi.fn() },
  communityPollVote: { upsert: vi.fn(), deleteMany: vi.fn() },
  communityPollOption: { findMany: vi.fn(), deleteMany: vi.fn() },
  communityMention: { findMany: vi.fn(), createMany: vi.fn(), deleteMany: vi.fn() },
  communityNotification: { createMany: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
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

import { attendeeCommunityActionSchema, splitMentions, writtenMentions } from "@/modules/community/domain";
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

/** The visible post a pick refers to. */
const pick = (ref: string, authorAccountId: string, displayName: string) => ({ id: ref, authorAccountId, author: { displayName } });
const edited = (over: Record<string, unknown> = {}) => ({ id: "post-1", body: "Hi", parentId: null, parent: null, mentionNoticeCount: 0, _count: { pollOptions: 0 }, ...over });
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
  db.communityNotification.findMany.mockResolvedValue([]);
  db.attendeeAccount.findMany.mockResolvedValue([]);
  db.communityNotification.createMany.mockImplementation(async ({ data }) => ({ count: data.length }));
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
    const found = (body: string, names: string[]) => [...writtenMentions(body, names)];
    expect(found("Hi @Ann Lee!", ["Ann Lee"])).toEqual(["Ann Lee"]);
    expect(found("Hi @Annabel", ["Ann"])).toEqual([]);
    expect(found("mail@Ann.example", ["Ann"])).toEqual([]);
    expect(found("Hi Ann", ["Ann"])).toEqual([]);
    // The longest name wins, so a shorter one is not found inside it.
    expect(found("Hi @Ann Lee", ["Ann", "Ann Lee"])).toEqual(["Ann Lee"]);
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

  it("never changes a poll's question, with or without votes", async () => {
    db.communityPost.findFirst.mockResolvedValue(edited({ body: "Which time?", _count: { pollOptions: 2 } }));
    await expect(editCommunityPost(account, "event-1", { postId: "post-1", body: "Another question" })).rejects.toMatchObject({ code: "COMMUNITY_POLL_LOCKED" });
    expect(db.communityPost.update).not.toHaveBeenCalled();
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
  const visible = { eventId: "event-1", status: "PUBLISHED", authorDeletedAt: null };
  const notified = () => db.communityNotification.createMany.mock.calls.flatMap((call) => call[0].data)
    .map((n: { recipientAccountId: string; kind: string }) => `${n.recipientAccountId}:${n.kind}`);

  it("suggests only visible authors of this event, never the writer, and never an account id", async () => {
    db.attendeeAccount.findMany.mockResolvedValue([{ displayName: "Other Person", communityPosts: [{ id: "post-9" }] }]);
    expect(await getCommunityMentionSuggestions(account, "event-1", "oth")).toEqual([{ ref: "post-9", name: "Other Person", photo: null }]);
    const query = db.attendeeAccount.findMany.mock.calls[0]![0];
    expect(query.where).toMatchObject({ id: { not: "account-1" }, communityPosts: { some: visible } });
    expect(query.select).not.toHaveProperty("id");
    expect(query.select.communityPosts).toMatchObject({ where: visible, take: 1, select: { id: true } });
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

  it("resolves refs under the suggestion rule, keeps those named, at most five, one notification each", async () => {
    const numbers = [1, 2, 3, 4, 5, 6, 7];
    db.communityPost.findMany.mockResolvedValue([...numbers.map((n) => pick(`p${n}`, `a${n}`, `Person ${n}`)), pick("p-x", "unnamed", "Not In Text")]);
    // a1 asks for all activity; a1 and a2 take mention notices.
    db.communityParticipation.findMany
      .mockResolvedValueOnce([{ accountId: "a1" }, { accountId: "a2" }])
      .mockResolvedValueOnce([{ accountId: "a1", notificationPreference: "ALL" }, { accountId: "zz", notificationPreference: "ALL" }]);
    await createCommunityPost(account, "event-1", {
      body: numbers.map((n) => `@Person ${n}`).join(" "),
      mentionRefs: ["p-x", "not-visible", ...numbers.map((n) => `p${n}`)],
    });
    expect(db.communityPost.findMany.mock.calls[0]![0].where.AND).toMatchObject([
      { id: { in: ["p-x", "not-visible", "p1", "p2", "p3", "p4", "p5", "p6", "p7"] } },
      { authorAccountId: { not: "account-1" } },
      visible,
    ]);
    expect(db.communityMention.createMany.mock.calls[0]![0].data.map((item: { accountId: string }) => item.accountId)).toEqual(["a1", "a2", "a3", "a4", "a5"]);
    expect(db.communityParticipation.findMany.mock.calls[0]![0].where.notificationPreference).toEqual({ in: ["REPLIES", "ALL"] });
    expect(notified()).toEqual(["a1:MENTION", "a2:MENTION", "zz:NEW_POST"]);
    expect(db.communityPost.update).toHaveBeenCalledWith({ where: { id: "post-new" }, data: { mentionNoticeCount: { increment: 2 } } });
  });

  it("takes the longer name over a shorter one, and the later of two picks with one name", async () => {
    db.communityPost.findMany.mockResolvedValue([pick("p1", "ann", "Ann"), pick("p2", "old", "Bo"), pick("p3", "new", "Bo")]);
    db.attendeeAccount.findMany.mockResolvedValue([{ displayName: "Ann" }, { displayName: "Ann Lee" }]);
    await createCommunityPost(account, "event-1", { body: "@Ann Lee and @Bo", mentionRefs: ["p1", "p2", "p3"] });
    expect(db.communityMention.createMany).toHaveBeenCalledWith({ data: [{ postId: "post-new", accountId: "new" }] });
  });

  const mentioned = [{ accountId: "ann", account: { displayName: "Ann" } }, { accountId: "bea", account: { displayName: "Bea" } }];

  it("tells only newly mentioned people after an edit, and removes the unread notice of a dropped name", async () => {
    db.communityPost.findFirst.mockResolvedValue(edited({ body: "@Ann @Bea" }));
    db.communityMention.findMany.mockResolvedValue(mentioned);
    db.communityPost.findMany.mockResolvedValue([pick("p-cy", "cy", "Cy")]);
    db.communityParticipation.findMany.mockResolvedValue([{ accountId: "cy" }]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "@Ann and @Cy", mentionRefs: ["p-cy"] });
    expect(db.communityMention.deleteMany).toHaveBeenCalledWith({ where: { postId: "post-1", accountId: { in: ["bea"] } } });
    expect(db.communityNotification.deleteMany).toHaveBeenCalledWith({ where: { postId: "post-1", kind: "MENTION", readAt: null, recipientAccountId: { in: ["bea"] } } });
    expect(db.communityMention.createMany).toHaveBeenCalledWith({ data: [{ postId: "post-1", accountId: "cy" }] });
    expect(notified()).toEqual(["cy:MENTION"]);
  });

  it("replaces an earlier mention with a new pick of the same name", async () => {
    db.communityPost.findFirst.mockResolvedValue(edited({ body: "@Ann" }));
    db.communityMention.findMany.mockResolvedValue([mentioned[0]]);
    db.communityPost.findMany.mockResolvedValue([pick("p-2", "ann-2", "Ann")]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "@Ann again", mentionRefs: ["p-2"] });
    expect(db.communityMention.deleteMany).toHaveBeenCalledWith({ where: { postId: "post-1", accountId: { in: ["ann"] } } });
    expect(db.communityMention.createMany).toHaveBeenCalledWith({ data: [{ postId: "post-1", accountId: "ann-2" }] });
  });

  it.each([[4, ["a:MENTION"]], [5, []]])("sends at most five mention notices for a post, %i already sent", async (sent, expected) => {
    db.communityPost.findFirst.mockResolvedValue(edited({ mentionNoticeCount: sent }));
    db.communityPost.findMany.mockResolvedValue([pick("pa", "a", "Al"), pick("pb", "b", "Bo")]);
    db.communityParticipation.findMany.mockResolvedValue([{ accountId: "a" }, { accountId: "b" }]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "@Al @Bo", mentionRefs: ["pa", "pb"] });
    expect(notified()).toEqual(expected);
  });

  const reply = () => edited({ body: "@Ann @Bea", parentId: "post-0", parent: { status: "PUBLISHED", authorDeletedAt: null, authorAccountId: "ann" } });
  const dropBoth = async (post: ReturnType<typeof edited>, preference: string) => {
    db.communityPost.findFirst.mockResolvedValue(post);
    db.communityMention.findMany.mockResolvedValue(mentioned);
    db.communityNotification.findMany.mockResolvedValue([{ recipientAccountId: "ann" }, { recipientAccountId: "bea" }]);
    db.communityParticipation.findMany.mockResolvedValue([
      { accountId: "ann", notificationPreference: preference }, { accountId: "bea", notificationPreference: "REPLIES" },
    ]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "Never mind" });
  };

  it("gives a reply's author their reply notice back when their mention is taken away", async () => {
    await dropBoth(reply(), "REPLIES");
    expect(notified()).toEqual(["ann:REPLY"]);
    expect(db.communityNotification.createMany.mock.calls[0]![0].skipDuplicates).toBe(true);
    expect(db.communityParticipation.findMany.mock.calls[0]![0].where).toMatchObject({ accountId: { in: ["ann", "bea"] }, notificationPreference: { in: ["REPLIES", "ALL"] } });
    expect(db.communityPost.update).toHaveBeenCalledTimes(1);
  });

  it("gives an All subscriber the new post notice back, and nothing for a notice already read", async () => {
    await dropBoth(edited({ body: "@Ann @Bea" }), "ALL");
    expect(notified()).toEqual(["ann:NEW_POST"]);
    db.communityNotification.createMany.mockClear();
    db.communityNotification.findMany.mockResolvedValue([]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "Never mind again" });
    expect(db.communityNotification.createMany).not.toHaveBeenCalled();
  });

  it("drops an earlier mention when a longer name is typed over it by hand", async () => {
    db.communityPost.findFirst.mockResolvedValue(edited({ body: "@Ann" }));
    db.communityMention.findMany.mockResolvedValue([mentioned[0]]);
    db.attendeeAccount.findMany.mockResolvedValue([{ displayName: "Ann" }, { displayName: "Ann Lee" }]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "@Ann Lee" });
    expect(db.communityMention.deleteMany).toHaveBeenCalledWith({ where: { postId: "post-1", accountId: { in: ["ann"] } } });
    expect(db.attendeeAccount.findMany.mock.calls[0]![0].where).toMatchObject({ OR: [{ displayName: { startsWith: "Ann" } }] });
  });

  it("tells nobody under a hidden post", async () => {
    db.communityPost.findFirst.mockResolvedValue(edited({ parentId: "post-0", parent: { status: "HIDDEN", authorDeletedAt: null } }));
    db.communityPost.findMany.mockResolvedValue([pick("p-cy", "cy", "Cy")]);
    db.communityParticipation.findMany.mockResolvedValue([{ accountId: "cy" }]);
    await editCommunityPost(account, "event-1", { postId: "post-1", body: "Hi @Cy", mentionRefs: ["p-cy"] });
    expect(db.communityNotification.createMany).not.toHaveBeenCalled();
  });

  it("highlights only names the text still shows", async () => {
    db.communityPost.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row({
      body: "Ask @Ann", pollOptions: [], mentions: [{ account: { displayName: "Ann" } }, { account: { displayName: "Renamed Since" } }],
    })]);
    expect((await getAttendeeCommunityPostPage(account, "event-1")).posts[0]!.mentions).toEqual(["Ann"]);
  });
});
