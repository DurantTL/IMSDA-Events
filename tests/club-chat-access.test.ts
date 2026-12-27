import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every member and staff path: switch, sign-in, eligibility, membership, origin. Synthetic ids only. */
const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() });
  const db = {
    platformSettings: model(), clubChatGroup: model(), clubChatMembership: model(), clubChatMessage: model(), clubChatReaction: model(), clubChatReport: model(), attendeeAccount: model(),
    clubChatJoinRequest: model(), clubChatAgreement: model(), clubChatAgreementAcceptance: model(),
    $transaction: vi.fn(),
  };
  return { db, standing: vi.fn(), mayHold: vi.fn(), eligibility: vi.fn(), refusal: vi.fn(), records: vi.fn(), attendee: vi.fn(), signInStep: vi.fn(), staff: vi.fn(), audit: vi.fn(), rateLimit: vi.fn() };
});

vi.mock("@/modules/profile-photos/shared-photos", () => ({ sharedPhotoVersions: async () => new Map() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility, clubChatAccountRefusal: mocks.refusal, listChatMemberRecords: mocks.records, clubChatStanding: mocks.standing, mayHoldClubRole: mocks.mayHold }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: mocks.signInStep }));
vi.mock("@/modules/organizations/access", () => ({ requireClubsAdministration: mocks.staff }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChatRateLimit: mocks.rateLimit }));
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: (request: Request) => (request.headers.get("origin") === "https://elsewhere.test" ? Response.json({}, { status: 403 }) : null),
}));

import { POST as listPost, GET as listGet } from "@/app/api/attendee/club-chat/route";
import { GET as groupGet, POST as groupPost } from "@/app/api/attendee/club-chat/[groupId]/route";
import { GET as staffGet, POST as staffCreate } from "@/app/api/admin/club-groups/route";
import { POST as agreementPost } from "@/app/api/admin/club-groups/agreement/route";
import { GET as staffGroupGet, POST as staffGroupPost } from "@/app/api/admin/club-groups/[groupId]/route";
import { DEFAULT_APPEAL_TEXT } from "@/modules/club-chat/domain";
import { getClubChatHome, hasClubChatNoticeOrRequest } from "@/modules/club-chat/requests";
import { AccessDeniedError } from "@/modules/access/authorization";

const params = { params: Promise.resolve({ groupId: "g1" }) };
const request = (body?: unknown, origin?: string) => new Request("https://events.test/api", body === undefined
  ? {}
  : { method: "POST", body: JSON.stringify(body), headers: origin ? { origin } : {} });

const memberCalls: [string, () => Promise<Response>][] = [
  ["list", () => listGet(request())],
  ["accept", () => listPost(request({ action: "ACCEPT_AGREEMENT", version: 1 }))],
  ["request", () => listPost(request({ action: "REQUEST", groupId: "g2", version: 1 }))],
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
  ["agreement", () => agreementPost(request({ version: 1, baseAppealText: "x", body: "A synthetic agreement for testing.", appealText: "Write to the synthetic office." }))],
  ["decline", () => staffGroupPost(request({ action: "DECLINE_REQUEST", requestId: "r1" }), params)],
];

const writes = () => Object.values(mocks.db).flatMap((entry) => typeof entry === "function" ? [] : [entry.create, entry.update, entry.updateMany, entry.upsert, entry.deleteMany, entry.createMany]);
const expectNoWrites = () => { for (const write of writes()) expect(write).not.toHaveBeenCalled(); };

const membership = (extra: Record<string, unknown> = {}, group: Record<string, unknown> = {}) => ({
  id: "cm1", personId: "p1", accountEmail: "dana@example.test", role: "MEMBER", mutedAt: null, ...extra,
  group: { id: "g1", name: "Leaders", description: "", ministry: "PATHFINDER", announcementsOnly: false, closedAt: null, ...group },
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
    { personId: "p1", accountEmail: "dana@example.test", mutedAt: null, lastReadAt: null, addedAt: new Date("2027-01-01T00:00:00Z"), group: { id: "g1", name: "Leaders", ministry: "PATHFINDER", closedAt: null, messages: [] } },
  ]);
  db.clubChatMessage.findMany.mockResolvedValue([]);
  db.clubChatMessage.findFirst.mockResolvedValue({ id: "m1", authorAccountId: "a2", pinnedAt: null });
  db.clubChatMessage.updateMany.mockResolvedValue({ count: 1 });
  db.clubChatGroup.findMany.mockResolvedValue([]);
  db.clubChatReport.findMany.mockResolvedValue([]);
  db.clubChatReport.count.mockResolvedValue(0);
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.refusal.mockResolvedValue(null);
  mocks.records.mockResolvedValue([]);
  mocks.attendee.mockResolvedValue({ account: { id: "a1" }, via: "attendee", sessionId: "s1" });
  mocks.signInStep.mockResolvedValue("OK");
  mocks.staff.mockResolvedValue({ id: "u1" });
  mocks.rateLimit.mockResolvedValue({ allowed: true });
  db.clubChatAgreementAcceptance.findUnique.mockResolvedValue({ id: "acc1" });
  db.clubChatJoinRequest.findMany.mockResolvedValue([]);
  db.clubChatJoinRequest.updateMany.mockResolvedValue({ count: 1 });
  db.clubChatGroup.count.mockResolvedValue(1);
  mocks.standing.mockResolvedValue(["PATHFINDER"]);
  mocks.mayHold.mockResolvedValue(true);
  db.clubChatJoinRequest.createMany.mockResolvedValue({ count: 1 });
  db.clubChatJoinRequest.findUnique.mockResolvedValue({ status: "PENDING" });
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

  it.each(memberCalls.filter(([name]) => !["list", "accept", "request"].includes(name)))("%s answers 404 to someone who is not a current member", async (_name, call) => {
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
      data: expect.objectContaining({ deletedAt: expect.any(Date), pinnedAt: null }),
    });
    expect(mocks.db.clubChatMessage.update).toHaveBeenCalledWith({ where: { id: "m1" }, data: { body: "" } });
    mocks.db.clubChatMessage.updateMany.mockResolvedValue({ count: 0 });
    expect((await groupPost(request({ action: "DELETE", messageId: "m9" }), params)).status).toBe(404);
  });

  it("keeps the words of a reported message when the author deletes it, until the report is closed", async () => {
    mocks.db.clubChatReport.count.mockResolvedValue(1);
    expect((await groupPost(request({ action: "DELETE", messageId: "m1" }), params)).status).toBe(200);
    expect(mocks.db.clubChatMessage.update).not.toHaveBeenCalled();
  });

  it("erases a deleted message when its last open report is closed, and not before", async () => {
    mocks.db.clubChatReport.updateMany.mockResolvedValue({ count: 1 });
    mocks.db.clubChatReport.findUnique.mockResolvedValue({ messageId: "m1" });
    mocks.db.clubChatGroup.findUnique.mockResolvedValue({ id: "g1", ministry: "PATHFINDER", closedAt: null, teensAllowed: false });
    const erase = { where: { id: "m1", deletedAt: { not: null } }, data: { body: "" } };
    const resolve = () => staffGroupPost(request({ action: "RESOLVE_REPORT", reportId: "rp1", status: "RESOLVED" }), params);
    mocks.db.clubChatReport.count.mockResolvedValue(1);
    expect((await resolve()).status).toBe(200);
    expect(mocks.db.clubChatMessage.updateMany).not.toHaveBeenCalledWith(erase);
    mocks.db.clubChatReport.count.mockResolvedValue(0);
    expect((await resolve()).status).toBe(200);
    expect(mocks.db.clubChatMessage.updateMany).toHaveBeenCalledWith(erase);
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

describe("club groups: the usage agreement", () => {
  beforeEach(() => {
    mocks.db.clubChatAgreementAcceptance.findUnique.mockResolvedValue(null);
  });

  it.each(memberCalls.filter(([name]) => ["list", "read", "send", "react", "report"].includes(name)))("%s is refused until the current version is accepted", async (_name, call) => {
    const response = await call();
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("AGREEMENT");
    expectNoWrites();
  });

  it("asks for the newest saved version", async () => {
    mocks.db.clubChatAgreement.findFirst.mockResolvedValue({ version: 3, body: "Synthetic wording, third time." });
    await groupGet(request(), params);
    expect(mocks.db.clubChatAgreementAcceptance.findUnique.mock.lastCall![0].where).toEqual({ accountId_version: { accountId: "a1", version: 3 } });
  });

  it("still lets a member leave or erase their own words", async () => {
    for (const action of [{ action: "LEAVE" }, { action: "DELETE", messageId: "m1" }]) {
      expect((await groupPost(request(action), params)).status).toBe(200);
    }
  });

  it("records acceptance of the shown version only", async () => {
    expect((await listPost(request({ action: "ACCEPT_AGREEMENT", version: 2 }))).status).toBe(409);
    expect(mocks.db.clubChatAgreementAcceptance.upsert).not.toHaveBeenCalled();
    expect((await listPost(request({ action: "ACCEPT_AGREEMENT", version: 1 }))).status).toBe(200);
    expect(mocks.db.clubChatAgreementAcceptance.upsert.mock.calls[0]![0].create).toEqual({ accountId: "a1", version: 1 });
  });
});

describe("club groups: asking to join", () => {
  const ask = () => listPost(request({ action: "REQUEST", groupId: "g2", version: 1 }));
  beforeEach(() => {
    // No earlier request to reopen.
    mocks.db.clubChatJoinRequest.updateMany.mockResolvedValue({ count: 0 });
    mocks.db.clubChatMembership.findMany.mockResolvedValue([]);
    mocks.db.clubChatGroup.findMany.mockResolvedValue([{ id: "g2", name: "Directors", description: "Synthetic" }]);
  });

  it("stores only the group and account, for a group of a ministry the account has a role in", async () => {
    expect((await ask()).status).toBe(200);
    expect(mocks.db.clubChatJoinRequest.createMany.mock.calls[0]![0].data).toEqual([{ groupId: "g2", accountId: "a1", requestedAt: expect.any(Date) }]);
    expect(mocks.db.clubChatGroup.findMany.mock.calls[0]![0].where).toMatchObject({ closedAt: null, ministry: { in: ["PATHFINDER"] } });
    expect(mocks.db.clubChatGroup.findMany.mock.calls[0]![0].select).toEqual({ id: true, name: true, description: true });
  });

  it("shows nothing to an account without a club role", async () => {
    mocks.standing.mockResolvedValue([]);
    expect((await ask()).status).toBe(404);
    expectNoWrites();
  });

  it.each([
    ["declined", () => mocks.db.clubChatJoinRequest.findMany.mockResolvedValue([{ groupId: "g2", status: "DECLINED", group: { name: "Directors", ministry: "PATHFINDER" } }])],
    ["removed", () => mocks.db.clubChatMembership.findMany.mockResolvedValue([{ groupId: "g2", removedAt: new Date(), leftAt: null, group: { name: "Directors", ministry: "PATHFINDER" } }])],
  ])("refuses someone who was %s", async (_label, arrange) => {
    arrange();
    mocks.db.clubChatGroup.findMany.mockResolvedValue([]);
    expect((await ask()).status).toBe(403);
    expectNoWrites();
  });

  it("lets staff decline, and marks a request approved when the member is added", async () => {
    mocks.db.clubChatGroup.findUnique.mockResolvedValue({ id: "g1", ministry: "ADVENTURER", closedAt: null });
    mocks.db.clubChatJoinRequest.updateMany.mockResolvedValue({ count: 1 });
    expect((await staffGroupPost(request({ action: "DECLINE_REQUEST", requestId: "r1" }), params)).status).toBe(200);
    expect(mocks.db.clubChatJoinRequest.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: "r1", groupId: "g1", status: "PENDING" }, data: { status: "DECLINED" } });
    mocks.db.attendeeAccount.findUnique.mockResolvedValue({ id: "a1", email: "dana@example.test", displayName: "Dana Reyes" });
    mocks.db.clubChatMembership.upsert.mockResolvedValue({ id: "cm1" });
    expect((await staffGroupPost(request({ action: "ADD_MEMBER", email: "dana@example.test", personId: "p1", role: "MEMBER" }), params)).status).toBe(200);
    expect(mocks.eligibility.mock.lastCall![1]).toEqual({ personId: "p1", accountEmail: "dana@example.test", ministry: "ADVENTURER" });
    expect(mocks.db.clubChatJoinRequest.updateMany.mock.lastCall![0]).toMatchObject({ where: { groupId: "g1", accountId: "a1" }, data: { status: "APPROVED" } });
  });
});

describe("club groups: decisions told to an account", () => {
  const removed = () => mocks.db.clubChatMembership.findMany.mockResolvedValue([
    { groupId: "g2", personId: "p7", removedAt: new Date(), leftAt: null, group: { name: "Directors", ministry: "PATHFINDER" } },
  ]);
  beforeEach(() => {
    removed();
    mocks.db.clubChatGroup.findMany.mockResolvedValue([]);
  });

  it("tells nothing to anyone shown under 18", async () => {
    mocks.standing.mockResolvedValue(null);
    await expect(getClubChatHome("a1")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await hasClubChatNoticeOrRequest("a1")).toBe(false);
    expect(mocks.standing.mock.calls[0]![1]).toEqual(["p7"]);
  });

  it("names the group only while a role in its ministry is held, and sends no agreement with only a notice", async () => {
    expect(await getClubChatHome("a1")).toMatchObject({ agreement: null, notices: [{ groupName: "Directors", kind: "REMOVED" }] });
    for (const roles of [[], ["ADVENTURER"]]) {
      mocks.standing.mockResolvedValue(roles);
      const home = await getClubChatHome("a1");
      expect(home.notices).toEqual([{ groupName: null, kind: "REMOVED" }]);
      expect(JSON.stringify(home)).not.toContain("Directors");
    }
  });

  it("gathers no records for an account with no decision and no possible role", async () => {
    mocks.db.clubChatMembership.findMany.mockResolvedValue([]);
    mocks.mayHold.mockResolvedValue(false);
    expect(await hasClubChatNoticeOrRequest("a1")).toBe(false);
    expect(mocks.standing).not.toHaveBeenCalled();
  });

  it("does not report a request as sent over a decision that landed meanwhile", async () => {
    mocks.db.clubChatMembership.findMany.mockResolvedValue([]);
    mocks.db.clubChatGroup.findMany.mockResolvedValue([{ id: "g2", name: "Directors", description: "" }]);
    mocks.db.clubChatJoinRequest.updateMany.mockResolvedValue({ count: 0 });
    mocks.db.clubChatJoinRequest.findUnique.mockResolvedValue({ status: "DECLINED" });
    expect((await listPost(request({ action: "REQUEST", groupId: "g2", version: 1 }))).status).toBe(409);
    expect(mocks.db.clubChatJoinRequest.updateMany.mock.calls[0]![0].where).toMatchObject({ status: "APPROVED" });
    expect(mocks.db.clubChatJoinRequest.upsert).not.toHaveBeenCalled();
  });
});

describe("club groups: saving the agreement", () => {
  const save = (extra: Record<string, unknown> = {}) => agreementPost(request({ version: 1, baseAppealText: DEFAULT_APPEAL_TEXT, body: "A synthetic agreement for testing.", appealText: "Write to the synthetic office.", ...extra }));
  beforeEach(() => {
    mocks.db.platformSettings.updateMany.mockResolvedValue({ count: 1 });
  });

  it("saves over what the editor was showing", async () => {
    expect((await save()).status).toBe(200);
  });

  it("answers 409 to an appeal text changed by someone else, before or during the save", async () => {
    expect((await save({ baseAppealText: "An older synthetic text." })).status).toBe(409);
    expect(mocks.db.platformSettings.updateMany).not.toHaveBeenCalled();
    mocks.db.platformSettings.updateMany.mockResolvedValue({ count: 0 });
    expect((await save()).status).toBe(409);
  });

  it("answers 409 to the second of two new wordings", async () => {
    mocks.db.clubChatAgreement.create.mockRejectedValue(Object.assign(new Error("duplicate"), { code: "P2002" }));
    expect((await save()).status).toBe(409);
  });
});
