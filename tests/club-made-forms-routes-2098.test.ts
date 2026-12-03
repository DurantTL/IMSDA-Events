import { beforeEach, describe, expect, it, vi } from "vitest";

/** The club-made form routes (#2098): each one checks the viewer on the server; staff acting as the director get 403. */
const mocks = vi.hoisted(() => ({
  rejectCrossOriginRequest: vi.fn(),
  requireClubLeaderViewer: vi.fn(),
  createMadeForm: vi.fn(),
  updateMadeForm: vi.fn(),
  deleteMadeFormDraft: vi.fn(),
  closeMadeForm: vi.fn(),
  sendMadeForm: vi.fn(),
  revokeMadeFormLink: vi.fn(),
  setMadeFormReplyPaid: vi.fn(),
  checkClubFormOutingSendRateLimit: vi.fn(),
  checkClubFormOutingRecipientRateLimit: vi.fn(),
  processAccountEmailQueue: vi.fn(),
  after: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/club-forms/access", () => ({ requireClubLeaderViewer: mocks.requireClubLeaderViewer, clubLeaderViewerFromAccess: vi.fn() }));
vi.mock("@/modules/club-made-forms/repository", () => ({
  createMadeForm: mocks.createMadeForm,
  updateMadeForm: mocks.updateMadeForm,
  deleteMadeFormDraft: mocks.deleteMadeFormDraft,
  closeMadeForm: mocks.closeMadeForm,
  sendMadeForm: mocks.sendMadeForm,
  revokeMadeFormLink: mocks.revokeMadeFormLink,
  setMadeFormReplyPaid: mocks.setMadeFormReplyPaid,
}));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: mocks.processAccountEmailQueue }));
vi.mock("@/modules/rate-limit/service", () => ({
  checkClubFormOutingSendRateLimit: mocks.checkClubFormOutingSendRateLimit,
  checkClubFormOutingRecipientRateLimit: mocks.checkClubFormOutingRecipientRateLimit,
}));
vi.mock("@/modules/club-rosters/access", () => ({
  RosterAccessError: class RosterAccessError extends Error {
    constructor(public readonly code: string, public readonly status: number, message: string) {
      super(message);
    }
  },
}));
vi.mock("@/modules/club-rosters/api-errors", () => ({
  RosterBodyError: class RosterBodyError extends Error { readonly code = "INVALID_JSON_BODY"; },
  readRosterJson: async (request: Request) => request.json(),
}));

import { POST as CREATE } from "@/app/api/attendee/clubs/[organizationId]/forms/made/route";
import { DELETE as DELETE_DRAFT, PATCH as SAVE } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/route";
import { POST as CLOSE } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/close/route";
import { POST as SEND } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/send/route";
import { POST as REVOKE } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/links/[linkId]/revoke/route";
import { POST as PAID } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/replies/[replyId]/paid/route";
import { ClubFormError } from "@/modules/club-forms/errors";

const leader = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const actingStaff = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } };
const request = (method: string, body: unknown = {}) => new Request("https://events.imsda.test/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const club = () => ({ params: Promise.resolve({ organizationId: "club-a" }) });
const form = () => ({ params: Promise.resolve({ organizationId: "club-a", formId: "form-1" }) });
const link = () => ({ params: Promise.resolve({ organizationId: "club-a", formId: "form-1", linkId: "link-1" }) });
const reply = () => ({ params: Promise.resolve({ organizationId: "club-a", formId: "form-1", replyId: "reply-1" }) });

const calls: Array<[string, () => Promise<Response>]> = [
  ["create", () => CREATE(request("POST"), club())],
  ["save", () => SAVE(request("PATCH"), form())],
  ["delete", () => DELETE_DRAFT(request("DELETE"), form())],
  ["close", () => CLOSE(request("POST"), form())],
  ["send", () => SEND(request("POST", { memberIds: ["m1"] }), form())],
  ["revoke", () => REVOKE(request("POST"), link())],
  ["paid", () => PAID(request("POST", { paid: true }), reply())],
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.requireClubLeaderViewer.mockResolvedValue(leader);
  mocks.checkClubFormOutingSendRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.checkClubFormOutingRecipientRateLimit.mockResolvedValue({ allowed: true });
  mocks.createMadeForm.mockResolvedValue({ formId: "form-1" });
  mocks.updateMadeForm.mockResolvedValue({ formId: "form-1" });
  mocks.closeMadeForm.mockResolvedValue({ closedLinks: 2 });
  mocks.deleteMadeFormDraft.mockResolvedValue({ formId: "form-1" });
  mocks.setMadeFormReplyPaid.mockResolvedValue({ paid: true });
  mocks.sendMadeForm.mockResolvedValue({ sent: 1, messageIds: ["message-1"], results: [{ memberId: "m1", name: "Riley Sample", outcome: "SENT" }] });
});

describe("the club-made form routes (#2098)", () => {
  for (const [name, call] of calls) {
    it(`${name}: refuses staff acting as the director with 403 and does nothing`, async () => {
      mocks.requireClubLeaderViewer.mockResolvedValue(actingStaff);
      const response = await call();
      expect(response.status).toBe(403);
      for (const mock of [mocks.createMadeForm, mocks.updateMadeForm, mocks.deleteMadeFormDraft, mocks.closeMadeForm, mocks.sendMadeForm, mocks.revokeMadeFormLink, mocks.setMadeFormReplyPaid]) expect(mock).not.toHaveBeenCalled();
    });

    it(`${name}: refuses a cross-origin request`, async () => {
      mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "x" }, { status: 403 }));
      expect((await call()).status).toBe(403);
      expect(mocks.requireClubLeaderViewer).not.toHaveBeenCalled();
    });

    it(`${name}: passes a refused viewer's error through`, async () => {
      mocks.requireClubLeaderViewer.mockRejectedValue(new ClubFormError("CLUB_NOT_FOUND", "That club could not be found."));
      expect((await call()).status).toBe(404);
    });
  }

  it("creates, saves, closes, revokes and ticks Paid for the club's own director", async () => {
    expect((await CREATE(request("POST", { name: "x" }), club())).status).toBe(201);
    expect((await SAVE(request("PATCH", { name: "x" }), form())).status).toBe(200);
    expect((await CLOSE(request("POST"), form())).status).toBe(200);
    expect((await REVOKE(request("POST"), link())).status).toBe(200);
    expect((await PAID(request("POST", { paid: true }), reply())).status).toBe(200);
    expect(mocks.setMadeFormReplyPaid).toHaveBeenCalledWith(leader, "club-a", "form-1", "reply-1", true);
    expect((await PAID(request("POST", { paid: "yes" }), reply())).status).toBe(400);
  });

  it("answers a locked form 409 and another club's form 404", async () => {
    mocks.updateMadeForm.mockRejectedValue(new ClubFormError("MADE_FORM_LOCKED", "This form has been sent, so its questions can't be changed."));
    expect((await SAVE(request("PATCH", {}), form())).status).toBe(409);
    mocks.deleteMadeFormDraft.mockRejectedValueOnce(new ClubFormError("MADE_FORM_LOCKED", "x"));
    expect((await DELETE_DRAFT(request("DELETE"), form())).status).toBe(409);
    mocks.closeMadeForm.mockRejectedValue(new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found."));
    expect((await CLOSE(request("POST"), form())).status).toBe(404);
  });

  it("sends, rate limits once as an action and per family, and delivers after the response", async () => {
    const response = await SEND(request("POST", { memberIds: ["m1"] }), form());
    expect(response.status).toBe(200);
    expect(mocks.checkClubFormOutingSendRateLimit).toHaveBeenCalledWith(expect.any(Request), "acct-1", "club-a");
    expect(mocks.after).toHaveBeenCalledTimes(1);
    const options = mocks.sendMadeForm.mock.calls[0][4] as { allowRecipient: (email: string, size: number) => Promise<unknown> };
    await options.allowRecipient("parent@example.test", 2);
    expect(mocks.checkClubFormOutingRecipientRateLimit).toHaveBeenCalledWith("club-a", "form-1", "parent@example.test", 2);
  });

  it("stops a send that is over the action limit", async () => {
    mocks.checkClubFormOutingSendRateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await SEND(request("POST", { memberIds: ["m1"] }), form())).status).toBe(429);
    expect(mocks.sendMadeForm).not.toHaveBeenCalled();
  });
});
