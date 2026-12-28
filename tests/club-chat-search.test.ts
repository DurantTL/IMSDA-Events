import { beforeEach, describe, expect, it, vi } from "vitest";

/** Chat search and message photos: the same reading rules as the message list. Synthetic ids only. */
const mocks = vi.hoisted(() => ({
  db: {
    platformSettings: { findUnique: vi.fn() },
    clubChatMembership: { findFirst: vi.fn(), count: vi.fn() },
    clubChatMessage: { findFirst: vi.fn(), findMany: vi.fn() },
  },
  eligibility: vi.fn(), accepted: vi.fn(), teen: vi.fn(), versions: vi.fn(), attendee: vi.fn(), signInStep: vi.fn(), rateLimit: vi.fn(), photo: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility, clubChatAccountRefusal: vi.fn() }));
vi.mock("@/modules/club-chat/agreement", () => ({ hasAcceptedAgreement: mocks.accepted }));
vi.mock("@/modules/club-chat/teens", () => ({ isTeenAccountId: mocks.teen, isClubChatTeensOn: vi.fn(async () => false), mayEnterClubChatAsTeen: vi.fn(async () => false) }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: mocks.signInStep }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChatRateLimit: mocks.rateLimit }));
vi.mock("@/modules/profile-photos/shared-photos", () => ({
  sharedPhotoVersions: mocks.versions,
  sharedPhotoResponse: mocks.photo,
  noSharedPhoto: () => new Response(null, { status: 404 }),
}));

import { GET as searchGet } from "@/app/api/attendee/club-chat/[groupId]/search/route";
import { GET as photoGet } from "@/app/api/attendee/club-chat/[groupId]/messages/[messageId]/photo/route";
import { CHAT_SEARCH_CHECK_MAX, CHAT_SEARCH_PAGE, searchCheckChunks } from "@/modules/club-chat/domain";
import { getChatConversation } from "@/modules/club-chat/repository";

const addedAt = new Date("2027-01-01T00:00:00Z");
const params = { params: Promise.resolve({ groupId: "g1", messageId: "m1" }) };
const search = (query: string) => searchGet(new Request(`https://events.test/api?${query}`), params);
const photo = () => photoGet(new Request("https://events.test/api"), params);
const message = (id: string, extra: Record<string, unknown> = {}) => ({
  id, body: "Synthetic potluck words", createdAt: new Date("2027-01-02T00:00:00Z"), authorAccountId: "a2", deletedAt: null, hiddenAt: null, author: { displayName: "Alex Kim" }, ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: true });
  mocks.db.clubChatMembership.findFirst.mockResolvedValue({ id: "cm1", personId: "p1", accountEmail: "dana@example.test", role: "MEMBER", addedAt, group: { id: "g1", ministry: "PATHFINDER", teensAllowed: false } });
  mocks.db.clubChatMessage.findMany.mockResolvedValue([message("m2")]);
  mocks.db.clubChatMessage.findFirst.mockResolvedValue({ id: "m1", authorAccountId: "a2", createdAt: addedAt });
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.accepted.mockResolvedValue(true);
  mocks.teen.mockResolvedValue(false);
  mocks.versions.mockResolvedValue(new Map());
  mocks.attendee.mockResolvedValue({ account: { id: "a1" }, via: "attendee", sessionId: "s1" });
  mocks.signInStep.mockResolvedValue("OK");
  mocks.rateLimit.mockResolvedValue({ allowed: true });
  mocks.photo.mockResolvedValue(new Response("bytes"));
});

const where = () => mocks.db.clubChatMessage.findMany.mock.calls[0]![0].where;

describe("chat search", () => {
  it("looks only at this group's messages that still show their words", async () => {
    const body = await (await search("q=potluck")).json();
    expect(where()).toEqual({ groupId: "g1", deletedAt: null, hiddenAt: null, body: { contains: "potluck", mode: "insensitive" } });
    expect(body.results).toEqual([{ id: "m2", authorName: "Alex Kim", authorPhoto: null, isOwn: false, createdAt: "2027-01-02T00:00:00.000Z", body: "Synthetic potluck words" }]);
    expect(mocks.rateLimit).toHaveBeenCalledWith(expect.anything(), "a1", "search");
  });

  it("gives a teen only what they may read, from their first join, pages included", async () => {
    mocks.teen.mockResolvedValue(true);
    await search("q=potluck&before=m9");
    const teen = { createdAt: { gte: addedAt }, minorsNoticed: true };
    expect(mocks.db.clubChatMessage.findFirst.mock.calls[0]![0].where).toEqual({ id: "m9", groupId: "g1", ...teen });
    expect(where()).toMatchObject({ groupId: "g1", minorsNoticed: true, deletedAt: null, hiddenAt: null });
    expect(where().createdAt).toEqual({ gte: addedAt });
  });

  it("treats % and _ as letters, searches from one character and pages the rest", async () => {
    await search("q=50%25_");
    expect(where().body.contains).toBe("50\\%\\_");
    mocks.db.clubChatMessage.findMany.mockClear();
    expect((await (await search("q=%20%20")).json()).results).toEqual([]);
    expect(mocks.db.clubChatMessage.findMany).not.toHaveBeenCalled();
    await search("q=%20a%20");
    expect(where().body.contains).toBe("a");
    mocks.db.clubChatMessage.findMany.mockResolvedValue(Array.from({ length: CHAT_SEARCH_PAGE + 1 }, (_, i) => message(`m${i}`)));
    const page = await (await search("q=potluck")).json();
    expect(page.results).toHaveLength(CHAT_SEARCH_PAGE);
    expect(page.olderThan).toBe(`m${CHAT_SEARCH_PAGE - 1}`);
  });

  const refusals: [string, () => void, number][] = [
    ["someone not in the group", () => mocks.db.clubChatMembership.findFirst.mockResolvedValue(null), 404],
    ["someone no longer eligible", () => mocks.eligibility.mockResolvedValue({ eligible: false }), 404],
    ["someone who has not accepted the agreement", () => mocks.accepted.mockResolvedValue(false), 403],
    ["a signed-out visitor", () => mocks.attendee.mockResolvedValue({ account: null, via: null, sessionId: null }), 401],
    ["a youth account", () => mocks.attendee.mockResolvedValue({ account: { id: "a1", minorYouth: true }, via: "attendee", sessionId: "s1" }), 403],
    ["switched-off club groups", () => mocks.db.platformSettings.findUnique.mockResolvedValue(null), 404],
    ["a rate limit", () => mocks.rateLimit.mockResolvedValue({ allowed: false }), 429],
  ];
  it.each(refusals)("refuses %s without reading a message", async (_name, arrange, status) => {
    arrange();
    expect((await search("q=potluck")).status).toBe(status);
    expect(mocks.db.clubChatMessage.findMany).not.toHaveBeenCalled();
    if (status !== 429) {
      expect((await photo()).status).toBe(404);
      expect(mocks.photo).not.toHaveBeenCalled();
    }
  });
});

describe("a message author's photo", () => {
  it("is asked for only through a message the member can read", async () => {
    expect((await photo()).status).toBe(200);
    expect(mocks.db.clubChatMessage.findFirst.mock.calls[0]![0].where).toEqual({ id: "m1", groupId: "g1", deletedAt: null, hiddenAt: null });
    expect(mocks.photo).toHaveBeenCalledWith("a2");
    mocks.db.clubChatMessage.findFirst.mockResolvedValue(null);
    await photo();
    expect(mocks.photo).toHaveBeenLastCalledWith(null);
  });

  it("is named by a message in search results, never by account", async () => {
    mocks.versions.mockResolvedValue(new Map([["a2", 7]]));
    mocks.db.clubChatMessage.findMany.mockResolvedValue([message("m3"), message("m2")]);
    const text = await (await search("q=potluck")).text();
    expect(JSON.parse(text).results.map((result: { authorPhoto: string }) => result.authorPhoto))
      .toEqual(Array(2).fill("/api/attendee/club-chat/g1/messages/m3/photo?v=7"));
    expect(text).not.toContain("a2\"");
  });
});

describe("open search results", () => {
  const conversation = (check: string[]) => getChatConversation("a1", "g1", { check });

  it("are checked again by the reading rules, so deleted and removed messages drop", async () => {
    mocks.teen.mockResolvedValue(true);
    mocks.db.clubChatMessage.findMany.mockImplementation(async ({ where: asked }: { where: { id?: unknown } }) => (asked.id ? [{ id: "m2" }] : []));
    expect((await conversation(["m2", "m3"])).stillShown).toEqual(["m2"]);
    const checked = mocks.db.clubChatMessage.findMany.mock.calls.map((call) => call[0].where).find((item) => item.id);
    expect(checked).toEqual({ id: { in: ["m2", "m3"] }, groupId: "g1", createdAt: { gte: addedAt }, minorsNoticed: true, deletedAt: null, hiddenAt: null });
  });

  it("are all asked about, a request's worth at a time", () => {
    const ids = Array.from({ length: CHAT_SEARCH_CHECK_MAX * 2 + 1 }, (_, i) => `m${i}`);
    expect(searchCheckChunks(ids).map((chunk) => chunk.length)).toEqual([CHAT_SEARCH_CHECK_MAX, CHAT_SEARCH_CHECK_MAX, 1]);
    expect(searchCheckChunks(ids).flat()).toEqual(ids);
    expect(searchCheckChunks([])).toEqual([]);
  });

  it("asks nothing extra when no results are open", async () => {
    mocks.db.clubChatMessage.findMany.mockResolvedValue([]);
    expect((await conversation([])).stillShown).toEqual([]);
    expect(mocks.db.clubChatMessage.findMany.mock.calls.some((call) => call[0].where.id)).toBe(false);
  });
});
