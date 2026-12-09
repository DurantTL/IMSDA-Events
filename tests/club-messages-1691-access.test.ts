import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may preview and send a club message, and what a send does (#1691): director, deputy, registrar, reporter, another
 * club's director, an Area Coordinator and staff (with and without an act-as), through the real club access check and the
 * real repository, against an in-memory stand-in for the database that keeps the one-message-a-day and one-per-request
 * unique keys the real tables have. Only sign-in, directory, delivery and database lookups are mocked. Synthetic data only.
 */

type Message = { id: string; organizationId: string; sentOn: string; requestId: string; subject: string; bodyText: string; recipientCount: number; skippedCount: number; createdAt: Date; sentByAccountId: string | null; sentByUserId: string | null; audienceParents: boolean; audienceStaff: boolean; classLevels: string[] };

const db = vi.hoisted(() => ({
  messages: [] as Array<Record<string, unknown>>,
  outbox: [] as Array<Record<string, unknown>>,
  deliveries: [] as Array<Record<string, unknown>>,
  members: [] as Array<Record<string, unknown>>,
  optOuts: [] as Array<Record<string, unknown>>,
  suppressed: [] as Array<Record<string, unknown>>,
}));

const mocks = vi.hoisted(() => {
  const prisma: Record<string, any> = {}; // eslint-disable-line @typescript-eslint/no-explicit-any
  return {
    currentStaffActingContext: vi.fn(),
    getCurrentAttendee: vi.fn(),
    listDirectedClubs: vi.fn(),
    accountNeedsSecondStep: vi.fn(),
    rateLimit: vi.fn(),
    isAccountEmailConfigured: vi.fn(),
    passkeysConfigured: vi.fn(),
    processAccountEmailQueue: vi.fn(),
    writeAuditLog: vi.fn(),
    redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
    notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
    prisma,
  };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: mocks.passkeysConfigured }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubMessagesRateLimit: mocks.rateLimit }));
vi.mock("@/modules/communications/account-email", () => ({
  isAccountEmailConfigured: mocks.isAccountEmailConfigured,
  getAccountEmailSender: () => ({ name: "IMAdventist", address: "events@example.test", replyTo: null }),
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processAccountEmailQueue }));

import ClubMessagesPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/messages/page";
import { POST as SEND } from "@/app/api/attendee/clubs/[organizationId]/messages/route";
import { POST as PREVIEW } from "@/app/api/attendee/clubs/[organizationId]/messages/preview/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/messages";
const json = (body: unknown, path = "") => new Request(`${url}${path}`, {
  method: "POST",
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: JSON.stringify(body),
});
let counter = 0;
const send = (overrides: Record<string, unknown> = {}) => json({
  requestId: `request-${++counter}-abcdef`,
  audience: { parents: true, staff: false },
  subject: "Meeting moved",
  body: "We meet at 6 pm.",
  ...overrides,
});
const preview = (overrides: Record<string, unknown> = {}) => json({ audience: { parents: true, staff: false }, subject: "Meeting moved", body: "We meet at 6 pm.", ...overrides }, "/preview");
const page = async () => renderToStaticMarkup((await ClubMessagesPage(params)) as ReactElement);

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
}

function actingAsDirector(organizationId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
}

const youth = (id: string, classLevel: string, parentEmails: string[]) => ({
  id,
  attendeeType: "YOUTH",
  classLevel,
  person: { firstName: "Kid", lastName: id, normalizedEmail: null },
  contact: null,
  parents: parentEmails.map((email, index) => ({ name: `Parent ${id}-${index + 1}`, email, position: index + 1 })),
});
const adult = (id: string, type: "STAFF" | "ADULT", email: string) => ({
  id,
  attendeeType: type,
  classLevel: null,
  person: { firstName: "Adult", lastName: id, normalizedEmail: null },
  contact: { email },
  parents: [],
});

const nothingQueued = () => {
  expect(db.messages).toHaveLength(0);
  expect(db.outbox).toHaveLength(0);
  expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  expect(mocks.processAccountEmailQueue).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T18:00:00.000Z"));
  db.messages = [];
  db.outbox = [];
  db.deliveries = [];
  db.optOuts = [];
  db.suppressed = [];
  db.members = [
    youth("y1", "RANGER", ["parent.one@example.test", "Parent.Two@Example.test"]),
    youth("y2", "FRIEND", ["parent.one@example.test"]),
    youth("y3", "RANGER", ["not-an-address"]),
    adult("a1", "STAFF", "staff.one@example.test"),
    adult("a2", "ADULT", "adult.one@example.test"),
  ];
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.isAccountEmailConfigured.mockReturnValue(true);
  mocks.passkeysConfigured.mockResolvedValue(false);
  mocks.processAccountEmailQueue.mockResolvedValue({ sentIds: [], rescheduledIds: [] });

  // An in-memory stand-in for the tables this feature touches. Each method does its check and write without awaiting in
  // between, like one statement in the database, so two requests at once see the unique keys the way PostgreSQL does.
  Object.assign(mocks.prisma, {
    $transaction: async (work: (tx: unknown) => unknown) => work(mocks.prisma),
    organization: { findUnique: vi.fn(async () => ({ type: "CLUB", isActive: true, name: "Test Pathfinders", clubKind: "PATHFINDER", parentOrganization: null })) },
    attendeeMfaEnrollment: { findUnique: vi.fn(async () => ({ status: "ACTIVE" })) },
    attendeePasskey: { count: vi.fn(async () => 0) },
    attendeeSession: { findUnique: vi.fn(async () => ({ secondFactorVerifiedAt: new Date() })) },
    clubOptionalFeature: { findUnique: vi.fn(async () => ({ id: "feature-1" })) },
    attendeeAccount: { findUnique: vi.fn(async () => ({ displayName: "Pat Director", email: "Pat.Director@example.test" })), findMany: vi.fn(async () => [{ id: "account-1", displayName: "Pat Director" }]) },
    user: { findUnique: vi.fn(async () => ({ displayName: "Sam Staff" })), findMany: vi.fn(async () => [{ id: "staff-1", displayName: "Sam Staff" }]) },
    clubRosterMember: { findMany: vi.fn(async () => db.members) },
    emailAnnouncementOptOut: { findMany: vi.fn(async () => db.optOuts) },
    emailAddressSuppression: { findMany: vi.fn(async () => db.suppressed) },
    clubMessage: {
      findUnique: vi.fn(async ({ where }: { where: Record<string, Record<string, string>> }) => {
        const key = where.organizationId_sentOn ?? where.organizationId_requestId;
        const field = where.organizationId_sentOn ? "sentOn" : "requestId";
        return (db.messages as Message[]).find((row) => row.organizationId === key.organizationId && row[field as "sentOn"] === key[field]) ?? null;
      }),
      createMany: vi.fn(async ({ data }: { data: Message[] }) => {
        const row = data[0]!;
        const clash = (db.messages as Message[]).some((other) => other.organizationId === row.organizationId && (other.sentOn === row.sentOn || other.requestId === row.requestId));
        if (clash) return { count: 0 };
        db.messages.push({ ...row, createdAt: new Date() });
        return { count: 1 };
      }),
      findMany: vi.fn(async () => [...(db.messages as Message[])].reverse()),
    },
    messageOutbox: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if (db.outbox.some((row) => row.idempotencyKey === data.idempotencyKey)) throw new Error("Unique constraint failed on idempotencyKey");
        const row = { ...data, id: `outbox-${db.outbox.length + 1}` };
        db.outbox.push(row);
        return { id: row.id };
      }),
    },
    clubMessageDelivery: {
      createMany: vi.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => { db.deliveries.push(...data); return { count: data.length }; }),
      findMany: vi.fn(async () => db.deliveries.map((row) => ({ messageId: row.messageId, outboxMessage: { status: "SENT", providerDeliveryStatus: null, recipientName: null } }))),
      count: vi.fn(async () => 0),
    },
  });
});

describe("the page", () => {
  it("is named Club messages", () => {
    expect(metadata.title).toBe("Club messages");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows a club %s the form and the daily limit in words", async (role) => {
    signedInAs(role);
    const html = await page();
    expect(html).toContain("Club messages");
    expect(html).toContain("Parents or guardians");
    expect(html).toContain("Club staff");
    expect(html).toContain("one message a day");
    expect(html).toContain("never their addresses");
  });

  it("lists the history with who sent it, when, the count and how delivery went, never an address", async () => {
    signedInAs("DIRECTOR");
    await SEND(send(), params);
    const html = await page();
    expect(html).toContain("Meeting moved");
    expect(html).toContain("Pat Director");
    expect(html).toContain("2 people");
    expect(html).toContain("2 sent");
    expect(html).toContain("Nov 12, 2026, 12:00 PM CST");
    expect(html).not.toMatch(/example\.test/);
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("is not found for a club %s", async (role) => {
    signedInAs(role);
    await expect(ClubMessagesPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("is not found for a director while the club has not switched it on", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    signedInAs("DIRECTOR");
    await expect(ClubMessagesPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    actingAsDirector();
    await expect(ClubMessagesPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("shows another club's director, an Area Coordinator and staff without an act-as nothing", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect(await ClubMessagesPage(params)).toBeNull();
    signedInAs(null);
    expect(await ClubMessagesPage(params)).toBeNull();
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubMessagesPage(params)).toBeNull();
    expect(mocks.prisma.clubMessage.findMany).not.toHaveBeenCalled();
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });
});

describe("preview and send are checked on the server", () => {
  const attempts: Array<[string, () => Promise<Response>]> = [
    ["preview", () => PREVIEW(preview(), params)],
    ["send", () => SEND(send(), params)],
  ];

  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s preview and send, attributed to their own account", async (role) => {
    signedInAs(role);
    expect((await attempts[0]![1]()).status).toBe(200);
    expect((await attempts[1]![1]()).status).toBe(201);
    expect(db.messages[0]).toMatchObject({ organizationId: "club-1", sentByAccountId: "account-1", sentByUserId: null });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ action: "CLUB_MESSAGE_SENT", metadata: { organizationId: "club-1", actorAttendeeAccountId: "account-1" } });
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 and sends nothing", async (role) => {
    signedInAs(role);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(403);
    nothingQueued();
  });

  it("answers 404 to another club's director and to an Area Coordinator with no grant here", async () => {
    signedInAs("DIRECTOR", "club-2");
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    signedInAs(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingQueued();
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("answers 401 to staff with no act-as, and to staff acting as another club's director", async () => {
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    actingAsDirector("club-2");
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    nothingQueued();
  });

  it("records staff acting as this club's director by user and act-as, with no reply address", async () => {
    actingAsDirector();
    expect((await SEND(send(), params)).status).toBe(201);
    expect(db.messages[0]).toMatchObject({ sentByUserId: "staff-1", sentByAccountId: null });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1" } });
    expect(db.outbox[0]!.bodyTextSnapshot).not.toContain("Reply to this email");
  });

  it("answers 404 and sends nothing while the feature is off, even for a director", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingQueued();
  });

  it("answers 429 when rate limited, before reading anyone", async () => {
    signedInAs("DIRECTOR");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(429);
    nothingQueued();
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ["no subject", { subject: "" }],
    ["no message", { body: "  " }],
    ["no one chosen", { audience: { parents: false, staff: false } }],
    ["a unit", { audience: { parents: true, staff: false, unitIds: ["unit-1"] } }],
    ["an address list", { to: ["someone@example.test"] }],
    ["no request id", { requestId: undefined }],
  ])("answers 400 for %s and sends nothing", async (_name, overrides) => {
    signedInAs("DIRECTOR");
    expect((await SEND(send(overrides), params)).status).toBe(400);
    nothingQueued();
  });

  it("answers 503 and keeps today's message when email is not set up", async () => {
    signedInAs("DIRECTOR");
    mocks.isAccountEmailConfigured.mockReturnValue(false);
    expect((await SEND(send(), params)).status).toBe(503);
    nothingQueued();
  });
});

describe("the preview", () => {
  it("returns a count and the words as sent, and no address or name", async () => {
    signedInAs("DIRECTOR");
    const response = await PREVIEW(preview({ audience: { parents: true, staff: true } }), params);
    const text = await response.text();
    const body = JSON.parse(text) as { preview: { recipientCount: number; leftOutCount: number; alreadySentToday: boolean; email: { subject: string; bodyText: string } } };
    expect(body.preview.recipientCount).toBe(4);
    expect(body.preview.leftOutCount).toBe(0);
    expect(body.preview.alreadySentToday).toBe(false);
    expect(body.preview.email.subject).toBe("Test Pathfinders: Meeting moved");
    expect(Object.keys(body.preview).sort()).toEqual(["alreadySentToday", "email", "leftOutCount", "recipientCount"]);
    expect(text).not.toMatch(/example\.test|Parent y1|Kid/);
    nothingQueued();
  });

  it("counts each address once, even when it is on two siblings, and leaves out an address that is not valid", async () => {
    signedInAs("DIRECTOR");
    const body = await (await PREVIEW(preview(), params)).json() as { preview: { recipientCount: number } };
    expect(body.preview.recipientCount).toBe(2);
  });

  it("limits parents to the chosen classes in the roster read, and counts only the current club year's active members", async () => {
    signedInAs("DIRECTOR");
    await PREVIEW(preview({ audience: { parents: true, staff: false, classLevels: ["RANGER"] } }), params);
    const where = mocks.prisma.clubRosterMember.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ organizationId: "club-1", clubYear: "2026-27", status: "ACTIVE" });
    expect(where.OR).toEqual([{ attendeeType: { in: ["YOUTH", "UNDERAGE"] }, classLevel: { in: ["RANGER"] }, parents: { some: {} } }]);
  });

  it("splits staff from other adults", async () => {
    signedInAs("DIRECTOR");
    db.members = db.members.filter((member) => member.attendeeType !== "YOUTH");
    const count = async (staffTypes: string[]) => ((await (await PREVIEW(preview({ audience: { parents: false, staff: true, staffTypes } }), params)).json()) as { preview: { recipientCount: number } }).preview.recipientCount;
    expect(await count([])).toBe(2);
    expect(mocks.prisma.clubRosterMember.findMany.mock.calls[0]![0].where.OR).toEqual([{ attendeeType: { in: ["STAFF", "ADULT"] } }]);
    expect(await count(["STAFF"])).toBe(1);
    expect(mocks.prisma.clubRosterMember.findMany.mock.calls[1]![0].where.OR).toEqual([{ attendeeType: { in: ["STAFF"] } }]);
  });

  it("leaves out an address that opted out of all announcements or is suppressed, and only counts them", async () => {
    signedInAs("DIRECTOR");
    db.optOuts = [{ normalizedEmail: "parent.one@example.test", scope: "ALL", eventId: null }];
    db.suppressed = [{ normalizedEmail: "staff.one@example.test", reason: "BOUNCE", suppressedAt: new Date() }];
    const body = await (await PREVIEW(preview({ audience: { parents: true, staff: true } }), params)).json() as { preview: { recipientCount: number; leftOutCount: number } };
    expect(body.preview).toMatchObject({ recipientCount: 2, leftOutCount: 0 });
  });

  it("says when the club already sent today", async () => {
    signedInAs("DIRECTOR");
    await SEND(send(), params);
    const body = await (await PREVIEW(preview(), params)).json() as { preview: { alreadySentToday: boolean } };
    expect(body.preview.alreadySentToday).toBe(true);
  });
});

describe("sending", () => {
  it("queues one ordinary outbox row per distinct address, with no event, and tries delivery after the commit", async () => {
    signedInAs("DIRECTOR");
    const response = await SEND(send({ audience: { parents: true, staff: true } }), params);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ result: { recipientCount: 4, leftOutCount: 0, replayed: false } });
    expect(db.outbox).toHaveLength(4);
    expect(new Set(db.outbox.map((row) => row.recipientEmail)).size).toBe(4);
    expect(db.outbox[0]).toMatchObject({
      eventId: null,
      templateKey: "CLUB_MESSAGE",
      recipientKind: "ACCOUNT",
      status: "PENDING",
      subjectSnapshot: "Test Pathfinders: Meeting moved",
      senderNameSnapshot: "IMAdventist",
      senderEmailSnapshot: "events@example.test",
      replyToEmailSnapshot: "pat.director@example.test",
    });
    expect(String(db.outbox[0]!.bodyTextSnapshot)).toContain("We meet at 6 pm.");
    expect(db.outbox[0]!.bodyHtmlSnapshot).toBeUndefined();
    expect(db.deliveries).toHaveLength(4);
    expect(mocks.processAccountEmailQueue).toHaveBeenCalledTimes(1);
    expect(mocks.processAccountEmailQueue.mock.calls[0]![0].messageIds).toHaveLength(4);
  });

  it("does not queue to an opted-out or suppressed address", async () => {
    signedInAs("DIRECTOR");
    db.optOuts = [{ normalizedEmail: "adult.one@example.test", scope: "ALL", eventId: null }];
    db.suppressed = [{ normalizedEmail: "parent.two@example.test", reason: "COMPLAINT", suppressedAt: new Date() }];
    await SEND(send({ audience: { parents: true, staff: true } }), params);
    expect(db.outbox.map((row) => row.recipientEmail).sort()).toEqual(["parent.one@example.test", "staff.one@example.test"]);
    expect(db.messages[0]).toMatchObject({ recipientCount: 2, skippedCount: 2 });
  });

  it("audits ids and counts only, never the subject, the text or an address", async () => {
    signedInAs("DIRECTOR");
    await SEND(send({ subject: "Secret outing", body: "Bring your private note" }), params);
    const entry = JSON.stringify(mocks.writeAuditLog.mock.calls[0]![0]);
    expect(entry).toContain("CLUB_MESSAGE_SENT");
    expect(entry).not.toMatch(/Secret|private note|example\.test/);
    expect(mocks.writeAuditLog.mock.calls[0]![0].metadata).toMatchObject({ recipients: 2, parents: true, staff: false, classFilters: 0 });
  });

  it("stores the text as written, with markup as plain characters", async () => {
    signedInAs("DIRECTOR");
    await SEND(send({ body: "<b>Hi</b> <script>alert(1)</script>" }), params);
    expect(db.messages[0]!.bodyText).toBe("<b>Hi</b> <script>alert(1)</script>");
    expect(db.outbox[0]!.bodyHtmlSnapshot).toBeUndefined();
  });

  it("refuses a second message the same Central day, whatever the request id, and queues nothing more", async () => {
    signedInAs("DIRECTOR");
    expect((await SEND(send(), params)).status).toBe(201);
    const queued = db.outbox.length;
    const second = await SEND(send(), params);
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ error: "DAILY_LIMIT" });
    expect(db.outbox).toHaveLength(queued);
    expect(db.messages).toHaveLength(1);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
  });

  it("allows the next message the next Central day, and counts the evening before midnight as the same day", async () => {
    signedInAs("DIRECTOR");
    vi.setSystemTime(new Date("2026-11-13T05:30:00.000Z")); // 11:30 pm on the 12th
    expect((await SEND(send(), params)).status).toBe(201);
    vi.setSystemTime(new Date("2026-11-13T05:59:00.000Z"));
    expect((await SEND(send(), params)).status).toBe(429);
    vi.setSystemTime(new Date("2026-11-13T06:01:00.000Z")); // just after midnight on the 13th
    expect((await SEND(send(), params)).status).toBe(201);
    expect(db.messages.map((row) => row.sentOn)).toEqual(["2026-11-12", "2026-11-13"]);
  });

  it("gives each club its own day", async () => {
    signedInAs("DIRECTOR");
    await SEND(send(), params);
    db.messages.push({ id: "other", organizationId: "club-2", sentOn: "2026-11-12", requestId: "other-request" });
    expect(db.messages).toHaveLength(2);
    expect((await SEND(send(), params)).status).toBe(429);
  });

  it("returns the first result for a repeat of the same request id and queues nothing again", async () => {
    signedInAs("DIRECTOR");
    const request = () => send({ requestId: "same-request-id" });
    const first = await SEND(request(), params);
    const queued = db.outbox.length;
    const again = await SEND(request(), params);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ result: { replayed: true, recipientCount: 2 } });
    expect(db.outbox).toHaveLength(queued);
    expect(db.messages).toHaveLength(1);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
  });

  it("lets only one of two sends at the same moment through", async () => {
    signedInAs("DIRECTOR");
    const [a, b] = await Promise.all([SEND(send(), params), SEND(send(), params)]);
    expect([a.status, b.status].sort()).toEqual([201, 429]);
    expect(db.messages).toHaveLength(1);
    expect(db.outbox).toHaveLength(2);
    expect(db.deliveries).toHaveLength(2);
  });

  it("queues once when the same request arrives twice at the same moment", async () => {
    signedInAs("DIRECTOR");
    const [a, b] = await Promise.all([SEND(send({ requestId: "double-click-id" }), params), SEND(send({ requestId: "double-click-id" }), params)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(db.messages).toHaveLength(1);
    expect(db.outbox).toHaveLength(2);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
  });

  it("keeps today's message when no one in the choice can get an email", async () => {
    signedInAs("DIRECTOR");
    db.members = [];
    const response = await SEND(send(), params);
    expect(response.status).toBe(422);
    expect(db.messages).toHaveLength(0);
    db.members = [adult("a1", "STAFF", "staff.one@example.test")];
    expect((await SEND(send({ audience: { parents: false, staff: true } }), params)).status).toBe(201);
  });

  it("does not fail the send when delivery cannot start right away", async () => {
    signedInAs("DIRECTOR");
    mocks.processAccountEmailQueue.mockRejectedValue(new Error("provider down"));
    expect((await SEND(send(), params)).status).toBe(201);
    expect(db.outbox).toHaveLength(2);
  });
});

describe("the authenticator unlock", () => {
  const attempts: Array<[string, () => Promise<Response>]> = [
    ["preview", () => PREVIEW(preview(), params)],
    ["send", () => SEND(send(), params)],
  ];

  it.each(["DIRECTOR", "DEPUTY"] as const)("sends a %s with no authenticator set up to set one up: the routes refuse and the page shows the gate", async (role) => {
    signedInAs(role);
    mocks.prisma.attendeeMfaEnrollment.findUnique.mockResolvedValue(null);
    for (const [, attempt] of attempts) {
      const response = await attempt();
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: "MFA_SETUP_REQUIRED" });
    }
    expect(await ClubMessagesPage(params)).toBeNull();
    nothingQueued();
    expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("asks a deputy whose authenticator check has lapsed to confirm it again", async () => {
    signedInAs("DEPUTY");
    mocks.prisma.attendeeSession.findUnique.mockResolvedValue({ secondFactorVerifiedAt: null });
    for (const [, attempt] of attempts) {
      const response = await attempt();
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ error: "MFA_UNLOCK_REQUIRED" });
    }
    expect(await ClubMessagesPage(params)).toBeNull();
    nothingQueued();
  });
});

describe("what the sender can learn and what a retry may change", () => {
  it("shows a left-out count only when it is 3 or more", async () => {
    signedInAs("DIRECTOR");
    db.optOuts = [{ normalizedEmail: "parent.one@example.test", scope: "ALL", eventId: null }];
    const small = await (await PREVIEW(preview(), params)).json() as { preview: { leftOutCount: number } };
    expect(small.preview.leftOutCount).toBe(0);
    db.members = [youth("y1", "RANGER", ["a1@example.test", "a2@example.test", "a3@example.test", "keep@example.test"])];
    db.optOuts = ["a1", "a2", "a3"].map((name) => ({ normalizedEmail: `${name}@example.test`, scope: "ALL", eventId: null }));
    const big = await (await PREVIEW(preview(), params)).json() as { preview: { recipientCount: number; leftOutCount: number } };
    expect(big.preview).toMatchObject({ recipientCount: 1, leftOutCount: 3 });
    const sent = await (await SEND(send(), params)).json() as { result: { leftOutCount: number } };
    expect(sent.result.leftOutCount).toBe(3);
  });

  it("refuses a repeat of a request id that carries a different message, and keeps the first", async () => {
    signedInAs("DIRECTOR");
    expect((await SEND(send({ requestId: "reused-request-id" }), params)).status).toBe(201);
    const changed = await SEND(send({ requestId: "reused-request-id", body: "A different message." }), params);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "REQUEST_CONFLICT" });
    const otherAudience = await SEND(send({ requestId: "reused-request-id", audience: { parents: true, staff: true } }), params);
    expect(otherAudience.status).toBe(409);
    expect(db.messages).toHaveLength(1);
    expect(db.outbox).toHaveLength(2);
  });

  it("applies the same length limits to a preview as to a send", async () => {
    signedInAs("DIRECTOR");
    expect((await PREVIEW(preview({ body: "x".repeat(5001) }), params)).status).toBe(400);
    expect((await PREVIEW(preview({ subject: "s".repeat(121) }), params)).status).toBe(400);
    expect((await PREVIEW(preview({ body: "x".repeat(5000), subject: "s".repeat(120) }), params)).status).toBe(200);
  });
});
