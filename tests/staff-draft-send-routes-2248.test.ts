import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The staff routes behind sending a staff draft to one club (#2248): the builder gate, the body (club, explicit confirm
 * and confirmed count, no recipients), the refusals' status codes, and the copy route. Access, rate limit and the send
 * module are stubbed. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({ access: vi.fn(), rate: vi.fn(), send: vi.fn(), preview: vi.fn(), duplicate: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/content-blocks/access", () => ({ requireBlockBuilderAccess: mocks.access }));
vi.mock("@/modules/club-messages/access", () => ({ clubMessageRateLimitKey: () => "user:u-staff", rateLimitClubKey: (ids: string[]) => (ids.length === 1 ? ids[0] : "several-clubs") }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubMessagesRateLimit: mocks.rate }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/club-messages/staff-draft-send", () => ({ sendStaffDraft: mocks.send, previewStaffDraftSend: mocks.preview }));
vi.mock("@/modules/content-blocks/drafts", () => ({ duplicateMessageDraft: mocks.duplicate }));

import { POST as sendRoute } from "@/app/api/admin/message-drafts/[draftId]/send/route";
import { POST as previewRoute } from "@/app/api/admin/message-drafts/[draftId]/send-preview/route";
import { POST as duplicateRoute } from "@/app/api/admin/message-drafts/[draftId]/duplicate/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

const origin = "https://events.imsda.test";
const request = (body?: unknown) => new Request(`${origin}/x`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = { params: Promise.resolve({ draftId: "draft-1" }) };
const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
const sendBody = (overrides: Record<string, unknown> = {}) => ({ organizationIds: ["club-1"], requestId: "req-aaaaaaaa", audience, expectedRecipientCount: 12, confirm: true, ...overrides });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ id: "u-staff", email: "staff@example.test", displayName: "Staff" });
  mocks.rate.mockResolvedValue({ allowed: true });
});

describe("POST send", () => {
  it("sends to the named clubs with the confirmed count, 201 then 200 for a repeat", async () => {
    mocks.send.mockResolvedValueOnce({ sendId: "s1", recipientCount: 12, leftOutCount: 0, replayed: false });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(201);
    expect(mocks.send).toHaveBeenCalledWith({ kind: "STAFF", userId: "u-staff" }, ["club-1"], "draft-1", expect.objectContaining({ expectedRecipientCount: 12, confirm: true }));
    mocks.send.mockResolvedValueOnce({ sendId: "s1", recipientCount: 12, leftOutCount: 0, replayed: true });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(200);
  });

  it("refuses no club, no confirm, no count or a recipient list, without sending", async () => {
    for (const body of [sendBody({ organizationIds: undefined }), sendBody({ organizationIds: [] }), sendBody({ confirm: false }), sendBody({ expectedRecipientCount: undefined }), sendBody({ recipients: ["a@example.test"] })]) {
      expect((await sendRoute(request(body), ctx)).status).toBe(400);
    }
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("is refused for someone outside the builder's roles, before anything is read", async () => {
    mocks.access.mockRejectedValue(new AccessDeniedError("No access.", 403, "PERMISSION_DENIED"));
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(403);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("answers 404 for a club the sender may not email, 409 with the new count, and 429 on the rate limit", async () => {
    mocks.send.mockRejectedValueOnce(new MessageDraftError("NOT_FOUND", "That draft or club could not be found."));
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(404);
    mocks.send.mockRejectedValueOnce(new MessageDraftError("RECIPIENTS_CHANGED", "The number changed.", 15));
    const changed = await sendRoute(request(sendBody()), ctx);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "RECIPIENTS_CHANGED", recipientCount: 15 });
    mocks.rate.mockResolvedValue({ allowed: false });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(429);
  });
});

describe("POST send-preview", () => {
  it("returns the preview for the named club and never a list of people", async () => {
    mocks.preview.mockResolvedValue({ recipientCount: 12, groups: { parents: 12, staff: 0 }, leftOutCount: 0, issues: [], hasErrors: false, alreadySent: false, subject: "Hi" });
    const response = await previewRoute(request({ organizationIds: ["club-1"], audience }), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ preview: expect.objectContaining({ recipientCount: 12 }) });
    expect(mocks.preview).toHaveBeenCalledWith({ kind: "STAFF", userId: "u-staff" }, ["club-1"], "draft-1", expect.objectContaining({ parents: true }));
  });

  it("needs a club and is refused for a role outside the builder", async () => {
    expect((await previewRoute(request({ audience }), ctx)).status).toBe(400);
    mocks.access.mockRejectedValue(new AccessDeniedError("No access.", 403, "PERMISSION_DENIED"));
    expect((await previewRoute(request({ organizationIds: ["club-1"], audience }), ctx)).status).toBe(403);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
});

describe("POST duplicate", () => {
  it("copies the draft for the signed-in staff member", async () => {
    mocks.duplicate.mockResolvedValue("draft-2");
    const response = await duplicateRoute(request(), ctx);
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: "draft-2" });
    expect(mocks.duplicate).toHaveBeenCalledWith(expect.objectContaining({ id: "u-staff" }), "draft-1");
  });

  it("is refused for someone outside the builder's roles", async () => {
    mocks.access.mockRejectedValue(new AccessDeniedError("No access.", 403, "PERMISSION_DENIED"));
    expect((await duplicateRoute(request(), ctx)).status).toBe(403);
    expect(mocks.duplicate).not.toHaveBeenCalled();
  });
});
