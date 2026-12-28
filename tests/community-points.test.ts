import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  communityPointAward: { createMany: vi.fn(), deleteMany: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
  communityPost: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
  communityPollVote: { findMany: vi.fn() },
  eventPhoto: { findMany: vi.fn(), findFirst: vi.fn() },
  attendeeAccount: { findUnique: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  attendeeAccountPersonLink: { findMany: vi.fn() },
  checkIn: { findMany: vi.fn(), findUnique: vi.fn() },
  eventCommunitySettings: { findMany: vi.fn() },
}));
const tx = vi.hoisted(() => ({ erased: new Set<string>() }));
const logged = vi.hoisted(() => vi.fn());
const adults = vi.hoisted(() => ({ refused: new Set<string>() }));
const current = vi.hoisted(() => ({ account: null as null | Record<string, unknown> }));
const people = vi.hoisted(() => ({ matched: vi.fn(), trees: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    ...db,
    $transaction: async (work: (client: unknown) => unknown) => work({
      ...db,
      $queryRaw: async (_sql: unknown, ids: string[]) => ids.filter((id) => !tx.erased.has(id)).map((id) => ({ id })),
    }),
  }),
}));
vi.mock("@/modules/profile-photos/shared-photos", () => ({
  ownerSelect: { id: true },
  adultSharers: vi.fn(async (owners: Array<{ id: string }>) => new Set(owners.map((owner) => owner.id).filter((id) => !adults.refused.has(id)))),
}));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/logger", async (importOriginal) => ({ ...await importOriginal<object>(), logError: logged }));
vi.mock("@/modules/youth-accounts/roster-match", () => ({ allAccountNames: vi.fn(async () => new Map([["a", ["Sample Person"]]])) }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({ matchingRegistrationIdsForVerifiedEmail: vi.fn(async () => []) }));
vi.mock("@/modules/event-adults/repository", () => ({ matchPeopleByEmailAndName: people.matched }));
vi.mock("@/modules/people/person-tree", () => ({ loadPersonTrees: people.trees }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: vi.fn(async () => ({ account: current.account, via: "attendee" })) }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ requireAttendeeSignInStep: vi.fn() }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ attendeeSignInRedirectPath: vi.fn(async () => "/account/sign-in") }));
vi.mock("next/navigation", () => ({
  notFound: () => { throw new Error("NOT_FOUND"); },
  redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); },
}));

import CommunityPointsPage from "@/app/(public)/account/(portal)/community-points/page";
import { awardCommunityPoints, getCommunityPoints, setBadgeSharing, sharedBadges, recheckPhotoAward, recheckPostAward } from "@/modules/community/points";
import { pruneExpiredCommunityContent } from "@/modules/community/repository";
import { communityPointValues, summarizeCommunityPoints } from "@/modules/community/points-domain";

const at = (day: number) => new Date(Date.UTC(2026, 5, day));
const event = (id: string, day: number) => ({ id, name: `Synthetic ${id}`, startsAt: at(day) });

beforeEach(() => {
  vi.clearAllMocks();
  for (const model of Object.values(db)) for (const call of Object.values(model)) call.mockResolvedValue([]);
  db.attendeeAccount.findUnique.mockResolvedValue({ id: "a", personLink: null });
  people.matched.mockResolvedValue(new Map());
  current.account = null;
  tx.erased.clear();
  adults.refused.clear();
});

describe("community points", () => {
  it("uses the approved values", () => {
    expect(communityPointValues).toEqual({ ATTENDED: 10, FIRST_POST: 5, FIRST_REPLY: 3, FIRST_POLL_VOTE: 1, PHOTO_SHARED: 5 });
  });

  it("totals, groups by event newest first, and earns badges", () => {
    const summary = summarizeCommunityPoints([
      { kind: "ATTENDED", earnedAt: at(1), event: event("one", 1) },
      { kind: "FIRST_POST", earnedAt: at(2), event: event("one", 1) },
      { kind: "ATTENDED", earnedAt: at(9), event: event("two", 9) },
    ]);
    expect(summary.total).toBe(25);
    expect(summary.events.map((item) => [item.id, item.points])).toEqual([["two", 10], ["one", 15]]);
    expect(Object.fromEntries(summary.badges.map((badge) => [badge.key, badge.earned]))).toEqual({
      "first-event": true, "three-events": false, "first-post": true, photo: false,
    });
    const three = summarizeCommunityPoints([1, 2, 3].map((day) => ({ kind: "ATTENDED" as const, earnedAt: at(day), event: event(`e${day}`, day) })));
    expect(three.badges.find((badge) => badge.key === "three-events")?.earned).toBe(true);
  });

  it("writes what is held idempotently, earliest first", async () => {
    db.communityPost.findMany.mockResolvedValue([
      { eventId: "e", authorAccountId: "a", parentId: "p", createdAt: at(3) },
      { eventId: "e", authorAccountId: "a", parentId: null, createdAt: at(2) },
    ]);
    db.communityPollVote.findMany.mockResolvedValue([{ accountId: "a", createdAt: at(1), post: { eventId: "e" } }]);
    db.eventPhoto.findMany.mockResolvedValue([{ eventId: "e", uploaderAccountId: "a", decidedAt: at(4), createdAt: at(1) }]);
    await getCommunityPoints("a");
    const [written] = db.communityPointAward.createMany.mock.calls[0]!;
    expect(written.skipDuplicates).toBe(true);
    expect(written.data.map((row: { kind: string }) => row.kind)).toEqual(["FIRST_POLL_VOTE", "FIRST_POST", "FIRST_REPLY", "PHOTO_SHARED"]);
    expect(db.communityPointAward.findMany.mock.calls.at(-1)![0].where).toEqual({ accountId: "a" });
  });

  const link = () => {
    db.attendeeAccount.findUnique.mockResolvedValue({ id: "a", personLink: { personId: "me" } });
    people.trees.mockResolvedValue(new Map([["me", new Set(["me", "merged"])]]));
  };
  const checkIn = (id: string, undoneAt: Date | null = null) => ({ id, eventId: "e", checkedInAt: at(1), undoneAt, event: { communitySettings: { isEnabled: true } } });
  const attended = (sourceId: string) => db.communityPointAward.findMany.mockImplementation(async (args) => (args.where.kind === "ATTENDED" ? [{ id: "row", eventId: "e", sourceId }] : []));

  it("counts a check-in only for the account's own person", async () => {
    await getCommunityPoints("a");
    expect(db.checkIn.findMany).not.toHaveBeenCalled();
    link();
    db.checkIn.findMany.mockResolvedValue([checkIn("c1")]);
    await getCommunityPoints("a");
    expect(db.checkIn.findMany.mock.calls[0]![0].where).toMatchObject({ attendee: { personId: { in: ["me", "merged"] } } });
    expect(db.communityPointAward.createMany).toHaveBeenCalledWith({ data: [{ accountId: "a", eventId: "e", kind: "ATTENDED", earnedAt: at(1), sourceId: "c1#link" }], skipDuplicates: true });
  });

  it("takes attendance back when its check-in was undone or its person link corrected, and keeps it otherwise", async () => {
    link();
    attended("c1#link");
    db.checkIn.findUnique.mockResolvedValue({ undoneAt: at(2), attendee: { personId: "me" } });
    await getCommunityPoints("a");
    expect(db.checkIn.findUnique.mock.calls[0]![0].where).toEqual({ id: "c1" });
    expect(db.communityPointAward.deleteMany).toHaveBeenCalledWith({ where: { id: "row" } });

    db.communityPointAward.deleteMany.mockClear();
    db.checkIn.findUnique.mockResolvedValue({ undoneAt: null, attendee: { personId: "other" } });
    await getCommunityPoints("a");
    expect(db.communityPointAward.deleteMany).toHaveBeenCalledWith({ where: { id: "row" } });

    db.communityPointAward.deleteMany.mockClear();
    db.checkIn.findUnique.mockResolvedValue(null);
    await getCommunityPoints("a");
    expect(db.communityPointAward.deleteMany).not.toHaveBeenCalled();
  });

  it("keeps attendance found by email and name after a name is edited", async () => {
    attended("c1");
    db.checkIn.findUnique.mockResolvedValue({ undoneAt: null, attendee: { personId: "renamed" } });
    await getCommunityPoints("a");
    expect(db.checkIn.findUnique).toHaveBeenCalled();
    expect(db.communityPointAward.deleteMany).not.toHaveBeenCalled();
  });

  it("repairs a missed removal from a source that is still held, and only then", async () => {
    db.communityPointAward.findMany.mockImplementation(async (args) => (args.where.sourceId ? [{ accountId: "a", eventId: "e", kind: "FIRST_POST", sourceId: "post" }] : []));
    await getCommunityPoints("a");
    expect(db.communityPointAward.deleteMany).not.toHaveBeenCalled();
    db.communityPost.findMany.mockImplementation(async (args) => (args.where.moderatedAt ? [{ id: "post" }] : []));
    db.communityPost.findFirst.mockResolvedValue(null);
    await getCommunityPoints("a");
    expect(db.communityPointAward.deleteMany).toHaveBeenCalledWith({ where: { accountId: "a", eventId: "e", kind: "FIRST_POST", sourceId: "post" } });
  });

  it("writes nothing for an account whose data was removed", async () => {
    tx.erased.add("a");
    await awardCommunityPoints([{ accountId: "a", eventId: "e", kind: "FIRST_POST", earnedAt: at(1) }]);
    expect(db.communityPointAward.createMany).not.toHaveBeenCalled();
  });

  it("moves or drops only the award that rests on the removed post", async () => {
    db.communityPost.findFirst.mockResolvedValue(null);
    await recheckPostAward({ eventId: "e", accountId: "a", reply: true, postId: "gone" });
    expect(db.communityPointAward.deleteMany).toHaveBeenCalledWith({ where: { accountId: "a", eventId: "e", kind: "FIRST_REPLY", sourceId: "gone" } });
    db.communityPointAward.deleteMany.mockClear();
    db.communityPost.findFirst.mockImplementation(async (args) => (args.where.id ? null : { id: "next", createdAt: at(3) }));
    await recheckPostAward({ eventId: "e", accountId: "a", reply: false, postId: "gone" });
    expect(db.communityPointAward.updateMany).toHaveBeenCalledWith({ where: { accountId: "a", eventId: "e", kind: "FIRST_POST", sourceId: "gone" }, data: { sourceId: "next", earnedAt: at(3) } });
    expect(db.communityPointAward.deleteMany).not.toHaveBeenCalled();
  });

  it("drops the photo award only if it rests on the removed photo and no other remains", async () => {
    db.eventPhoto.findFirst.mockResolvedValue(null);
    await recheckPhotoAward({ eventId: "e", accountId: "a", photoId: "p1" });
    expect(db.communityPointAward.deleteMany).toHaveBeenCalledWith({ where: { accountId: "a", eventId: "e", kind: "PHOTO_SHARED", sourceId: "p1" } });
  });

  it("still shows saved history when filling in fails", async () => {
    db.communityPost.findMany.mockRejectedValue(new Error("synthetic"));
    db.communityPointAward.findMany.mockResolvedValue([{ kind: "FIRST_POST", earnedAt: at(1), event: event("one", 1) }]);
    expect((await getCommunityPoints("a")).total).toBe(5);
    expect(logged).toHaveBeenCalled();
  });

  it("prunes posts even when recording points fails, and skips events with none", async () => {
    db.eventCommunitySettings.findMany.mockResolvedValue(["empty", "full"].map((eventId) => ({ eventId, retentionDays: 1, event: { endsAt: at(1) } })));
    db.communityPost.count.mockImplementation(async ({ where }) => (where.eventId === "full" ? 2 : 0));
    db.communityPost.findMany.mockRejectedValue(new Error("synthetic"));
    db.communityPost.deleteMany.mockResolvedValue({ count: 2 });
    expect(await pruneExpiredCommunityContent(at(20))).toEqual({ removedPosts: 2 });
    expect(db.communityPost.findMany).toHaveBeenCalledTimes(1);
    expect(db.communityPost.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("shows the page only to a signed-in adult, their own points", async () => {
    await expect(CommunityPointsPage()).rejects.toThrow("REDIRECT /account/sign-in");
    current.account = { id: "teen", minorYouth: true };
    await expect(CommunityPointsPage()).rejects.toThrow("NOT_FOUND");
    expect(db.communityPointAward.findMany).not.toHaveBeenCalled();
    current.account = { id: "a" };
    await CommunityPointsPage();
    expect(db.communityPointAward.findMany.mock.calls.at(-1)![0].where).toEqual({ accountId: "a" });
  });

  it("tells others badge names only, for adults who chose to show them", async () => {
    db.attendeeAccount.findMany.mockResolvedValue([{ id: "a" }, { id: "teen" }]);
    adults.refused.add("teen");
    db.communityPointAward.findMany.mockResolvedValue([{ accountId: "a", kind: "ATTENDED" }, { accountId: "a", kind: "FIRST_POST" }]);
    expect(await sharedBadges(["a", "a", "teen", "off"])).toEqual(new Map([["a", ["first-event", "first-post"]]]));
    expect(db.attendeeAccount.findMany).toHaveBeenCalledTimes(1);
    expect(db.attendeeAccount.findMany.mock.calls[0]![0].where).toEqual({ id: { in: ["a", "teen", "off"] }, showBadgesToMembers: true, communityPointsErasedAt: null, status: "ACTIVE", disabledAt: null });
    expect(db.communityPointAward.findMany.mock.calls[0]![0].where).toEqual({ accountId: { in: ["a"] }, kind: { in: ["ATTENDED", "FIRST_POST", "PHOTO_SHARED"] } });
  });

  it("shows no badges when nobody chose to, or when the lookup fails", async () => {
    expect((await sharedBadges(["a"])).size).toBe(0);
    expect(db.communityPointAward.findMany).not.toHaveBeenCalled();
    db.attendeeAccount.findMany.mockRejectedValue(new Error("synthetic"));
    expect((await sharedBadges(["a"])).size).toBe(0);
    expect(logged).toHaveBeenCalled();
  });

  it("turns badges on only for an adult, and off for anyone", async () => {
    adults.refused.add("a");
    expect(await setBadgeSharing("a", true)).toBe(false);
    expect(db.attendeeAccount.updateMany).not.toHaveBeenCalled();
    expect(await setBadgeSharing("a", false)).toBe(true);
    expect(db.attendeeAccount.updateMany).toHaveBeenCalledWith({ where: { id: "a" }, data: { showBadgesToMembers: false } });
  });
});
