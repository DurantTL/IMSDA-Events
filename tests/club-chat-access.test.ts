import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every member and staff path: switch, sign-in, eligibility, membership, origin. Synthetic ids only. */
const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() });
  const db = {
    platformSettings: model(), clubChatGroup: model(), clubChatMembership: model(), clubChatMessage: model(), clubChatReaction: model(), clubChatReport: model(), attendeeAccount: model(),
    $transaction: vi.fn(),
  };
  return { db, eligibility: vi.fn(), refusal: vi.fn(), records: vi.fn(), attendee: vi.fn(), signInStep: vi.fn(), staff: vi.fn(), audit: vi.fn(), rateLimit: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility, clubChatAccountRefusal: mocks.refusal, listChatMemberRecords: mocks.records }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: mocks.signInStep }));
vi.mock("@/modules/organizations/access", () => ({ requireClubsAdministration: mocks.staff }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChatRateLimit: mocks.rateLimit }));
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: (request: Request) => (request.headers.get("origin") === "https://elsewhere.test" ? Response.json({}, { status: 403 }) : null),
}));

import { GET as listGet } from "@/app/api/attendee/club-chat/route";
import { GET as groupGet, POST as groupPost } from "@/app/api/attendee/club-chat/[groupId]/route";
import { GET as staffGet, POST as staffCreate } from "@/app/api/admin/club-groups/route";
import { GET as staffGroupGet, POST as staffGroupPost } from "@/app/api/admin/club-groups/[groupId]/route";
import { AccessDeniedError } from "@/modules/access/authorization";

const params = { params: Promise.resolve({ groupId: "g1" }) };
const request = (body?: unknown, origin?: string) => new Request("https://events.test/api", body === undefined
  ? {}
  : { method: "POST", body: JSON.stringify(body), headers: origin ? { origin } : {} });

const memberCalls: [string, () => Promise<Response>][] = [
  ["list", () => listGet(request())],
  ["read", () => groupGet(request(), params)],
  ["send", () => groupPost(request({ action: "SEND", body: "Hello" }), params)],
  ["react", () => groupPost(request({ action: "REACT", messageId: "m1", reaction: "like", on: true }), params)],
  ["delete", () => groupPost(request({ action: "DELETE", messageId: "m1" }), params)],
  ["report", () => groupPost(request({ action: "REPORT", messageId: "m1", reason: "SPAM" }), params)],
  ["leave", () => groupPost(request({ action: "LEAVE" }), params)],
];
const staffCalls: [string, () => Promise<Response>][] = [
  ["list", () => staffGet(request())],
  ["create", () => staffCreate(request({ name: "Leaders" }))],
  ["group", () => staffGroupGet(request(), params)],
  ["add", () => staffGroupPost(request({ action: "ADD_MEMBER", email: "dana@example.test", personId: "p1", role: "MEMBER" }), params)],
  ["hide", () => staffGroupPost(request({ action: "SET_HIDDEN", messageId: "m1", hidden: true }), params)],
];

const writes = () => Object.values(mocks.db).flatMap((entry) => typeof entry === "function" ? [] : [entry.create, entry.update, entry.updateMany, entry.upsert, entry.deleteMany]);
const expectNoWrites = () => { for (const write of writes()) expect(write).not.toHaveBeenCalled(); };

const membership = (extra: Record<string, unknown> = {}, group: Record<string, unknown> = {}) => ({
  id: "cm1", personId: "p1", accountEmail: "dana@example.test", role: "MEMBER", mutedAt: null, ...extra,
  group: { id: "g1", name: "Leaders", description: "", announcementsOnly: false, closedAt: null, ...group },
});
const stored = (extra: Record<string, unknown> = {}) => ({
  id: "m1", body: "Synthetic words", createdAt: new Date("2027-01-01T00:00:00Z"), deletedAt: null, hiddenAt: null, pinnedAt: null,
  authorAccountId: "a2", author: { displayName: "Alex Kim" }, replyTo: null, reactions: [], reports: [], ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  const db = mocks.db;
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: true });
  db.clubChatMembership.findFirst.mockResolvedValue(membership());
  db.clubChatMembership.count.mockResolvedValue(2);
  db.clubChatMembership.findMany.mockResolvedValue([
    { personId: "p1", accountEmail: "dana@example.test", mutedAt: null, lastReadAt: null, addedAt: new Date("2027-01-01T00:00:00Z"), group: { id: "g1", name: "Leaders", closedAt: null, messages: [] } },
  ]);
  db.clubChatMessage.findMany.mockResolvedValue([]);
  db.clubChatMessage.findFirst.mockResolvedValue({ id: "m1", authorAccountId: "a2", pinnedAt: null });
  db.clubChatMessage.updateMany.mockResolvedValue({ count: 1 });
  db.clubChatGroup.findMany.mockResolvedValue([]);
  db.clubChatReport.findMany.mockResolvedValue([]);
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.refusal.mockResolvedValue(null);
  mocks.records.mockResolvedValue([]);
  mocks.attendee.mockResolvedValue({ account: { id: "a1" }, via: "attendee", sessionId: "s1" });
  mocks.signInStep.mockResolvedValue("OK");
  mocks.staff.mockResolvedValue({ id: "u1" });
  mocks.rateLimit.mockResolvedValue({ allowed: true });
});

describe("club groups: switched off", () => {
  it.each([...memberCalls, ...staffCalls.map(([name, call]) => [`staff ${name}`, call] as [string, typeof call])])("%s answers 404 and writes nothing", async (_name, call) => {
    mocks.db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: false });
    expect((await call()).status).toBe(404);
    expectNoWrites();
  });

  it("is off when the settings row is missing or unreadable", async () => {
    mocks.db.platformSettings.findUnique.mockResolvedValue(null);
    expect((await listGet(request())).status).toBe(404);
    mocks.db.platformSettings.findUnique.mockRejectedValue(new Error("down"));
    expect((await listGet(request())).status).toBe(404);
  });
});

describe("club groups: member routes", () => {
  it.each(memberCalls)("%s refuses a signed-out, staff-switched, youth or half signed-in session", async (_name, call) => {
    for (const session of [
      { account: null, via: null, sessionId: null },
      { account: { id: "a1" }, via: "staff", sessionId: null },
      { account: { id: "a1", minorYouth: true }, via: "attendee", sessionId: "s1" },
    ]) {
      mocks.attendee.mockResolvedValue(session);
      expect([401, 403]).toContain((await call()).status);
    }
    mocks.attendee.mockResolvedValue({ account: { id: "a1" }, via: "attendee", sessionId: "s1" });
    mocks.signInStep.mockResolvedValue("EMAIL_CODE");
    expect((await call()).status).toBe(403);
    expectNoWrites();
  });

  it.each(memberCalls)("%s answers 404 once eligibility is lost", async (_name, call) => {
    mocks.eligibility.mockResolvedValue({ eligible: false, reason: "SCREENING" });
    expect((await call()).status).toBe(404);
    expectNoWrites();
  });

  it.each(memberCalls.slice(1))("%s answers 404 to someone who is not a current member", async (_name, call) => {
    mocks.db.clubChatMembership.findFirst.mockResolvedValue(null);
    expect((await call()).status).toBe(404);
    expect(mocks.db.clubChatMembership.findFirst.mock.calls[0]![0].where).toEqual({ groupId: "g1", accountId: "a1", removedAt: null, leftAt: null });
    expectNoWrites();
  });

  it("judges each request against the person record stored on the membership", async () => {
    await groupGet(request(), params);
    await listGet(request());
    const approval = expect.objectContaining({ personId: "p1", accountEmail: "dana@example.test" });
    expect(mocks.eligibility.mock.calls.map((call) => call.slice(0, 2))).toEqual([["a1", approval], ["a1", approval]]);
  });

  it("shows an empty list to an account with no groups, and nothing to one that fails the account checks", async () => {
    mocks.db.clubChatMembership.findMany.mockResolvedValue([]);
    expect((await listGet(request())).status).toBe(200);
    mocks.refusal.mockResolvedValue("UNDER_18");
    expect((await listGet(request())).status).toBe(404);
  });

  it("rereads every message already on screen, so later changes reach older ones", async () => {
    mocks.db.clubChatMessage.findFirst.mockResolvedValueOnce({ id: "m1", createdAt: new Date("2027-01-01T00:00:00Z") }).mockResolvedValue({ id: "m0" });
    mocks.db.clubChatMessage.findMany.mockResolvedValueOnce([stored({ id: "m2" }), stored({ hiddenAt: new Date() })]);
    const body = await (await groupGet(new Request("https://events.test/api?from=m1"), params)).json();
    expect(mocks.db.clubChatMessage.findMany.mock.calls[0]![0]).toMatchObject({
      where: { groupId: "g1", OR: [{ createdAt: { gt: expect.any(Date) } }, { createdAt: expect.any(Date), id: { gte: "m1" } }] },
      take: 2001,
    });
    expect(body.messages.map((message: { id: string; state: string }) => [message.id, message.state])).toEqual([["m1", "hidden"], ["m2", "shown"]]);
    expect(body.olderThan).toBe("m1");
  });

  it("refuses a cross-origin write", async () => {
    expect((await groupPost(request({ action: "SEND", body: "Hi" }, "https://elsewhere.test"), params)).status).toBe(403);
    expectNoWrites();
  });

  it("stops at the rate limit", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false });
    expect((await groupPost(request({ action: "SEND", body: "Hi" }), params)).status).toBe(429);
    expectNoWrites();
  });

  it("never sends the words of a deleted or hidden message", async () => {
    mocks.db.clubChatMessage.findMany.mockResolvedValueOnce([
      stored({ id: "m1", hiddenAt: new Date() }),
      stored({ id: "m2", deletedAt: new Date(), body: "" }),
      stored({ id: "m3", replyTo: { id: "m1", body: "Synthetic words", deletedAt: null, hiddenAt: new Date(), author: { displayName: "Alex Kim" } }, body: "ok" }),
    ]).mockResolvedValueOnce([]);
    const response = await groupGet(request(), params);
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).not.toContain("Synthetic words");
    expect(text).toContain("Message removed");
  });

  it("erases the body when the author deletes, and only the author's own", async () => {
    expect((await groupPost(request({ action: "DELETE", messageId: "m1" }), params)).status).toBe(200);
    expect(mocks.db.clubChatMessage.updateMany).toHaveBeenCalledWith({
      where: { id: "m1", groupId: "g1", authorAccountId: "a1", deletedAt: null },
      data: expect.objectContaining({ body: "", pinnedAt: null }),
    });
    mocks.db.clubChatMessage.updateMany.mockResolvedValue({ count: 0 });
    expect((await groupPost(request({ action: "DELETE", messageId: "m9" }), params)).status).toBe(404);
  });

  it("lets only admins post to an announcements-only group, pin, or change that setting", async () => {
    mocks.db.clubChatMembership.findFirst.mockResolvedValue(membership({}, { announcementsOnly: true }));
    for (const body of [{ action: "SEND", body: "Hi" }, { action: "PIN", messageId: "m1", pinned: true }, { action: "ANNOUNCEMENTS_ONLY", on: false }]) {
      expect((await groupPost(request(body), params)).status).toBe(403);
    }
    expectNoWrites();
    mocks.db.clubChatMembership.findFirst.mockResolvedValue(membership({ role: "ADMIN" }, { announcementsOnly: true }));
    mocks.db.clubChatMessage.count.mockResolvedValue(0);
    expect((await groupPost(request({ action: "SEND", body: "Hi" }), params)).status).toBe(200);
    expect((await groupPost(request({ action: "PIN", messageId: "m1", pinned: true }), params)).status).toBe(200);
  });

  it("takes no new posts or reactions in a closed group", async () => {
    mocks.db.clubChatMembership.findFirst.mockResolvedValue(membership({ role: "ADMIN" }, { closedAt: new Date() }));
    for (const body of [{ action: "SEND", body: "Hi" }, { action: "REACT", messageId: "m1", reaction: "like", on: true }]) {
      expect((await groupPost(request(body), params)).status).toBe(409);
    }
    expectNoWrites();
  });

  it("only quotes or reacts to a readable message of the same group", async () => {
    mocks.db.clubChatMessage.findFirst.mockResolvedValue(null);
    expect((await groupPost(request({ action: "SEND", body: "Hi", replyToId: "other" }), params)).status).toBe(404);
    expect(mocks.db.clubChatMessage.findFirst.mock.calls[0]![0].where).toEqual({ id: "other", groupId: "g1", deletedAt: null, hiddenAt: null });
    expect(mocks.db.clubChatMessage.create).not.toHaveBeenCalled();
  });

  it("has no member action that adds anyone", async () => {
    expect((await groupPost(request({ action: "ADD_MEMBER", email: "x@example.test", personId: "p1", role: "MEMBER" }), params)).status).toBe(400);
    expectNoWrites();
  });
});

describe("club groups: staff routes", () => {
  it.each(staffCalls)("%s refuses anyone without the clubs permission", async (_name, call) => {
    mocks.staff.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    expect((await call()).status).toBe(403);
    expectNoWrites();
  });

  it("will not add an ineligible account, and says only pass or fail about screening", async () => {
    mocks.db.clubChatGroup.findUnique.mockResolvedValue({ id: "g1", closedAt: null });
    mocks.db.attendeeAccount.findUnique.mockResolvedValue({ id: "a9" });
    for (const reason of ["UNDER_18", "YOUTH_ACCOUNT", "SCREENING", "NO_CLUB_ROLE", "UNVERIFIED"]) {
      mocks.eligibility.mockResolvedValue({ eligible: false, reason });
      expect((await staffCalls[3]![1]()).status).toBe(409);
    }
    expect(mocks.db.clubChatMembership.upsert).not.toHaveBeenCalled();
  });

  it("needs a chosen person record to add anyone, and lists the choices without adding", async () => {
    mocks.db.clubChatGroup.findUnique.mockResolvedValue({ id: "g1", closedAt: null });
    mocks.db.attendeeAccount.findUnique.mockResolvedValue({ id: "a9", displayName: "Dana Reyes" });
    expect((await staffGroupPost(request({ action: "ADD_MEMBER", email: "dana@example.test", role: "MEMBER" }), params)).status).toBe(400);
    mocks.records.mockResolvedValue([{ personId: "p1", name: "Dana Reyes", ties: ["Same email address"] }]);
    const found = await staffGroupPost(request({ action: "FIND_RECORDS", email: "dana@example.test" }), params);
    expect(await found.json()).toMatchObject({ accountName: "Dana Reyes", records: [{ personId: "p1" }] });
    expectNoWrites();
  });

  it("says why instead of listing records for an account that cannot join", async () => {
    mocks.db.clubChatGroup.findUnique.mockResolvedValue({ id: "g1", closedAt: null });
    mocks.db.attendeeAccount.findUnique.mockResolvedValue({ id: "a9", displayName: "Dana Reyes" });
    for (const reason of ["UNVERIFIED", "YOUTH_ACCOUNT", "UNDER_18"]) {
      mocks.refusal.mockResolvedValue(reason);
      const response = await staffGroupPost(request({ action: "FIND_RECORDS", email: "dana@example.test" }), params);
      expect(response.status).toBe(409);
      expect((await response.json()).message).toMatch(/verified|Adults only/);
    }
    expect(mocks.records).not.toHaveBeenCalled();
  });

  it("adds an eligible account and audits it", async () => {
    mocks.db.clubChatGroup.findUnique.mockResolvedValue({ id: "g1", closedAt: null });
    mocks.db.attendeeAccount.findUnique.mockResolvedValue({ id: "a9", email: "dana@example.test" });
    mocks.db.clubChatMembership.upsert.mockResolvedValue({ id: "cm9" });
    expect((await staffCalls[3]![1]()).status).toBe(200);
    expect(mocks.eligibility).toHaveBeenCalledWith("a9", { personId: "p1", accountEmail: "dana@example.test" }, expect.any(Date));
    expect(mocks.db.clubChatMembership.upsert.mock.calls[0]![0].create).toMatchObject({ accountId: "a9", personId: "p1", accountEmail: "dana@example.test" });
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ actorUserId: "u1", action: "CLUB_CHAT_MEMBER_ADDED" }), mocks.db);
  });
});
