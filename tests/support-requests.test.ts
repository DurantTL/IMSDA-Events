import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Support requests: replies and follow-ups. Who may read and write them, and what the emailed reply holds. The database
 * and the sign-in lookups are mocked. Synthetic data only.
 */
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  getCurrentAttendee: vi.fn(),
  accountNeedsSignInStep: vi.fn(),
  checkRateLimit: vi.fn(),
  findFirst: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  createReply: vi.fn(),
  accountEmail: vi.fn(),
  writeAuditLog: vi.fn(),
  dispatchUnsuppressedAlert: vi.fn(),
  sendReply: vi.fn(),
  switchable: vi.fn(),
  youth: vi.fn(),
  clubs: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("@/modules/access/admin-roles", () => ({ isActiveYouthAdministrator: mocks.youth, isActiveClubsAdministrator: mocks.clubs }));
vi.mock("@/modules/support/support-team-email", () => ({ notifySupportTeam: mocks.notify }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee, findSwitchableAttendeeAccountForStaff: mocks.switchable }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSignInStep: mocks.accountNeedsSignInStep }));
vi.mock("@/modules/rate-limit/service", () => ({ checkProblemReportRateLimit: mocks.checkRateLimit }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/operations/alerting", () => ({ dispatchUnsuppressedAlert: mocks.dispatchUnsuppressedAlert }));
vi.mock("@/modules/support/support-reply-email", () => ({ sendSupportReplyEmail: mocks.sendReply }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }), isServerEnvironmentError: () => false }));
vi.mock("@/lib/prisma", () => {
  const db = {
    problemReport: { findFirst: mocks.findFirst, findUnique: mocks.findUnique, findMany: mocks.findMany, update: mocks.update },
    problemReportReply: { create: mocks.createReply },
    attendeeAccount: { findUnique: mocks.accountEmail },
    user: { findUnique: vi.fn() },
  };
  return { getPrisma: () => ({ ...db, $transaction: (run: (tx: unknown) => unknown) => run(db) }) };
});

import { POST as followUp } from "@/app/api/support/problem-reports/[reportId]/replies/route";
import { POST as teamReply } from "@/app/api/admin/problem-reports/[reportId]/replies/route";
import { listOwnSupportRequests } from "@/modules/support/problem-reports";
import { supportReplyEmailContent } from "@/modules/support/problem-report-copy-content";
import { PATCH as passOn } from "@/app/api/admin/problem-reports/[reportId]/team/route";
import { listProblemReports } from "@/modules/support/problem-reports";
import { loadSupportViewer } from "@/modules/support/support-viewer";

const context = { params: Promise.resolve({ reportId: "pr-1" }) };
const post = (body: unknown, origin = "https://events.imsda.test") => new Request("https://events.imsda.test/x", {
  method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body),
});
const account = { id: "acc-1", verifiedEmail: "director@example.test", displayName: "Alex Example" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: null });
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
  mocks.accountNeedsSignInStep.mockResolvedValue("OK");
  mocks.checkRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.createReply.mockResolvedValue({ id: "reply-1" });
  mocks.sendReply.mockResolvedValue({ email: "sent", copiedTo: null });
});

describe("a person's own requests", () => {
  it("lists nothing, and asks the database nothing, when nobody is signed in", async () => {
    expect(await listOwnSupportRequests({ userId: null, accountId: null })).toEqual([]);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it("matches by sign-in ids only, never by email, and reads no technical details", async () => {
    mocks.findMany.mockResolvedValue([]);
    await listOwnSupportRequests({ userId: null, accountId: "acc-1" });
    const query = mocks.findMany.mock.calls[0][0];
    expect(query.where).toEqual({ OR: [{ attendeeAccountId: "acc-1" }] });
    expect(query.select).not.toHaveProperty("details");
    expect(query.select.replies.select).not.toHaveProperty("authorUserId");
  });

  it("treats an account that still owes its second sign-in step as signed out", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "s1" });
    mocks.accountNeedsSignInStep.mockResolvedValue("EMAIL_CODE");
    expect(await loadSupportViewer()).toMatchObject({ accountId: null, email: null, stepPending: true });
  });
});

describe("two sign-ins on one browser", () => {
  beforeEach(() => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "staff-a", email: "staff@example.test" } });
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "s1" });
  });

  it("owns nothing when they are different people", async () => {
    mocks.switchable.mockResolvedValue({ id: "acc-other" });
    expect(await loadSupportViewer()).toMatchObject({ userId: null, accountId: null, email: null, mixed: true });
  });

  it("owns nothing while the other person still owes the second step", async () => {
    mocks.switchable.mockResolvedValue({ id: "acc-other" });
    mocks.accountNeedsSignInStep.mockResolvedValue("EMAIL_CODE");
    expect(await loadSupportViewer()).toMatchObject({ userId: null, email: null, mixed: true });
  });

  it("owns nothing when the website sign-in is a held youth account", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null, youthHeld: true });
    expect(await loadSupportViewer()).toMatchObject({ userId: null, email: null, mixed: true });
  });

  it("uses both when they are one person", async () => {
    mocks.switchable.mockResolvedValue({ id: "acc-1" });
    expect(await loadSupportViewer()).toMatchObject({ userId: "staff-a", accountId: "acc-1", mixed: false });
  });
});

describe("the sender's follow-up", () => {
  it("is refused when signed out", async () => {
    expect((await followUp(post({ message: "More detail" }), context)).status).toBe(401);
    expect(mocks.createReply).not.toHaveBeenCalled();
  });

  it("answers not found for someone else's request and writes nothing", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "s1" });
    mocks.findFirst.mockResolvedValue(null);
    expect((await followUp(post({ message: "More detail" }), context)).status).toBe(404);
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: "pr-1", OR: [{ attendeeAccountId: "acc-1" }] });
    expect(mocks.createReply).not.toHaveBeenCalled();
  });

  it("adds to the sender's own request and puts it back to waiting", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "s1" });
    mocks.findFirst.mockResolvedValue({ number: 7 });
    expect((await followUp(post({ message: "More detail" }), context)).status).toBe(201);
    expect(mocks.createReply.mock.calls[0][0].data).toEqual({ reportId: "pr-1", fromTeam: false, message: "More detail" });
    expect(mocks.update.mock.calls[0][0].data).toMatchObject({ status: "OPEN", resolvedAt: null });
    expect(JSON.stringify(mocks.dispatchUnsuppressedAlert.mock.calls)).not.toContain("More detail");
  });

  it("refuses another site", async () => {
    expect((await followUp(post({ message: "More detail" }, "https://other.example.test"), context)).status).toBe(403);
  });
});

describe("the team's reply", () => {
  it("is for system administrators only, checked before anything is read", async () => {
    expect((await teamReply(post({ message: "Hello" }), context)).status).toBe(401);
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "u", globalRole: null } });
    expect((await teamReply(post({ message: "Hello" }), context)).status).toBe(403);
    expect(mocks.findFirst).not.toHaveBeenCalled();
    expect(mocks.createReply).not.toHaveBeenCalled();
  });

  it("saves the reply, completes the request and emails the sender's own address", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.findFirst.mockResolvedValue({ number: 7, email: null, userId: null, attendeeAccountId: "acc-1", status: "OPEN" });
    mocks.accountEmail.mockResolvedValue({ email: "director@example.test" });
    const response = await teamReply(post({ message: "Fixed it.", complete: true }), context);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "reply-1", email: "sent", copiedTo: null, completed: true });
    expect(mocks.update.mock.calls[0][0].data).toMatchObject({ status: "RESOLVED", resolvedByUserId: "admin-1" });
    expect(mocks.sendReply.mock.calls[0][0]).toMatchObject({ recipient: "director@example.test", reference: "P-7", canReadOnline: true });
    expect(JSON.stringify(mocks.writeAuditLog.mock.calls)).not.toContain("Fixed it.");
  });
});

describe("the emailed reply", () => {
  it("quotes the reply escaped in one block and links only for someone who can sign in to read it", () => {
    const base = { reference: "P-7", reply: "<img src=x>\nSecond line", productName: "IMAdventist", completed: false };
    const anonymous = supportReplyEmailContent({ ...base, link: null });
    expect(anonymous.bodyHtml).toContain("&lt;img src=x&gt;<br>Second line");
    expect(anonymous.bodyHtml).not.toContain("<a ");
    expect(anonymous.bodyText).toContain("> <img src=x>\n> Second line");
    expect(supportReplyEmailContent({ ...base, link: "https://events.imsda.test/support" }).bodyText).toContain("https://events.imsda.test/support");
  });
});

describe("requests for the youth director and Clubs Administrator", () => {
  const youthDirector = () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "yd", globalRole: null } });
    mocks.youth.mockResolvedValue(true);
    mocks.clubs.mockResolvedValue(false);
  };

  it("lists only that team's requests, without technical details", async () => {
    mocks.findMany.mockResolvedValue([{ id: "pr-1", number: 1, kind: "QUESTION", team: "YOUTH", message: "Hi", email: null, userId: null, attendeeAccountId: null, replies: [], status: "OPEN", createdAt: new Date(), resolvedAt: null, details: { path: "/x", appVersion: "v1" } }]);
    const [report] = await listProblemReports(["YOUTH"]);
    expect(mocks.findMany.mock.calls[0][0].where).toEqual({ team: { in: ["YOUTH"] } });
    expect(report.details).toBeNull();
    expect(report.appVersion).toBeUndefined();
  });

  it("cannot reply to another team's request", async () => {
    youthDirector();
    mocks.findFirst.mockResolvedValue(null);
    expect((await teamReply(post({ message: "Hello" }), context)).status).toBe(404);
    expect(mocks.findFirst.mock.calls[0][0].where).toEqual({ id: "pr-1", team: { in: ["YOUTH"] } });
    expect(mocks.createReply).not.toHaveBeenCalled();
  });

  it("cannot pass a request on", async () => {
    youthDirector();
    expect((await passOn(post({ team: "CLUBS" }), context)).status).toBe(403);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("lets a system administrator pass one on and tells that team", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.findUnique.mockResolvedValue({ number: 7, team: "SYSTEM" });
    expect((await passOn(post({ team: "CLUBS" }), context)).status).toBe(200);
    expect(mocks.update.mock.calls[0][0].data).toMatchObject({ team: "CLUBS" });
    expect(mocks.notify).toHaveBeenCalledWith({ team: "CLUBS", passed: true, reportId: "pr-1", reference: "P-7" });
  });
});
