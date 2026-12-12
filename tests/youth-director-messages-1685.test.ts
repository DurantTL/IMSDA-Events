import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1685: messages from the youth director to families who agreed to direct contact, through the real routes, access
 * check, audience rules, send transaction and audit entry; only the staff session, the database, the delivery worker and
 * the rate limiter are stubbed. Synthetic data only (every address ends in .example).
 */
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  writeAuditLog: vi.fn(),
  youthGrantFindFirst: vi.fn(),
  processQueue: vi.fn(),
  rateAllowed: true,
  crossOrigin: null as Response | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => mocks.crossOrigin }));
vi.mock("@/modules/rate-limit/service", () => ({ checkYouthMessagesRateLimit: async () => ({ allowed: mocks.rateAllowed }) }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processQueue }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: () => true,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "no-reply@events.example", replyTo: null }),
}));
vi.mock("@/modules/system-admin/branding", () => ({ loadBranding: async () => ({ productName: "IMSDA Events" }) }));
vi.mock("@/modules/communications/email-preferences-repository", () => ({
  loadAnnouncementOptOuts: async (_client: unknown, emails: string[]) => emails.filter((email) => email.startsWith("optout")).map((normalizedEmail) => ({ normalizedEmail, scope: "ALL", eventId: null, organizationId: null })),
}));
vi.mock("@/modules/communications/effective-delivery", () => ({
  findActiveAddressSuppressions: async (_client: unknown, emails: string[]) => new Set(emails.filter((email) => email.startsWith("bounced"))),
}));

type Member = {
  id: string; attendeeType: string; classLevel: string; isTlt: boolean; schoolGrade: string; schoolType: string; churchMember: string;
  directContact: string | null; organizationId: string; parents: Array<{ name: string; email: string }>;
};
type Outbox = { recipientEmail: string; templateKey: string; subjectSnapshot: string; bodyTextSnapshot: string; metadata: Record<string, unknown> };

const db = vi.hoisted(() => ({ locks: [] as unknown[], members: [] as unknown[], messages: [] as Array<Record<string, unknown>>, outbox: [] as unknown[], now: new Date() }));

vi.mock("@/lib/prisma", () => {
  const tx = {
    $executeRaw: (...args: unknown[]) => { db.locks.push(args); return Promise.resolve(1); },
    clubRosterMember: { findMany: async () => db.members },
    user: { findUnique: async () => ({ displayName: "Synthetic Director" }) },
    youthAdministratorGrant: { findFirst: (args: unknown) => mocks.youthGrantFindFirst(args) },
    youthDirectorMessage: {
      findUnique: async ({ where }: { where: { requestId: string } }) => db.messages.find((row) => row.requestId === where.requestId) ?? null,
      count: async () => db.messages.length,
      createMany: async ({ data }: { data: Array<Record<string, unknown>> }) => {
        const fresh = data.filter((row) => !db.messages.some((other) => other.requestId === row.requestId));
        db.messages.push(...fresh);
        return { count: fresh.length };
      },
    },
    messageOutbox: { create: async ({ data }: { data: unknown }) => { db.outbox.push(data); return { id: `out-${db.outbox.length}` }; } },
  };
  return { getPrisma: () => ({ ...tx, $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) }) };
});

import { POST as sendRoute } from "@/app/api/admin/youth-directory/messages/route";
import { POST as previewRoute } from "@/app/api/admin/youth-directory/messages/preview/route";
import { resolveYouthMessageAudience } from "@/modules/youth-directory/messages";
import { messageFilters, youthDirectorMessagingEnabled, youthMessageContentHash, youthMessageEmail, youthMessagePreviewSchema, youthMessageSendSchema } from "@/modules/youth-directory/messages-domain";
import { parseYouthQuery } from "@/modules/youth-directory/domain";

const NOW = new Date("2026-11-12T15:00:00Z");

const member = (id: string, extra: Partial<Member> = {}): Member => ({
  id, attendeeType: "YOUTH", classLevel: "EXPLORER", isTlt: false, schoolGrade: "GRADE_7", schoolType: "PUBLIC_SCHOOL", churchMember: "YES",
  directContact: "AGREED", organizationId: "club-a", parents: [{ name: `Parent ${id}`, email: `family-${id}@example.test` }], ...extra,
});

type Who = { id: string; globalRole: "SYSTEM_ADMIN" | null; youthGrant: boolean };
const people: Record<string, Who> = {
  systemAdmin: { id: "admin-1", globalRole: "SYSTEM_ADMIN", youthGrant: false },
  youthAdmin: { id: "youth-1", globalRole: null, youthGrant: true },
  // A Clubs Administrator without the grant, a staff member acting as an Area Coordinator, and any other staff member.
  clubsAdminNoGrant: { id: "clubs-1", globalRole: null, youthGrant: false },
  actingAsAreaCoordinator: { id: "acting-1", globalRole: null, youthGrant: false },
  staffNoRole: { id: "staff-1", globalRole: null, youthGrant: false },
};
const as = (who: Who | null) => mocks.getCurrentSession.mockResolvedValue(who ? { user: { id: who.id, email: `${who.id}@example.test`, displayName: "Synthetic", globalRole: who.globalRole }, sessionId: "s-1" } : { user: null });
const post = (route: typeof sendRoute, body: unknown) => route(new Request("https://events.imsda.test/api/admin/youth-directory/messages", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const sendBody = (extra: Record<string, unknown> = {}) => ({ requestId: "request-0001", familyCount: 10, filters: { grade: "GRADE_7" }, subject: "Fall camp", body: "Join us.", ...extra });
const outbox = () => db.outbox as Outbox[];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.rateAllowed = true;
  mocks.crossOrigin = null;
  vi.stubEnv("YOUTH_DIRECTOR_MESSAGING", "on");
  db.locks = [];
  db.messages = [];
  db.outbox = [];
  db.members = [member("1"), member("2", { directContact: "DECLINED" }), member("3", { directContact: "WITHDRAWN" }), member("4", { directContact: null }), member("5", { schoolGrade: "GRADE_8" })];
  mocks.youthGrantFindFirst.mockImplementation(async ({ where }: { where: { userId: string } }) => (Object.values(people).some((who) => who.id === where.userId && who.youthGrant) ? { id: "grant" } : null));
  mocks.processQueue.mockResolvedValue({ sentIds: [] });
  as(people.youthAdmin);
});

describe("who may preview and send", () => {
  it.each([
    ["a system administrator", "systemAdmin", 200, 201],
    ["an active Youth Admin", "youthAdmin", 200, 201],
    ["a Clubs Administrator without the grant", "clubsAdminNoGrant", 403, 403],
    ["a staff member acting as an Area Coordinator", "actingAsAreaCoordinator", 403, 403],
    ["any other staff member", "staffNoRole", 403, 403],
  ])("%s", async (_label, key, previewStatus, sendStatus) => {
    as(people[key]);
    expect((await post(previewRoute, { filters: {}, subject: "Hi", body: "Hello" })).status).toBe(previewStatus);
    expect((await post(sendRoute, sendBody())).status).toBe(sendStatus);
    expect(outbox().length > 0).toBe(sendStatus === 201);
    if (sendStatus === 403) expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request, a cross-origin request and a rate-limited one, sending nothing", async () => {
    as(null);
    expect((await post(sendRoute, sendBody())).status).toBe(401);
    as(people.youthAdmin);
    mocks.crossOrigin = new Response("no", { status: 403 });
    expect((await post(sendRoute, sendBody())).status).toBe(403);
    mocks.crossOrigin = null;
    mocks.rateAllowed = false;
    expect((await post(sendRoute, sendBody())).status).toBe(429);
    expect(outbox()).toHaveLength(0);
  });

  it("checks access again at send time: a grant removed since the page loaded sends nothing", async () => {
    // The route's own check passes, then the grant is removed before the module's second check.
    mocks.youthGrantFindFirst.mockResolvedValueOnce({ id: "grant" }).mockResolvedValue(null);
    expect((await post(sendRoute, sendBody())).status).toBe(403);
    expect(outbox()).toHaveLength(0);
  });

  it("refuses a send without the previewed family count", async () => {
    const { familyCount, ...withoutCount } = sendBody();
    void familyCount;
    expect((await post(sendRoute, withoutCount)).status).toBe(400);
    expect((await post(sendRoute, sendBody({ familyCount: -1 }))).status).toBe(400);
    expect(outbox()).toHaveLength(0);
  });

  it("refuses extra fields and unusable text", async () => {
    expect((await post(sendRoute, sendBody({ recipients: ["x@example.test"] }))).status).toBe(400);
    expect((await post(sendRoute, sendBody({ subject: "  " }))).status).toBe(400);
    expect((await post(sendRoute, sendBody({ requestId: "x" }))).status).toBe(400);
    expect((await post(sendRoute, "not json")).status).toBe(400);
    expect(outbox()).toHaveLength(0);
  });
});

describe("the messaging switch", () => {
  it.each([["unset", undefined], ["empty", ""], ["On", "On"], ["true", "true"], ["1", "1"], [" on", " on"]])("is off when the setting is %s: preview and send refuse and send nothing", async (_label, value) => {
    if (value === undefined) vi.stubEnv("YOUTH_DIRECTOR_MESSAGING", ""); else vi.stubEnv("YOUTH_DIRECTOR_MESSAGING", value);
    const preview = await post(previewRoute, { filters: {}, subject: "Hi", body: "Hello" });
    expect(preview.status).toBe(403);
    expect(await preview.json()).toMatchObject({ error: "MESSAGING_OFF", message: "Messaging to families is not switched on yet." });
    const send = await post(sendRoute, sendBody({ filters: {} }));
    expect(send.status).toBe(403);
    expect(outbox()).toHaveLength(0);
    expect(db.messages).toHaveLength(0);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect(mocks.processQueue).not.toHaveBeenCalled();
  });

  it("is on only for the exact string on", async () => {
    expect(youthDirectorMessagingEnabled({ YOUTH_DIRECTOR_MESSAGING: "on" })).toBe(true);
    expect(youthDirectorMessagingEnabled({ YOUTH_DIRECTOR_MESSAGING: "ON" })).toBe(false);
    expect(youthDirectorMessagingEnabled({})).toBe(false);
    expect((await post(previewRoute, { filters: {}, subject: "Hi", body: "Hello" })).status).toBe(200);
  });
});

describe("the audience: agreed families only", () => {
  it("reaches only agreed youth in the group, whatever consent filter is asked for", async () => {
    const audience = await resolveYouthMessageAudience((await import("@/lib/prisma")).getPrisma() as never, messageFilters(parseYouthQuery({ directContact: "DECLINED" }).filters), NOW);
    expect(audience.youthInGroup).toBe(5);
    expect(audience.youthAgreed).toBe(2);
    expect(audience.recipients.map((recipient) => recipient.email)).toEqual(["family-1@example.test", "family-5@example.test"]);
  });

  it("applies the group's filters", async () => {
    const audience = await resolveYouthMessageAudience((await import("@/lib/prisma")).getPrisma() as never, parseYouthQuery({ grade: "GRADE_7" }).filters, NOW);
    expect(audience.recipients.map((recipient) => recipient.email)).toEqual(["family-1@example.test"]);
    expect(audience.youthInGroup).toBe(4);
  });

  it("counts a family once, skips bad addresses, and leaves out opt-outs and bounced addresses", async () => {
    db.members = [
      member("1", { parents: [{ name: "A", email: "Shared@Example.test" }, { name: "B", email: "not-an-address" }] }),
      member("2", { parents: [{ name: "A", email: "shared@example.test" }] }),
      member("3", { parents: [{ name: "C", email: "optout@example.test" }] }),
      member("4", { parents: [{ name: "D", email: "bounced@example.test" }] }),
      member("5", { parents: [] }),
    ];
    const audience = await resolveYouthMessageAudience((await import("@/lib/prisma")).getPrisma() as never, parseYouthQuery({}).filters, NOW);
    expect(audience.recipients.map((recipient) => recipient.email)).toEqual(["shared@example.test"]);
    expect(audience.skipped).toBe(2);
    expect(audience.youthWithoutAddress).toBe(1);
  });
});

describe("previewing", () => {
  it("returns counts and the words as sent, never an address or a name", async () => {
    const response = await post(previewRoute, { filters: { grade: "GRADE_7" }, subject: "Fall camp", body: "Join us." });
    const text = await response.text();
    const { preview } = JSON.parse(text) as { preview: Record<string, unknown> };
    expect(preview).toMatchObject({ familyCount: 1, youthReached: 1, youthNotAgreed: 3, youthWithoutEmail: 0, leftOutCount: 0 });
    expect(text).not.toMatch(/example\.test|Parent \d|@/);
    expect(text).toContain("Youth director: Fall camp");
    expect(outbox()).toHaveLength(0);
    expect(db.messages).toHaveLength(0);
  });
});

describe("sending", () => {
  it("queues one ordinary outbox row per agreed family, then tries to deliver them", async () => {
    const response = await post(sendRoute, sendBody({ filters: {} }));
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ result: { familyCount: 2, replayed: false } });
    expect(outbox().map((row) => row.recipientEmail)).toEqual(["family-1@example.test", "family-5@example.test"]);
    expect(outbox()[0]).toMatchObject({ templateKey: "YOUTH_DIRECTOR_MESSAGE", eventId: null, status: "PENDING", subjectSnapshot: "Youth director: Fall camp" });
    expect(mocks.processQueue).toHaveBeenCalledTimes(1);
  });

  it("honours consent removed after the preview: the family is left out at send time", async () => {
    expect(await (await post(previewRoute, { filters: {}, subject: "Hi", body: "Hello" })).json()).toMatchObject({ preview: { familyCount: 2 } });
    db.members = [member("1", { directContact: "WITHDRAWN" }), member("5")];
    expect(await (await post(sendRoute, sendBody({ filters: {} }))).json()).toMatchObject({ result: { familyCount: 1 } });
    expect(outbox().map((row) => row.recipientEmail)).toEqual(["family-5@example.test"]);
  });

  it("records which roster youth each email is for, so delivery can check consent again", async () => {
    await post(sendRoute, sendBody({ filters: {} }));
    expect(outbox().map((row) => row.metadata.rosterMemberIds)).toEqual([["1"], ["5"]]);
  });

  it("refuses when the group grew since the preview, queueing nothing", async () => {
    const response = await post(sendRoute, sendBody({ filters: {}, familyCount: 1 }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ message: "The group changed. Preview again." });
    expect(outbox()).toHaveLength(0);
    expect(db.messages).toHaveLength(0);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
    expect(mocks.processQueue).not.toHaveBeenCalled();
  });

  it("sends when the group is the same size or smaller than the preview showed", async () => {
    expect((await post(sendRoute, sendBody({ filters: {}, familyCount: 2 }))).status).toBe(201);
    db.outbox = [];
    db.messages = [];
    db.members = [member("1", { directContact: "WITHDRAWN" }), member("5")];
    const smaller = await post(sendRoute, sendBody({ filters: {}, familyCount: 2, requestId: "request-0002" }));
    expect(smaller.status).toBe(201);
    expect(await smaller.json()).toMatchObject({ result: { familyCount: 1 } });
  });

  it("takes the send lock before it counts the day's messages", async () => {
    await post(sendRoute, sendBody({ filters: {} }));
    expect(db.locks).toHaveLength(1);
    expect(String((db.locks[0] as string[][])[0]?.join(" "))).toContain("pg_advisory_xact_lock");
  });

  it("sends nothing when no agreed family can be reached", async () => {
    db.members = [member("1", { directContact: "DECLINED" }), member("2", { directContact: null })];
    const response = await post(sendRoute, sendBody({ filters: {} }));
    expect(response.status).toBe(422);
    expect(outbox()).toHaveLength(0);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("answers a repeat of the same request with the first result and queues nothing more; another message under the same id is refused", async () => {
    await post(sendRoute, sendBody({ filters: {} }));
    const again = await post(sendRoute, sendBody({ filters: {} }));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ result: { familyCount: 2, replayed: true } });
    expect(outbox()).toHaveLength(2);
    expect((await post(sendRoute, sendBody({ filters: {}, body: "Something else." }))).status).toBe(409);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
  });

  it("stops at five messages in 24 hours", async () => {
    db.messages = Array.from({ length: 5 }, (_, index) => ({ requestId: `earlier-${index}`, contentHash: "x", id: `m${index}`, recipientCount: 1, skippedCount: 0 }));
    const response = await post(sendRoute, sendBody());
    expect(response.status).toBe(429);
    expect(outbox()).toHaveLength(0);
  });

  it("audits ids, counts and the fixed filter choices only: no address, name or message text", async () => {
    await post(sendRoute, sendBody({ subject: "Secret subject words", body: "Secret body words." }));
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
    const entry = mocks.writeAuditLog.mock.calls[0]![0] as { action: string; actorUserId: string; summary: string; metadata: Record<string, unknown> };
    expect(entry).toMatchObject({ action: "YOUTH_DIRECTOR_MESSAGE_SENT", actorUserId: "youth-1", metadata: { actorRole: "YOUTH_ADMINISTRATOR", recipients: 1, youthReached: 1, youthNotAgreed: 3, filters: { grade: "GRADE_7" } } });
    const printed = JSON.stringify(entry);
    expect(printed).not.toMatch(/@|example\.test|Parent|Secret/);
  });
});

describe("the message rules", () => {
  it("ignores a consent filter and anything that is not a directory choice", () => {
    const parsed = youthMessagePreviewSchema.parse({ filters: { directContact: "DECLINED", grade: "GRADE_7", club: "bad id!", extra: "x" }, subject: "A", body: "B" });
    expect(parsed.filters).toMatchObject({ grade: "GRADE_7", directContact: null, club: null });
  });

  it("tidies the subject and body, and tells different content or groups apart by hash", () => {
    const parsed = youthMessageSendSchema.parse(sendBody({ subject: "  Fall   camp ", body: "Line one  \r\n\r\n\r\n\r\nLine two" }));
    expect(parsed.subject).toBe("Fall camp");
    expect(parsed.body).toBe("Line one\n\nLine two");
    const base = { subject: "A", body: "B", filters: parseYouthQuery({}).filters };
    expect(youthMessageContentHash(base)).toBe(youthMessageContentHash({ ...base, subject: " A " }));
    expect(youthMessageContentHash(base)).not.toBe(youthMessageContentHash({ ...base, body: "C" }));
    expect(youthMessageContentHash(base)).not.toBe(youthMessageContentHash({ ...base, filters: parseYouthQuery({ grade: "GRADE_7" }).filters }));
  });

  it("closes the text with who sent it, why the family got it and how to stop", () => {
    const email = youthMessageEmail({ subject: "Hi", body: "Hello", senderName: "Synthetic Director", productName: "IMSDA Events" });
    expect(email.bodyText).toContain("Sent by Synthetic Director for the conference youth ministry through IMSDA Events.");
    expect(email.bodyText).toContain("stops all announcements and reminders from the conference, not only these messages");
    expect(email.bodyText).toContain("ask your club director to remove the direct-contact choice");
    expect(email.bodyText).not.toMatch(/account profile|any time/i);
    // The "why you got this" sentence is the layout's line, so it is not said twice.
    expect(email.bodyText).not.toContain("You got this because");
  });
});
