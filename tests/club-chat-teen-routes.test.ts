import { beforeEach, describe, expect, it, vi } from "vitest";

/** The group safety rule through the member route, and a teen emailing their parent. Synthetic ids only. */
const mocks = vi.hoisted(() => {
  const model = () => ({ findUnique: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() });
  const db = {
    platformSettings: model(), clubChatGroup: model(), clubChatMembership: model(), clubChatMessage: model(), clubChatReaction: model(),
    clubChatAgreement: model(), clubChatAgreementAcceptance: model(), youthAccount: model(), $transaction: vi.fn(),
  };
  return { db, eligibility: vi.fn(), queue: vi.fn(), resend: vi.fn(), mailbox: vi.fn() };
});

vi.mock("@/modules/profile-photos/shared-photos", () => ({ sharedPhotoVersions: async () => new Map() }));
vi.mock("server-only", () => ({}));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrNull: (value: string | null) => value, openBirthDateOrLocked: (value: string) => ({ locked: false, birthDate: value }) }));
vi.mock("next/server", () => ({ after: () => undefined }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.db }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: <T>(handler: T) => handler }));
vi.mock("@/modules/club-chat/eligibility", () => ({ clubChatEligibility: mocks.eligibility, clubChatAccountRefusal: vi.fn() }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: async () => ({ account: { id: "a1" }, via: "attendee", sessionId: "s1" }) }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: async () => "OK" }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/club-forms/submission-alert", () => ({ deliverClubFormSubmittedEmails: vi.fn() }));
vi.mock("@/modules/youth-accounts/email", () => ({ queueYouthParentEmail: mocks.queue }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubChatRateLimit: async () => ({ allowed: true }), checkYouthResendRateLimit: mocks.resend, checkYouthParentEmailRateLimit: mocks.mailbox }));

import { POST } from "@/app/api/attendee/club-chat/[groupId]/route";
import { getChatConversation, listChatGroups } from "@/modules/club-chat/repository";
import { askParentForClubChat } from "@/modules/club-chat/teen-ask";

const on = { clubChatEnabled: true, clubChatTeensEnabled: true, youthAccountsEnabled: true };
const request = new Request("https://events.test/api");
const post = (body: unknown) => POST(new Request("https://events.test/api", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ groupId: "g1" }) });
const send = () => post({ action: "SEND", body: "Hello" });
const react = () => post({ action: "REACT", messageId: "m1", reaction: "like", on: true });
const teenRow = { accountId: "a3", account: { youthAccount: { sealedBirthDate: null } } };
const people = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `cm${index + 1}`, accountId: `a${index + 1}`, personId: `p${index + 1}`, accountEmail: `m${index}@example.test` }));

function group(memberCount: number) {
  mocks.db.clubChatMembership.findMany.mockImplementation(async ({ where }: { where: { account?: unknown } }) => (where.account ? [teenRow] : people(memberCount)));
}

beforeEach(() => {
  vi.resetAllMocks();
  const db = mocks.db;
  db.$transaction.mockImplementation(async (run: (tx: typeof db) => unknown) => run(db));
  db.platformSettings.findUnique.mockResolvedValue(on);
  db.clubChatMembership.findFirst.mockResolvedValue({
    id: "cm1", personId: "p1", accountEmail: "m0@example.test", role: "MEMBER", mutedAt: null, addedAt: new Date(), firstAddedAt: new Date(),
    group: { id: "g1", name: "Sample", description: "", ministry: "PATHFINDER", announcementsOnly: false, closedAt: null, teensAllowed: true },
  });
  db.clubChatMembership.count.mockImplementation(async ({ where }: { where: { id?: { in: string[] } } }) => where.id?.in.length ?? 3);
  db.clubChatMessage.findFirst.mockResolvedValue({ id: "m1", authorAccountId: "a2", pinnedAt: null });
  db.clubChatAgreementAcceptance.findUnique.mockResolvedValue({ id: "acc" });
  db.youthAccount.findUnique.mockResolvedValue(null);
  mocks.eligibility.mockResolvedValue({ eligible: true });
  mocks.resend.mockResolvedValue({ allowed: true });
  mocks.mailbox.mockResolvedValue({ allowed: true });
  group(3);
});

describe("posting in a group with a member under 18", () => {
  it("refuses a message and a reaction below three members", async () => {
    group(2);
    expect((await send()).status).toBe(403);
    expect((await react()).status).toBe(403);
    expect(mocks.db.clubChatMessage.create).not.toHaveBeenCalled();
    expect(mocks.db.clubChatReaction.upsert).not.toHaveBeenCalled();
  });

  it("allows both with three, writing with the group's row taken", async () => {
    expect((await send()).status).toBe(200);
    expect((await react()).status).toBe(200);
    expect(mocks.db.clubChatGroup.updateMany).toHaveBeenCalledTimes(2);
    expect(mocks.db.clubChatMessage.create).toHaveBeenCalled();
  });

  it("writes nothing when a counted member left before the write", async () => {
    mocks.db.clubChatMembership.count.mockResolvedValue(2);
    expect((await send()).status).toBe(403);
    expect(mocks.db.clubChatMessage.create).not.toHaveBeenCalled();
  });

  it("ignores teens while the teen switch is off", async () => {
    mocks.db.platformSettings.findUnique.mockResolvedValue({ ...on, clubChatTeensEnabled: false });
    group(2);
    expect((await send()).status).toBe(200);
  });
});

describe("messages posted while the group had no under-18 notice", () => {
  type Stored = { id: string; body: string; createdAt: Date; minorsNoticed: boolean };
  const joined = new Date("2027-01-01T00:00:00Z");
  let store: Stored[] = [];
  let teensAllowed = true;
  const author = { displayName: "Alex Example" };
  const visible = (where: { minorsNoticed?: boolean; createdAt?: { gte?: Date } }) => store
    .filter((row) => where.minorsNoticed === undefined || row.minorsNoticed === where.minorsNoticed)
    .filter((row) => !where.createdAt?.gte || row.createdAt >= where.createdAt.gte)
    .map((row) => ({ ...row, author, authorAccountId: "a2", deletedAt: null, hiddenAt: null, pinnedAt: null, replyTo: null, reactions: [], reports: [] }))
    .reverse();

  beforeEach(() => {
    store = [];
    teensAllowed = true;
    const db = mocks.db;
    const membership = () => ({
      id: "cm1", personId: "p1", accountEmail: "m0@example.test", role: "MEMBER", mutedAt: null, lastReadAt: null, addedAt: joined, firstAddedAt: joined,
      group: { id: "g1", name: "Sample", description: "", ministry: "PATHFINDER", announcementsOnly: false, closedAt: null, teensAllowed, messages: visible({}).slice(0, 1) },
    });
    db.clubChatMembership.findFirst.mockImplementation(async () => membership());
    db.clubChatMembership.findMany.mockImplementation(async ({ where, select }: { where: { account?: unknown; accountId?: string }; select?: { group?: unknown } }) => (
      select?.group ? [membership()] : where.account ? [teenRow] : people(3)));
    db.clubChatMessage.create.mockImplementation(async ({ data }: { data: Omit<Stored, "id" | "createdAt"> }) => {
      store.push({ id: `m${store.length + 1}`, body: data.body, minorsNoticed: data.minorsNoticed, createdAt: new Date(joined.getTime() + (store.length + 1) * 1000) });
    });
    db.clubChatMessage.findMany.mockImplementation(async ({ where }: { where: { pinnedAt?: unknown; minorsNoticed?: boolean } }) => (where.pinnedAt ? [] : visible(where)));
    db.clubChatMessage.findFirst.mockImplementation(async ({ where }: { where: object }) => visible(where)[0] ?? null);
    db.clubChatMessage.count.mockImplementation(async ({ where }: { where: { minorsNoticed?: boolean } }) => visible({ minorsNoticed: where.minorsNoticed }).length);
    // The viewer is the teen.
    db.youthAccount.findUnique.mockResolvedValue({ sealedBirthDate: "2012-03-01", chatAgreementVersion: 1 });
  });

  const post = async (text: string) => expect((await post_({ action: "SEND", body: text })).status).toBe(200);
  const post_ = (body: unknown) => POST(new Request("https://events.test/api", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ groupId: "g1" }) });

  it.each([
    ["the teen switch is off", () => mocks.db.platformSettings.findUnique.mockResolvedValue({ ...on, clubChatTeensEnabled: false })],
    ["youth accounts are off", () => mocks.db.platformSettings.findUnique.mockResolvedValue({ ...on, youthAccountsEnabled: false })],
    ["Teens may join is off", () => { teensAllowed = false; }],
  ])("stay out of a teen's reading and previews after %s", async (_case, turnOff) => {
    await post("With the notice");
    turnOff();
    await post("Adults only words");
    mocks.db.platformSettings.findUnique.mockResolvedValue(on);
    teensAllowed = true;

    expect(store.map((row) => row.minorsNoticed)).toEqual([true, false]);
    const conversation = await getChatConversation("a1", "g1");
    expect(conversation.messages.map((message) => message.body)).toEqual(["With the notice"]);
    const [summary] = await listChatGroups("a1");
    expect(summary?.preview).toBe("Alex Example: With the notice");
    expect(summary?.unread).toBe(1);
  });
});

describe("a teen emailing their parent", () => {
  beforeEach(() => {
    mocks.db.youthAccount.findUnique.mockResolvedValue({ id: "y1", parentEmail: "parent@example.test", person: null, organization: null, account: { displayName: "Jamie Testcase" } });
    mocks.queue.mockResolvedValue("msg-1");
  });

  it("queues a club chat email, limited by the real request, the account and the mailbox", async () => {
    await askParentForClubChat("a1", request);
    expect(mocks.resend).toHaveBeenCalledWith(request, "a1");
    expect(mocks.mailbox).toHaveBeenCalledWith("parent@example.test");
    expect(mocks.queue).toHaveBeenCalledWith(mocks.db, expect.objectContaining({ purpose: "club-chat", parentEmail: "parent@example.test" }));
  });

  it("says so when nothing was queued, or when there were too many", async () => {
    mocks.queue.mockResolvedValue(null);
    await expect(askParentForClubChat("a1", request)).rejects.toThrow("could not be sent");
    mocks.mailbox.mockResolvedValue({ allowed: false });
    await expect(askParentForClubChat("a1", request)).rejects.toThrow("a lot lately");
  });
});
