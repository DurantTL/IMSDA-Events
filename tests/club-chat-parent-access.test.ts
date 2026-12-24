import { beforeEach, describe, expect, it, vi } from "vitest";

/** A parent's private link: allow, withdraw, read. Synthetic ids only. */
const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn() });
  const db = {
    platformSettings: model(), youthAccount: model(), messageOutbox: model(), clubChatGroup: model(), clubChatMembership: model(),
    clubChatMessage: model(), clubChatJoinRequest: model(), clubChatPushSubscription: model(), $transaction: vi.fn(),
  };
  return { db, eligibility: vi.fn(), audit: vi.fn(), rateLimit: vi.fn() };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/rate-limit/service", () => ({ checkYouthApprovalRateLimit: mocks.rateLimit }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: (request: Request) => (request.headers.get("origin") === "https://elsewhere.test" ? Response.json({}, { status: 403 }) : null),
}));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value, openBirthDateOrLocked: (value: string) => ({ locked: false, birthDate: value }) }));

import { POST } from "@/app/api/public/youth-approval/[token]/club-chat/route";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { PARENT_PERMISSION_VERSION } from "@/modules/club-chat/domain";
import { allowClubChat, getParentChat, readParentGroup, withdrawClubChat } from "@/modules/club-chat/parent-access";

const NOW = new Date("2027-01-15T18:00:00Z");
const on = { clubChatEnabled: true, clubChatTeensEnabled: true, youthAccountsEnabled: true };
const youth = (extra: Record<string, unknown> = {}) => ({
  id: "y1", accountId: "a1", organizationId: "c1", sealedBirthDate: "2012-03-01", approvedAt: new Date("2027-01-01"), declinedAt: null, switchedOffAt: null,
  linkExpiresAt: null, person: null, organization: { name: "Sample Club" }, account: { displayName: "Jamie Testcase" },
  chatPermissionAt: new Date("2027-01-02"), chatPermissionVersion: PARENT_PERMISSION_VERSION, chatPermissionWithdrawnAt: null, ...extra,
});
const joined = new Date("2027-01-03T00:00:00Z");
const membership = { personId: "p1", accountEmail: "teen@example.test", addedAt: new Date("2027-01-10T00:00:00Z"), firstAddedAt: joined, group: { id: "g1", name: "Sample group", ministry: "PATHFINDER", teensAllowed: true } };
let row = youth();

beforeEach(() => {
  vi.resetAllMocks();
  const db = mocks.db;
  row = youth();
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.platformSettings.findUnique.mockResolvedValue(on);
  db.youthAccount.findUnique.mockImplementation(async ({ where }: { where: { tokenHash?: string; id?: string } }) => (where.id || where.tokenHash === hashOpaqueToken("good") ? row : null));
  db.youthAccount.updateMany.mockResolvedValue({ count: 1 });
  db.clubChatMembership.findMany.mockImplementation(async ({ select }: { select: Record<string, unknown> }) => (select.group ? [membership] : [{ groupId: "g1" }]));
  db.clubChatMessage.findMany.mockResolvedValue([
    { id: "m2", body: "Hidden words", createdAt: new Date("2027-01-05"), deletedAt: new Date("2027-01-06"), hiddenAt: null, author: { displayName: "Alex Example" } },
    { id: "m1", body: "Synthetic words", createdAt: new Date("2027-01-04"), deletedAt: null, hiddenAt: null, author: { displayName: "Alex Example" } },
  ]);
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.rateLimit.mockResolvedValue({ allowed: true });
});

describe("a parent's club chat permission", () => {
  it("records the wording version and time, keeping memberships while a permission is current", async () => {
    await allowClubChat("good", PARENT_PERMISSION_VERSION, NOW);
    expect(mocks.db.youthAccount.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { chatPermissionAt: NOW, chatPermissionVersion: PARENT_PERMISSION_VERSION, chatPermissionWithdrawnAt: null } }));
    expect(mocks.db.clubChatMembership.updateMany).not.toHaveBeenCalled();
    await expect(allowClubChat("good", PARENT_PERMISSION_VERSION + 1, NOW)).rejects.toThrow("wording has changed");
  });

  it("does not put a child back in a group when a lapsed permission is given again", async () => {
    row = youth({ approvedAt: new Date("2027-01-04") });
    await allowClubChat("good", PARENT_PERMISSION_VERSION, NOW);
    expect(mocks.db.clubChatMembership.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { leftAt: NOW, role: "MEMBER" } }));
  });

  it("withdraws even with every switch off, ending memberships, requests and devices", async () => {
    mocks.db.platformSettings.findUnique.mockResolvedValue({ clubChatEnabled: false, clubChatTeensEnabled: false, youthAccountsEnabled: false });
    expect(await getParentChat("good", NOW)).toMatchObject({ open: false, permitted: true, groups: [] });
    await withdrawClubChat("good", NOW);
    expect(mocks.db.youthAccount.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ chatPermissionWithdrawnAt: NOW }) }));
    expect(mocks.db.clubChatMembership.updateMany).toHaveBeenCalled();
    expect(mocks.db.clubChatJoinRequest.deleteMany).toHaveBeenCalled();
    expect(mocks.db.clubChatPushSubscription.deleteMany).toHaveBeenCalledWith({ where: { accountId: "a1" } });
    await expect(allowClubChat("good", PARENT_PERMISSION_VERSION, NOW)).rejects.toThrow();
  });

  it("reads only the child's groups, from the first join, with no words for deleted messages", async () => {
    const group = await readParentGroup("good", "g1", null, NOW);
    expect(group?.messages.map((message) => message.body)).toEqual(["Synthetic words", ""]);
    expect(mocks.db.clubChatMessage.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { groupId: "g1", minorsNoticed: true, createdAt: { gte: joined } } }));
    expect(await readParentGroup("good", "another-childs-group", null, NOW)).toBeNull();
    mocks.eligibility.mockResolvedValue({ eligible: false, reason: "NO_CLUB_ROLE" });
    expect(await readParentGroup("good", "g1", null, NOW)).toBeNull();
  });

  it("refuses an unknown or replaced link, and a child who has turned 18", async () => {
    await expect(readParentGroup("wrong", "g1", null, NOW)).rejects.toThrow();
    row = youth({ sealedBirthDate: "2009-01-01" });
    await expect(readParentGroup("good", "g1", null, NOW)).rejects.toThrow();
    await expect(withdrawClubChat("good", NOW)).rejects.toThrow();
  });

  it("keeps the earlier link only until the newer email has been sent", async () => {
    mocks.db.youthAccount.findFirst.mockResolvedValue({ ...youth(), parentMessageId: "msg-2" });
    mocks.db.messageOutbox.findUnique.mockResolvedValue({ status: "FAILED" });
    expect(await getParentChat("earlier", NOW)).toMatchObject({ permitted: true });
    expect(mocks.db.youthAccount.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { previousTokenHash: hashOpaqueToken("earlier") } }));
    mocks.db.messageOutbox.findUnique.mockResolvedValue({ status: "SENT" });
    await expect(getParentChat("earlier", NOW)).rejects.toThrow();
  });
});

describe("the parent route", () => {
  const send = (token: string, body: unknown, origin?: string) => POST(
    new Request("https://events.test/api", { method: "POST", body: JSON.stringify(body), headers: origin ? { origin } : {} }),
    { params: Promise.resolve({ token }) },
  );

  it("allows and withdraws on a good link, and refuses a bad one, another origin and too many tries", async () => {
    expect((await send("good", { action: "allow", version: PARENT_PERMISSION_VERSION })).status).toBe(200);
    expect((await send("good", { action: "withdraw" })).status).toBe(200);
    expect((await send("wrong", { action: "withdraw" })).status).toBeGreaterThanOrEqual(400);
    expect((await send("good", { action: "withdraw" }, "https://elsewhere.test")).status).toBe(403);
    expect((await send("good", { action: "other" })).status).toBe(400);
    mocks.rateLimit.mockResolvedValue({ allowed: false });
    expect((await send("good", { action: "withdraw" })).status).toBe(429);
  });
});
