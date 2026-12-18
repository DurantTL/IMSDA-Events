import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Area Coordinator's draft routes (#2248): signed out, an account with no coordinator grant, staff acting as a
 * coordinator, then a real coordinator. The sign-in, the send core, the draft module and the rate limit are stubbed; the
 * access check (`area-draft-access`) is the real one. What is checked is that the viewer, the author, the draft scope and the
 * test address come from the sign-in and never from the request, and that nothing is read or sent for anyone else.
 * Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  viewer: vi.fn(), attendee: vi.fn(), rate: vi.fn(), send: vi.fn(), preview: vi.fn(),
  create: vi.fn(), list: vi.fn(), save: vi.fn(), remove: vi.fn(), duplicate: vi.fn(), test: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: (request: Request) => (request.headers.get("origin") === "https://events.imsda.test" ? null : Response.json({ error: "CROSS_ORIGIN" }, { status: 403 })),
}));
vi.mock("@/modules/organizations/area-coordinators", () => ({ currentAreaCoordinatorViewer: mocks.viewer }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubMessagesRateLimit: mocks.rate }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/club-messages/staff-draft-send", () => ({ sendStaffDraft: mocks.send, previewStaffDraftSend: mocks.preview }));
vi.mock("@/modules/content-blocks/draft-test-send", () => ({ sendScopedDraftTest: mocks.test }));
vi.mock("@/modules/content-blocks/draft-preview", () => ({ previewBlockEmail: vi.fn(async () => ({ html: "<p>x</p>", text: "x", issues: [], hasErrors: false })) }));
vi.mock("@/modules/content-blocks/drafts", () => ({
  areaCoordinatorDraftScope: (accountId: string) => ({ organizationId: null, createdByAccountId: accountId }),
  createDraft: mocks.create, listDrafts: mocks.list, saveDraft: mocks.save, deleteDraft: mocks.remove, duplicateDraft: mocks.duplicate,
}));

import { GET as listRoute, POST as createRoute } from "@/app/api/attendee/area-clubs/message-drafts/route";
import { POST as previewRoute } from "@/app/api/attendee/area-clubs/message-drafts/preview/route";
import { DELETE as deleteRoute, PUT as saveRoute } from "@/app/api/attendee/area-clubs/message-drafts/[draftId]/route";
import { POST as duplicateRoute } from "@/app/api/attendee/area-clubs/message-drafts/[draftId]/duplicate/route";
import { POST as testRoute } from "@/app/api/attendee/area-clubs/message-drafts/[draftId]/test-send/route";
import { POST as sendPreviewRoute } from "@/app/api/attendee/area-clubs/message-drafts/[draftId]/send-preview/route";
import { POST as sendRoute } from "@/app/api/attendee/area-clubs/message-drafts/[draftId]/send/route";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

const origin = "https://events.imsda.test";
const request = (body?: unknown, headers: Record<string, string> = { origin }) => new Request(`${origin}/x`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = { params: Promise.resolve({ draftId: "draft-1" }) };
const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
const sendBody = (overrides: Record<string, unknown> = {}) => ({ organizationId: "club-1", requestId: "req-aaaaaaaa", audience, expectedRecipientCount: 12, confirm: true, ...overrides });
const document = { schemaVersion: 1, blocks: [{ id: "message-1", type: "message", markdown: "Hello" }] };
const saveBody = { title: "News", subject: "Hi", preheader: "", document, baseUpdatedAt: "2026-12-01T10:00:00.000Z" };

const coordinatorViewer = { kind: "ATTENDEE", accountId: "acct-ac" };
const everyRoute: Array<[string, () => Promise<Response>]> = [
  ["list", () => listRoute(request(undefined))],
  ["create", () => createRoute(request({ title: "News" }))],
  ["preview", () => previewRoute(request({ subject: "Hi", preheader: "", document }))],
  ["save", () => saveRoute(request(saveBody), ctx)],
  ["delete", () => deleteRoute(request(), ctx)],
  ["duplicate", () => duplicateRoute(request(), ctx)],
  ["test-send", () => testRoute(request(), ctx)],
  ["send-preview", () => sendPreviewRoute(request({ organizationId: "club-1", audience }), ctx)],
  ["send", () => sendRoute(request(sendBody()), ctx)],
];
const touched = () => [mocks.create, mocks.list, mocks.save, mocks.remove, mocks.duplicate, mocks.test, mocks.send, mocks.preview, mocks.rate].some((fn) => fn.mock.calls.length > 0);

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of [mocks.save, mocks.remove, mocks.duplicate, mocks.test, mocks.send, mocks.preview]) fn.mockReset();
  mocks.viewer.mockResolvedValue(coordinatorViewer);
  mocks.attendee.mockResolvedValue({ account: { id: "acct-ac", verifiedEmail: "coordinator@example.test", displayName: "Synthetic Coordinator" }, via: "attendee", sessionId: "s1" });
  mocks.rate.mockResolvedValue({ allowed: true });
});

describe("who may use the coordinator draft routes", () => {
  it.each(everyRoute)("%s: signed out or not a coordinator is 404 and nothing is read or written", async (_name, call) => {
    mocks.viewer.mockResolvedValue(null);
    const response = await call();
    expect(response.status).toBe(404);
    expect(touched()).toBe(false);
  });

  it.each(everyRoute)("%s: staff acting as an Area Coordinator are refused (403), nothing is read or written", async (_name, call) => {
    mocks.viewer.mockResolvedValue({ kind: "ACTING", actAsId: "act-1" });
    const response = await call();
    expect(response.status).toBe(403);
    expect(touched()).toBe(false);
  });

  it("is 404 when the attendee session does not match the coordinator viewer", async () => {
    mocks.attendee.mockResolvedValue({ account: { id: "acct-other", verifiedEmail: "other@example.test", displayName: "Other" }, via: "attendee", sessionId: "s1" });
    expect((await createRoute(request({ title: "News" }))).status).toBe(404);
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each(everyRoute.filter(([name]) => name !== "list"))("%s: refuses a cross-origin request before anything else (writes and the preview)", async (name) => {
    const crossOrigin = { origin: "https://evil.example.test" };
    const calls: Record<string, () => Promise<Response>> = {
      create: () => createRoute(request({ title: "News" }, crossOrigin)),
      preview: () => previewRoute(request({ subject: "Hi", preheader: "", document }, crossOrigin)),
      save: () => saveRoute(request(saveBody, crossOrigin), ctx),
      delete: () => deleteRoute(request(undefined, crossOrigin), ctx),
      duplicate: () => duplicateRoute(request(undefined, crossOrigin), ctx),
      "test-send": () => testRoute(request(undefined, crossOrigin), ctx),
      "send-preview": () => sendPreviewRoute(request({ organizationId: "club-1", audience }, crossOrigin), ctx),
      send: () => sendRoute(request(sendBody(), crossOrigin), ctx),
    };
    expect((await calls[name]!()).status).toBe(403);
    expect(touched()).toBe(false);
  });
});

describe("drafts belong to the signed-in coordinator", () => {
  it("lists, starts, saves, deletes and copies inside the coordinator's own scope, with the author from the sign-in", async () => {
    const scope = { organizationId: null, createdByAccountId: "acct-ac" };
    mocks.list.mockResolvedValue([]);
    expect((await listRoute(request(undefined))).status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(scope);

    mocks.create.mockResolvedValue("draft-9");
    // A body that names another author or scope is not part of the schema and is refused or ignored; the author is the account.
    const created = await createRoute(request({ title: "News" }));
    expect(created.status).toBe(201);
    expect(mocks.create).toHaveBeenCalledWith(scope, { accountId: "acct-ac" }, "News");

    mocks.save.mockResolvedValue({ updatedAt: "2026-12-02T10:00:00.000Z", updatedByName: "Synthetic Coordinator" });
    expect((await saveRoute(request(saveBody), ctx)).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(scope, { accountId: "acct-ac" }, "draft-1", expect.objectContaining({ subject: "Hi" }), saveBody.baseUpdatedAt);

    expect((await deleteRoute(request(), ctx)).status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledWith(scope, { accountId: "acct-ac" }, "draft-1");

    mocks.duplicate.mockResolvedValue("draft-2");
    const copied = await duplicateRoute(request(), ctx);
    expect(copied.status).toBe(201);
    expect(await copied.json()).toEqual({ id: "draft-2" });
    expect(mocks.duplicate).toHaveBeenCalledWith(scope, { accountId: "acct-ac" }, "draft-1");
  });

  it("answers 404 for another coordinator's draft (the draft module finds nothing in this coordinator's scope)", async () => {
    const gone = new MessageDraftError("NOT_FOUND", "That draft could not be found.");
    mocks.save.mockRejectedValue(gone);
    mocks.remove.mockRejectedValue(gone);
    mocks.duplicate.mockRejectedValue(gone);
    mocks.test.mockRejectedValue(gone);
    expect((await saveRoute(request(saveBody), ctx)).status).toBe(404);
    expect((await deleteRoute(request(), ctx)).status).toBe(404);
    expect((await duplicateRoute(request(), ctx)).status).toBe(404);
    expect((await testRoute(request(), ctx)).status).toBe(404);
  });

  it("sends a test only to the coordinator's own address, taken from the account, never the request", async () => {
    const response = await testRoute(request({ to: "someone-else@example.test" }), ctx);
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true, sentTo: "coordinator@example.test" });
    expect(mocks.test).toHaveBeenCalledWith({ organizationId: null, createdByAccountId: "acct-ac" }, { kind: "account", id: "acct-ac", email: "coordinator@example.test", displayName: "Synthetic Coordinator" }, "draft-1");
  });
});

describe("sending to one club of the coordinator's area", () => {
  it("passes the viewer from the sign-in and the one chosen club, 201 then 200 for a repeat", async () => {
    mocks.send.mockResolvedValueOnce({ sendId: "s1", recipientCount: 12, leftOutCount: 0, replayed: false });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(201);
    expect(mocks.send).toHaveBeenCalledWith({ kind: "AREA_COORDINATOR", viewer: coordinatorViewer }, "club-1", "draft-1", expect.objectContaining({ expectedRecipientCount: 12, confirm: true }));
    expect(mocks.rate).toHaveBeenCalledWith(expect.any(Request), "account:acct-ac", "club-1");
    mocks.send.mockResolvedValueOnce({ sendId: "s1", recipientCount: 12, leftOutCount: 0, replayed: true });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(200);
  });

  it("ignores any account or viewer in the body: the request is refused and nothing is sent", async () => {
    for (const extra of [{ accountId: "acct-other" }, { viewer: { kind: "ATTENDEE", accountId: "acct-other" } }, { recipients: ["a@example.test"] }]) {
      expect((await sendRoute(request(sendBody(extra)), ctx)).status).toBe(400);
    }
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("refuses no club, several clubs, no confirm or no count, without sending", async () => {
    for (const body of [sendBody({ organizationId: undefined }), sendBody({ organizationId: ["a", "b"] }), sendBody({ confirm: false }), sendBody({ expectedRecipientCount: undefined })]) {
      expect((await sendRoute(request(body), ctx)).status).toBe(400);
    }
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("answers 404 for a club outside the area, 409 with only the new count when the count changed, 409 for a second send, 429 on the rate limit", async () => {
    mocks.send.mockRejectedValueOnce(new MessageDraftError("NOT_FOUND", "That draft or club could not be found."));
    expect((await sendRoute(request(sendBody({ organizationId: "club-far" })), ctx)).status).toBe(404);
    mocks.send.mockRejectedValueOnce(new MessageDraftError("RECIPIENTS_CHANGED", "The number changed.", 15));
    const changed = await sendRoute(request(sendBody()), ctx);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "RECIPIENTS_CHANGED", recipientCount: 15 });
    mocks.send.mockRejectedValueOnce(new MessageDraftError("ALREADY_SENT", "This draft has already been sent. Use Copy to a new draft to send another email."));
    expect((await sendRoute(request(sendBody({ requestId: "req-bbbbbbbb" })), ctx)).status).toBe(409);
    mocks.rate.mockResolvedValue({ allowed: false });
    mocks.send.mockClear();
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(429);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("previews for the chosen club with the viewer from the sign-in and returns counts only", async () => {
    mocks.preview.mockResolvedValue({ recipientCount: 12, groups: { parents: 12, staff: 0 }, leftOutCount: 0, issues: [], hasErrors: false, alreadySent: false, subject: "Hi" });
    const response = await sendPreviewRoute(request({ organizationId: "club-1", audience }), ctx);
    expect(response.status).toBe(200);
    const text = JSON.stringify(await response.json());
    expect(text).toContain('"recipientCount":12');
    expect(text).not.toContain("example.test");
    expect(mocks.preview).toHaveBeenCalledWith({ kind: "AREA_COORDINATOR", viewer: coordinatorViewer }, "club-1", "draft-1", expect.objectContaining({ parents: true }));
    expect((await sendPreviewRoute(request({ audience }), ctx)).status).toBe(400);
  });
});
