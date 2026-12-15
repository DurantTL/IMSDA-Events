import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The two routes behind a club draft's confirm step (#2190, step 5): who is let in, that the body must carry an explicit
 * confirm and the confirmed count, and how the module's refusals read to the screen. The role gate, rate limit and the
 * send module are stubbed. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  rate: vi.fn(),
  send: vi.fn(),
  preview: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/club-messages/access", () => ({ requireClubMessageAccess: mocks.access, clubMessageRateLimitKey: () => "account:acct-1" }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubMessagesRateLimit: mocks.rate }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/club-messages/draft-send", () => ({ sendClubDraft: mocks.send, previewClubDraftSend: mocks.preview }));

import { POST as sendRoute } from "@/app/api/attendee/clubs/[organizationId]/message-drafts/[draftId]/send/route";
import { POST as previewRoute } from "@/app/api/attendee/clubs/[organizationId]/message-drafts/[draftId]/send-preview/route";
import { RosterAccessError } from "@/modules/club-rosters/access";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";

const origin = "https://events.imsda.test";
const request = (body: unknown) => new Request(`${origin}/x`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) });
const ctx = { params: Promise.resolve({ organizationId: "club-1", draftId: "draft-1" }) };
const audience = { parents: true, staff: false, classLevels: [], staffTypes: [], unitIds: [] };
const sendBody = (overrides: Record<string, unknown> = {}) => ({ requestId: "req-aaaaaaaa", audience, expectedRecipientCount: 12, confirm: true, ...overrides });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue({ access: { capabilities: { editProfile: true } }, actor: { accountId: "acct-1" } });
  mocks.rate.mockResolvedValue({ allowed: true });
});

describe("POST send", () => {
  it("sends with the confirmed count and answers 201, or 200 for a repeat", async () => {
    mocks.send.mockResolvedValueOnce({ sendId: "s1", recipientCount: 12, leftOutCount: 0, replayed: false });
    const first = await sendRoute(request(sendBody()), ctx);
    expect(first.status).toBe(201);
    expect(mocks.send).toHaveBeenCalledWith("club-1", "draft-1", expect.objectContaining({ expectedRecipientCount: 12, confirm: true }), { editProfile: true }, { accountId: "acct-1" });
    mocks.send.mockResolvedValueOnce({ sendId: "s1", recipientCount: 12, leftOutCount: 0, replayed: true });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(200);
  });

  it("refuses a request with no explicit confirm, no count or a named recipient list, without sending", async () => {
    for (const body of [sendBody({ confirm: false }), { ...sendBody(), confirm: undefined }, sendBody({ expectedRecipientCount: undefined }), sendBody({ recipients: ["a@example.test"] })]) {
      expect((await sendRoute(request(body), ctx)).status).toBe(400);
    }
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("answers with the role gate's refusal and sends nothing", async () => {
    mocks.access.mockRejectedValue(new RosterAccessError("ROLE_NOT_ALLOWED", 403, "Your club role doesn't include this. Ask your club director."));
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(403);
    mocks.access.mockRejectedValue(new RosterAccessError("NOT_FOUND", 404, "That page could not be found."));
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(404);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it("answers 409 with the new count when the count changed, and 409 for a draft already sent", async () => {
    mocks.send.mockRejectedValueOnce(new MessageDraftError("RECIPIENTS_CHANGED", "The number changed.", 15));
    const changed = await sendRoute(request(sendBody()), ctx);
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({ error: "RECIPIENTS_CHANGED", recipientCount: 15 });
    mocks.send.mockRejectedValueOnce(new MessageDraftError("ALREADY_SENT", "Already sent."));
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(409);
  });

  it("answers 429 when the rate limit is hit, before anything is read", async () => {
    mocks.rate.mockResolvedValue({ allowed: false });
    expect((await sendRoute(request(sendBody()), ctx)).status).toBe(429);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});

describe("POST send-preview", () => {
  it("returns the preview and never a list of people", async () => {
    mocks.preview.mockResolvedValue({ recipientCount: 12, groups: { parents: 12, staff: 0 }, leftOutCount: 0, issues: [], hasErrors: false, alreadySent: false, subject: "Hi" });
    const response = await previewRoute(request({ audience }), ctx);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ preview: expect.objectContaining({ recipientCount: 12 }) });
    expect(mocks.preview).toHaveBeenCalledWith("club-1", "draft-1", expect.objectContaining({ parents: true }), { editProfile: true });
  });

  it("is refused for a role the gate refuses", async () => {
    mocks.access.mockRejectedValue(new RosterAccessError("ROLE_NOT_ALLOWED", 403, "Your club role doesn't include this."));
    expect((await previewRoute(request({ audience }), ctx)).status).toBe(403);
    expect(mocks.preview).not.toHaveBeenCalled();
  });
});
