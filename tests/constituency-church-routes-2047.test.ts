import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The church submission routes (#2047, slice 4). The staff routes admit only a conference system administrator with the module
 * on. The public routes need only a live link, answer every unusable link with the same 404, are rate limited, and never echo
 * what was typed. Session, module state, rate limits and the repository are stubbed. Synthetic data only.
 */
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  isModuleEnabled: vi.fn(),
  saveChurchMembers: vi.fn(),
  issueChurchLink: vi.fn(),
  turnOffChurchLink: vi.fn(),
  reviewSubmission: vi.fn(),
  submitForChurch: vi.fn(),
  updateForChurch: vi.fn(),
  removeForChurch: vi.fn(),
  rateLimit: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: mocks.isModuleEnabled }));
vi.mock("@/modules/rate-limit/service", () => ({ checkConstituencyChurchLinkRateLimit: mocks.rateLimit }));
vi.mock("@/modules/constituency-session/repository", () => ({}));
vi.mock("@/modules/constituency-session/church-repository", async () => {
  class ChurchSubmissionError extends Error {
    constructor(message: string, public readonly code: string, public readonly status: number) {
      super(message);
    }
  }
  return {
    ChurchSubmissionError,
    saveChurchMembers: mocks.saveChurchMembers,
    issueChurchLink: mocks.issueChurchLink,
    turnOffChurchLink: mocks.turnOffChurchLink,
    reviewSubmission: mocks.reviewSubmission,
    submitForChurch: mocks.submitForChurch,
    updateForChurch: mocks.updateForChurch,
    removeForChurch: mocks.removeForChurch,
  };
});

import { PUT as putChurch } from "@/app/api/events/[eventId]/constituency/churches/route";
import { POST as postLink } from "@/app/api/events/[eventId]/constituency/churches/link/route";
import { POST as postReview } from "@/app/api/events/[eventId]/constituency/submissions/[submissionId]/route";
import { POST as publicPost } from "@/app/api/public/constituency/church/[token]/route";
import { DELETE as publicDelete, PATCH as publicPatch } from "@/app/api/public/constituency/church/[token]/[submissionId]/route";
import { ChurchSubmissionError } from "@/modules/constituency-session/church-repository";

const sysadmin = { id: "admin-1", email: "admin@example.test", displayName: "Admin", globalRole: "SYSTEM_ADMIN" };
const eventAdmin = { id: "staff-1", email: "staff@example.test", displayName: "Staff", globalRole: null };
const json = (payload: unknown, method = "POST") => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
const eventContext = { params: Promise.resolve({ eventId: "event-1" }) };
const submissionContext = { params: Promise.resolve({ eventId: "event-1", submissionId: "sub-1" }) };
const tokenContext = { params: Promise.resolve({ token: "tok-1" }) };
const tokenRowContext = { params: Promise.resolve({ token: "tok-1", submissionId: "sub-1" }) };
const staffBase = "https://events.imsda.test/api/events/event-1/constituency";
const publicBase = "https://events.imsda.test/api/public/constituency/church/tok-1";
const person = { firstName: "Avery", lastName: "Sample", delegateType: "REGULAR", email: "avery@example.test" };

const staffRoutes = () => [
  () => putChurch(new Request(`${staffBase}/churches`, json({ churchName: "Maple Grove", memberCount: 80 }, "PUT")), eventContext),
  () => postLink(new Request(`${staffBase}/churches/link`, json({ churchName: "Maple Grove", action: "ISSUE" })), eventContext),
  () => postLink(new Request(`${staffBase}/churches/link`, json({ churchName: "Maple Grove", action: "TURN_OFF" })), eventContext),
  () => postReview(new Request(`${staffBase}/submissions/sub-1`, json({ decision: "DECLINE" })), submissionContext),
];
const staffCalls = () => [mocks.saveChurchMembers, mocks.issueChurchLink, mocks.turnOffChurchLink, mocks.reviewSubmission];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: sysadmin });
  mocks.isModuleEnabled.mockResolvedValue(true);
  mocks.saveChurchMembers.mockResolvedValue({ churchId: "c-1", memberCount: 80 });
  mocks.issueChurchLink.mockResolvedValue({ token: "fresh-token", expiresAt: new Date("2027-02-10T12:00:00Z"), churchId: "c-1" });
  mocks.turnOffChurchLink.mockResolvedValue(undefined);
  mocks.reviewSubmission.mockResolvedValue({ status: "DECLINED", delegateId: null });
  mocks.submitForChurch.mockResolvedValue({ id: "sub-1" });
  mocks.updateForChurch.mockResolvedValue({ id: "sub-1" });
  mocks.removeForChurch.mockResolvedValue(undefined);
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
});

describe("who may set up churches and review submissions", () => {
  it("refuses everyone who is not a system administrator, on every staff route, and does nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: eventAdmin });
    for (const call of staffRoutes()) expect((await call()).status).toBe(403);
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    for (const call of staffRoutes()) expect((await call()).status).toBe(401);
    for (const fn of staffCalls()) expect(fn).not.toHaveBeenCalled();
  });

  it("answers 404 when the module is off, and does nothing", async () => {
    mocks.isModuleEnabled.mockResolvedValue(false);
    for (const call of staffRoutes()) expect((await call()).status).toBe(404);
    for (const fn of staffCalls()) expect(fn).not.toHaveBeenCalled();
  });

  it("lets a system administrator through", async () => {
    for (const call of staffRoutes()) expect((await call()).status).toBe(200);
  });

  it("returns a new link's path once, built from the token, and nothing else about the church", async () => {
    const response = await postLink(new Request(`${staffBase}/churches/link`, json({ churchName: "Maple Grove", action: "ISSUE" })), eventContext);
    expect(await response.json()).toEqual({ path: "/constituency/fresh-token", expiresAt: "2027-02-10T12:00:00.000Z" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("refuses a bad member count and an unknown decision with a plain message", async () => {
    const members = await putChurch(new Request(`${staffBase}/churches`, json({ churchName: "Maple Grove", memberCount: "lots" }, "PUT")), eventContext);
    expect(members.status).toBe(400);
    const decision = await postReview(new Request(`${staffBase}/submissions/sub-1`, json({ decision: "MERGE" })), submissionContext);
    expect(decision.status).toBe(400);
    expect(mocks.saveChurchMembers).not.toHaveBeenCalled();
    expect(mocks.reviewSubmission).not.toHaveBeenCalled();
  });

  it("passes the repository's plain-words refusal through", async () => {
    mocks.reviewSubmission.mockRejectedValue(new ChurchSubmissionError("This submission has already been settled.", "ALREADY_SETTLED", 409));
    const response = await postReview(new Request(`${staffBase}/submissions/sub-1`, json({ decision: "DECLINE" })), submissionContext);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "ALREADY_SETTLED", message: "This submission has already been settled." });
  });
});

describe("a church's private link routes", () => {
  it("needs no session, only the token, and saves the name", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    const response = await publicPost(new Request(publicBase, json(person)), tokenContext);
    expect(response.status).toBe(201);
    expect(mocks.submitForChurch).toHaveBeenCalledWith("tok-1", { firstName: "Avery", lastName: "Sample", delegateType: "REGULAR", email: "avery@example.test" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
  });

  it("answers an unusable link with the same plain 404 on every route", async () => {
    const gone = () => new ChurchSubmissionError("This link is not available.", "LINK_UNAVAILABLE", 404);
    mocks.submitForChurch.mockRejectedValue(gone());
    mocks.updateForChurch.mockRejectedValue(gone());
    mocks.removeForChurch.mockRejectedValue(gone());
    const responses = [
      await publicPost(new Request(publicBase, json(person)), tokenContext),
      await publicPatch(new Request(`${publicBase}/sub-1`, json(person, "PATCH")), tokenRowContext),
      await publicDelete(new Request(`${publicBase}/sub-1`, { method: "DELETE" }), tokenRowContext),
    ];
    for (const response of responses) {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "NOT_FOUND", message: "This link is not available." });
    }
  });

  it("is rate limited before anything is read or saved", async () => {
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [{ policy: "constituency-church.link.submit.client", allowed: false, limit: 40, remaining: 0, count: 41, windowSeconds: 900, resetAfterSeconds: 60 }] });
    const responses = [
      await publicPost(new Request(publicBase, json(person)), tokenContext),
      await publicPatch(new Request(`${publicBase}/sub-1`, json(person, "PATCH")), tokenRowContext),
      await publicDelete(new Request(`${publicBase}/sub-1`, { method: "DELETE" }), tokenRowContext),
    ];
    for (const response of responses) expect(response.status).toBe(429);
    expect(mocks.submitForChurch).not.toHaveBeenCalled();
    expect(mocks.updateForChurch).not.toHaveBeenCalled();
    expect(mocks.removeForChurch).not.toHaveBeenCalled();
  });

  it("refuses a delegate type a church may not send, and never echoes what was typed", async () => {
    const response = await publicPost(new Request(publicBase, json({ ...person, delegateType: "AT_LARGE", lastName: "Sample-Secret" })), tokenContext);
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain("Sample-Secret");
    expect(mocks.submitForChurch).not.toHaveBeenCalled();
  });

  it("refuses a body that is too large before reading it", async () => {
    const response = await publicPost(new Request(publicBase, { method: "POST", headers: { "content-type": "application/json", "content-length": "999999" }, body: "{}" }), tokenContext);
    expect(response.status).toBe(413);
    expect(mocks.submitForChurch).not.toHaveBeenCalled();
  });
});
