import { beforeEach, describe, expect, it, vi } from "vitest";

/** The #2099 routes: copy, start from a sample and reply alerts check the viewer, the origin and a rate limit; sample management is for system administrators and Clubs Administrators. */
const mocks = vi.hoisted(() => ({
  rejectCrossOriginRequest: vi.fn(),
  requireClubLeaderViewer: vi.fn(),
  requireClubsAdministration: vi.fn(),
  copyMadeForm: vi.fn(),
  startMadeFormFromSample: vi.fn(),
  setMadeFormReplyAlertEmails: vi.fn(),
  createMadeFormSample: vi.fn(),
  updateMadeFormSample: vi.fn(),
  deleteMadeFormSample: vi.fn(),
  setMadeFormSampleActive: vi.fn(),
  checkClubMadeFormWriteRateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: mocks.rejectCrossOriginRequest }));
vi.mock("@/modules/club-forms/access", () => ({ requireClubLeaderViewer: mocks.requireClubLeaderViewer, clubLeaderViewerFromAccess: vi.fn() }));
vi.mock("@/modules/organizations/access", () => ({ requireClubsAdministration: mocks.requireClubsAdministration }));
vi.mock("@/modules/club-made-forms/copy", () => ({ copyMadeForm: mocks.copyMadeForm, startMadeFormFromSample: mocks.startMadeFormFromSample }));
vi.mock("@/modules/club-made-forms/reply-alert", () => ({ setMadeFormReplyAlertEmails: mocks.setMadeFormReplyAlertEmails }));
vi.mock("@/modules/club-made-forms/samples", () => ({
  createMadeFormSample: mocks.createMadeFormSample,
  updateMadeFormSample: mocks.updateMadeFormSample,
  deleteMadeFormSample: mocks.deleteMadeFormSample,
  setMadeFormSampleActive: mocks.setMadeFormSampleActive,
}));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubMadeFormWriteRateLimit: mocks.checkClubMadeFormWriteRateLimit }));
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
vi.mock("@/modules/access/authorization", () => ({
  AccessDeniedError: class AccessDeniedError extends Error {
    constructor(message: string, public readonly status = 403, public readonly code = "PERMISSION_DENIED") {
      super(message);
    }
  },
}));

import { POST as ACTIVE } from "@/app/api/admin/club-forms/made-form-samples/[sampleId]/active/route";
import { DELETE as DELETE_SAMPLE, PATCH as SAVE_SAMPLE } from "@/app/api/admin/club-forms/made-form-samples/[sampleId]/route";
import { POST as ADD_SAMPLE } from "@/app/api/admin/club-forms/made-form-samples/route";
import { POST as COPY } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/copy/route";
import { PUT as ALERTS } from "@/app/api/attendee/clubs/[organizationId]/forms/made/[formId]/reply-alerts/route";
import { POST as FROM_SAMPLE } from "@/app/api/attendee/clubs/[organizationId]/forms/made/from-sample/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { ClubFormError } from "@/modules/club-forms/errors";

const leader = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "ATTENDEE", accountId: "acct-1" } };
const actingStaff = { kind: "CLUB_LEADER", organizationId: "club-a", actor: { kind: "STAFF_ACTING", userId: "staff-1", actAsId: "act-1" } };
const request = (method: string, body: unknown = {}) => new Request("https://events.imsda.test/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const club = () => ({ params: Promise.resolve({ organizationId: "club-a" }) });
const form = () => ({ params: Promise.resolve({ organizationId: "club-a", formId: "form-1" }) });
const sample = () => ({ params: Promise.resolve({ sampleId: "sample-1" }) });

const clubCalls: Array<[string, () => Promise<Response>]> = [
  ["copy", () => COPY(request("POST"), form())],
  ["start from a sample", () => FROM_SAMPLE(request("POST", { sampleId: "sample-1" }), club())],
  ["reply alerts", () => ALERTS(request("PUT", { emails: "a@example.test" }), form())],
];
const adminCalls: Array<[string, () => Promise<Response>]> = [
  ["add a sample", () => ADD_SAMPLE(request("POST", {}))],
  ["save a sample", () => SAVE_SAMPLE(request("PATCH", {}), sample())],
  ["delete a sample", () => DELETE_SAMPLE(request("DELETE"), sample())],
  ["hide a sample", () => ACTIVE(request("POST", { active: false }), sample())],
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  mocks.requireClubLeaderViewer.mockResolvedValue(leader);
  mocks.requireClubsAdministration.mockResolvedValue({ id: "admin-1", globalRole: "SYSTEM_ADMIN" });
  mocks.checkClubMadeFormWriteRateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.copyMadeForm.mockResolvedValue({ formId: "form-2" });
  mocks.startMadeFormFromSample.mockResolvedValue({ formId: "form-3" });
  mocks.setMadeFormReplyAlertEmails.mockResolvedValue({ emails: ["a@example.test"] });
  mocks.createMadeFormSample.mockResolvedValue({ sampleId: "sample-2" });
  mocks.updateMadeFormSample.mockResolvedValue({ sampleId: "sample-1" });
  mocks.deleteMadeFormSample.mockResolvedValue({ sampleId: "sample-1" });
  mocks.setMadeFormSampleActive.mockResolvedValue({ isActive: false });
});

describe("the club-made form routes of #2099", () => {
  for (const [name, call] of clubCalls) {
    it(`${name}: refuses staff acting as the director with 403 and does nothing`, async () => {
      mocks.requireClubLeaderViewer.mockResolvedValue(actingStaff);
      expect((await call()).status).toBe(403);
      for (const mock of [mocks.copyMadeForm, mocks.startMadeFormFromSample, mocks.setMadeFormReplyAlertEmails]) expect(mock).not.toHaveBeenCalled();
    });

    it(`${name}: refuses a cross-origin request before anything else`, async () => {
      mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "x" }, { status: 403 }));
      expect((await call()).status).toBe(403);
      expect(mocks.requireClubLeaderViewer).not.toHaveBeenCalled();
    });

    it(`${name}: stops at the rate limit`, async () => {
      mocks.checkClubMadeFormWriteRateLimit.mockResolvedValue({ allowed: false, decisions: [] });
      expect((await call()).status).toBe(429);
      for (const mock of [mocks.copyMadeForm, mocks.startMadeFormFromSample, mocks.setMadeFormReplyAlertEmails]) expect(mock).not.toHaveBeenCalled();
    });
  }

  it("copies and starts a draft for the club's own director and says another club's form is not found", async () => {
    const copied = await COPY(request("POST"), form());
    expect(copied.status).toBe(201);
    expect(await copied.json()).toEqual({ form: { id: "form-2" } });
    expect(mocks.copyMadeForm).toHaveBeenCalledWith(leader, "club-a", "form-1");
    expect(mocks.checkClubMadeFormWriteRateLimit).toHaveBeenCalledWith(expect.any(Request), "acct-1", "club-a");
    expect((await FROM_SAMPLE(request("POST", { sampleId: "sample-1" }), club())).status).toBe(201);
    expect(mocks.startMadeFormFromSample).toHaveBeenCalledWith(leader, "club-a", "sample-1");
    mocks.copyMadeForm.mockRejectedValue(new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found."));
    expect((await COPY(request("POST"), form())).status).toBe(404);
    mocks.startMadeFormFromSample.mockRejectedValue(new ClubFormError("MADE_FORM_SAMPLE_NOT_FOUND", "That sample could not be found."));
    expect((await FROM_SAMPLE(request("POST", { sampleId: "hidden" }), club())).status).toBe(404);
    mocks.copyMadeForm.mockRejectedValue(new ClubFormError("MADE_FORM_NOT_COPYABLE", "x"));
    expect((await COPY(request("POST"), form())).status).toBe(409);
  });

  it("rejects a malformed sample request and saves the reply addresses", async () => {
    expect((await FROM_SAMPLE(request("POST", { sampleId: "" }), club())).status).toBe(400);
    expect((await FROM_SAMPLE(request("POST", { sampleId: "x", extra: 1 }), club())).status).toBe(400);
    const saved = await ALERTS(request("PUT", { emails: ["a@example.test"] }), form());
    expect(saved.status).toBe(200);
    expect(mocks.setMadeFormReplyAlertEmails).toHaveBeenCalledWith(leader, "club-a", "form-1", ["a@example.test"]);
    mocks.setMadeFormReplyAlertEmails.mockRejectedValue(new ClubFormError("VALIDATION_FAILED", "Add at most 10 addresses.", [{ key: "emails", message: "Add at most 10 addresses." }]));
    expect((await ALERTS(request("PUT", { emails: "x" }), form())).status).toBe(400);
  });
});

describe("the sample management routes (#2099)", () => {
  for (const [name, call] of adminCalls) {
    it(`${name}: refuses anyone who is not a system administrator or Clubs Administrator`, async () => {
      mocks.requireClubsAdministration.mockRejectedValue(new AccessDeniedError("Clubs Administrator or system administrator access is required.", 403, "PERMISSION_DENIED"));
      expect((await call()).status).toBe(403);
      for (const mock of [mocks.createMadeFormSample, mocks.updateMadeFormSample, mocks.deleteMadeFormSample, mocks.setMadeFormSampleActive]) expect(mock).not.toHaveBeenCalled();
    });

    it(`${name}: refuses a cross-origin request`, async () => {
      mocks.rejectCrossOriginRequest.mockReturnValue(Response.json({ error: "x" }, { status: 403 }));
      expect((await call()).status).toBe(403);
      expect(mocks.requireClubsAdministration).not.toHaveBeenCalled();
    });
  }

  it("adds, saves, hides and deletes for a system administrator or Clubs Administrator", async () => {
    expect((await ADD_SAMPLE(request("POST", { name: "x" }))).status).toBe(201);
    expect((await SAVE_SAMPLE(request("PATCH", { name: "x" }), sample())).status).toBe(200);
    expect((await ACTIVE(request("POST", { active: false }), sample())).status).toBe(200);
    expect(mocks.setMadeFormSampleActive).toHaveBeenCalledWith({ id: "admin-1", globalRole: "SYSTEM_ADMIN" }, "sample-1", false);
    expect((await ACTIVE(request("POST", { active: "no" }), sample())).status).toBe(400);
    expect((await DELETE_SAMPLE(request("DELETE"), sample())).status).toBe(200);
  });
});
