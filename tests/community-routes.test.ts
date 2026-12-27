import { beforeEach, describe, expect, it, vi } from "vitest";

const signInStep = vi.hoisted(() => ({ pending: vi.fn() }));
const mocks = vi.hoisted(() => {
  class MockAccessDeniedError extends Error {
    constructor(
      message: string,
      public readonly status = 403,
      public readonly code = "PERMISSION_DENIED",
    ) {
      super(message);
    }
  }
  return {
    AccessDeniedError: MockAccessDeniedError,
    rejectCrossOriginRequest: vi.fn(),
    getCurrentAttendee: vi.fn(),
    getCurrentSession: vi.fn(),
    requirePermission: vi.fn(),
    findActiveMembership: vi.fn(),
    acceptCommunityConduct: vi.fn(),
    updateCommunityNotifications: vi.fn(),
    createCommunityPost: vi.fn(),
    editCommunityPost: vi.fn(),
    deleteCommunityPost: vi.fn(),
    reportCommunityPost: vi.fn(),
    markCommunityNotificationsRead: vi.fn(),
    searchAttendeeCommunityPosts: vi.fn(),
    getAttendeeCommunityPostPage: vi.fn(),
    updateCommunitySettings: vi.fn(),
    moderateCommunityPost: vi.fn(),
    resolveCommunityReport: vi.fn(),
    setCommunityAmen: vi.fn(),
    pinCommunityPost: vi.fn(),
    checkAttendeeCommunityPostRateLimit: vi.fn(),
  };
});

vi.mock("@/modules/access/request-security", () => ({
  rejectCrossOriginRequest: mocks.rejectCrossOriginRequest,
}));
vi.mock("@/modules/access/current-session", () => ({
  getCurrentSession: mocks.getCurrentSession,
}));
vi.mock("@/modules/access/authorization", () => ({
  AccessDeniedError: mocks.AccessDeniedError,
  requirePermission: mocks.requirePermission,
}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({
  getCurrentAttendee: mocks.getCurrentAttendee,
}));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({
  attendeeSignInStepPending: signInStep.pending,
}));
vi.mock("@/modules/events/repository", () => ({
  findActiveMembership: mocks.findActiveMembership,
}));
vi.mock("@/modules/community/repository", () => ({
  CommunityError: class CommunityError extends Error {},
  acceptCommunityConduct: mocks.acceptCommunityConduct,
  updateCommunityNotifications: mocks.updateCommunityNotifications,
  createCommunityPost: mocks.createCommunityPost,
  editCommunityPost: mocks.editCommunityPost,
  deleteCommunityPost: mocks.deleteCommunityPost,
  reportCommunityPost: mocks.reportCommunityPost,
  markCommunityNotificationsRead: mocks.markCommunityNotificationsRead,
  searchAttendeeCommunityPosts: mocks.searchAttendeeCommunityPosts,
  getAttendeeCommunityPostPage: mocks.getAttendeeCommunityPostPage,
  updateCommunitySettings: mocks.updateCommunitySettings,
  moderateCommunityPost: mocks.moderateCommunityPost,
  resolveCommunityReport: mocks.resolveCommunityReport,
  setCommunityAmen: mocks.setCommunityAmen,
  pinCommunityPost: mocks.pinCommunityPost,
}));
vi.mock("@/modules/rate-limit/service", () => ({
  checkAttendeeCommunityPostRateLimit: mocks.checkAttendeeCommunityPostRateLimit,
}));

import { GET as attendeeGet, POST as attendeePost } from "@/app/api/attendee/events/[eventId]/community/route";
import { PATCH as staffPatch } from "@/app/api/events/[eventId]/community/route";

const context = { params: Promise.resolve({ eventId: "event-1" }) };
const account = {
  id: "account-1",
  verifiedEmail: "attendee@example.org",
  displayName: "Attendee One",
};

function request(method: "POST" | "PATCH", body: unknown) {
  return new Request("https://events.imsda.test/api/community", {
    method,
    headers: {
      origin: "https://events.imsda.test",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rejectCrossOriginRequest.mockReturnValue(null);
  signInStep.pending.mockResolvedValue(false);
  mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "session-1" });
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "staff-1" } });
  mocks.requirePermission.mockResolvedValue({ user: { id: "staff-1" } });
  mocks.checkAttendeeCommunityPostRateLimit.mockResolvedValue({
    allowed: true,
    decisions: [{
      policy: "attendee.community.post.account",
      allowed: true,
      limit: 6,
      remaining: 5,
      count: 1,
      windowSeconds: 900,
      resetAfterSeconds: 900,
    }],
  });
});

describe("attendee community route", () => {
  it("creates an event-scoped post for a signed-in attendee", async () => {
    const response = await attendeePost(request("POST", {
      action: "CREATE_POST",
      body: "Does anyone need help carrying bags?",
      parentId: null,
    }), context);

    expect(response.status).toBe(200);
    expect(mocks.createCommunityPost).toHaveBeenCalledWith(account, "event-1", {
      action: "CREATE_POST",
      body: "Does anyone need help carrying bags?",
      parentId: null,
    });
    expect(response.headers.get("ratelimit-remaining")).toBe("5");
    expect(mocks.checkAttendeeCommunityPostRateLimit).toHaveBeenCalledWith(
      expect.any(Request), account.id, "event-1", "post",
    );
  });

  it("rejects an exhausted attendee post bucket before writing", async () => {
    mocks.checkAttendeeCommunityPostRateLimit.mockResolvedValue({
      allowed: false,
      decisions: [{
        policy: "attendee.community.post.account", allowed: false, limit: 6,
        remaining: 0, count: 7, windowSeconds: 900, resetAfterSeconds: 311,
      }],
    });
    const response = await attendeePost(request("POST", {
      action: "CREATE_POST", body: "A message that should be limited.", parentId: null,
    }), context);

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("311");
    expect(mocks.createCommunityPost).not.toHaveBeenCalled();
  });

  it("does not let the staff attendee bridge post as a registrant", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "staff", sessionId: null });
    const response = await attendeePost(request("POST", {
      action: "ACCEPT_CONDUCT",
    }), context);

    expect(response.status).toBe(401);
    expect(mocks.acceptCommunityConduct).not.toHaveBeenCalled();
  });

  it("refuses a club-role session that still owes its emailed sign-in code (#1410)", async () => {
    signInStep.pending.mockResolvedValue(true);
    const post = await attendeePost(request("POST", {
      action: "CREATE_POST", body: "Posted before the sign-in code.", parentId: null,
    }), context);
    expect(post.status).toBe(403);
    expect((await post.json()).code).toBe("SECOND_STEP_REQUIRED");
    expect(mocks.createCommunityPost).not.toHaveBeenCalled();

    const search = await attendeeGet(new Request("https://events.imsda.test/api/community?q=bags"), context);
    expect(search.status).toBe(403);
    expect(mocks.searchAttendeeCommunityPosts).not.toHaveBeenCalled();
  });

  it("searches only through the signed-in attendee boundary", async () => {
    mocks.searchAttendeeCommunityPosts.mockResolvedValue([{
      id: "post-1", parentId: null, body: "Need a ride from the airport", createdAt: "2026-09-21T12:00:00.000Z", authorName: "Attendee Two", isOwn: false,
    }]);
    const response = await attendeeGet(new Request("https://events.imsda.test/api/community?q=ride"), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ results: [{ id: "post-1" }] });
    expect(mocks.searchAttendeeCommunityPosts).toHaveBeenCalledWith(account, "event-1", "ride");
  });

  it("treats an empty community search as the normal paged board list", async () => {
    mocks.getAttendeeCommunityPostPage.mockResolvedValue({ posts: [{ id: "post-1" }], nextPostCursor: null });
    const response = await attendeeGet(new Request("https://events.imsda.test/api/community?q="), context);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ posts: [{ id: "post-1" }], nextPostCursor: null });
    expect(mocks.getAttendeeCommunityPostPage).toHaveBeenCalledWith(account, "event-1");
    expect(mocks.searchAttendeeCommunityPosts).not.toHaveBeenCalled();
  });

  it("still requires an attendee sign-in for an empty community search", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account, via: "staff", sessionId: null });
    const response = await attendeeGet(new Request("https://events.imsda.test/api/community?q="), context);

    expect(response.status).toBe(401);
    expect(mocks.getAttendeeCommunityPostPage).not.toHaveBeenCalled();
  });

  it("rejects an over-long community search without querying posts", async () => {
    const response = await attendeeGet(new Request(`https://events.imsda.test/api/community?q=${"x".repeat(81)}`), context);

    expect(response.status).toBe(400);
    expect(mocks.searchAttendeeCommunityPosts).not.toHaveBeenCalled();
  });

  it("routes author edits and tombstone deletes through the attendee boundary", async () => {
    await attendeePost(request("POST", {
      action: "EDIT_POST",
      postId: "post-1",
      body: "Updated retreat note",
    }), context);
    await attendeePost(request("POST", { action: "DELETE_POST", postId: "post-1" }), context);

    expect(mocks.editCommunityPost).toHaveBeenCalledWith(account, "event-1", {
      action: "EDIT_POST", postId: "post-1", body: "Updated retreat note",
    });
    expect(mocks.deleteCommunityPost).toHaveBeenCalledWith(account, "event-1", {
      action: "DELETE_POST", postId: "post-1",
    });
  });

  it("rejects cross-origin mutations before reading attendee identity", async () => {
    mocks.rejectCrossOriginRequest.mockReturnValue(
      Response.json({ error: "CROSS_ORIGIN_REQUEST" }, { status: 403 }),
    );
    const response = await attendeePost(request("POST", {
      action: "ACCEPT_CONDUCT",
    }), context);

    expect(response.status).toBe(403);
    expect(mocks.getCurrentAttendee).not.toHaveBeenCalled();
  });
});
describe("staff community route", () => {
  it("requires communications permission before enabling discussion", async () => {
    const input = {
      action: "UPDATE_SETTINGS",
      isEnabled: true,
      allowNewPosts: true,
      allowReplies: true,
      conductText: "Be kind, protect privacy, respect one another, and keep every post focused on the event.",
      retentionDays: 30,
    };
    const response = await staffPatch(request("PATCH", input), context);

    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(
      { user: { id: "staff-1" } },
      "event-1",
      "MANAGE_COMMUNICATIONS",
      mocks.findActiveMembership,
    );
    expect(mocks.updateCommunitySettings).toHaveBeenCalledWith("event-1", "staff-1", input);
  });
});

describe("Amen, pinning and topics over the routes", () => {
  it.each([["EDIT_POST", "edit"], ["SET_POLL_VOTE", "vote"]])("rate limits %s", async (action, kind) => {
    const input = action === "EDIT_POST" ? { action, postId: "post-1", body: "New words" } : { action, postId: "post-1", optionId: null };
    mocks.checkAttendeeCommunityPostRateLimit.mockResolvedValue({
      allowed: false,
      decisions: [{ policy: "test", allowed: false, limit: 12, remaining: 0, count: 13, windowSeconds: 900, resetAfterSeconds: 60 }],
    });
    const response = await attendeePost(request("POST", input), context);
    expect(response.status).toBe(429);
    expect(mocks.checkAttendeeCommunityPostRateLimit).toHaveBeenCalledWith(expect.any(Request), account.id, "event-1", kind);
    expect(mocks.editCommunityPost).not.toHaveBeenCalled();
  });

  it("records an Amen under its own rate limit", async () => {
    const response = await attendeePost(request("POST", { action: "SET_AMEN", postId: "post-1", amen: true }), context);
    expect(response.status).toBe(200);
    expect(mocks.setCommunityAmen).toHaveBeenCalledWith(account, "event-1", { action: "SET_AMEN", postId: "post-1", amen: true });
    expect(mocks.checkAttendeeCommunityPostRateLimit).toHaveBeenCalledWith(expect.any(Request), account.id, "event-1", "amen");
  });

  it("passes the topic filter to the server-side page", async () => {
    mocks.getAttendeeCommunityPostPage.mockResolvedValue({ posts: [], nextPostCursor: null });
    await attendeeGet(new Request("https://events.imsda.test/api/community?topic=rides&cursor=post-9"), context);
    expect(mocks.getAttendeeCommunityPostPage).toHaveBeenCalledWith(account, "event-1", "post-9", "RIDES");
  });

  it("lets only communications staff pin", async () => {
    const response = await staffPatch(request("PATCH", { action: "PIN_POST", postId: "post-1", pinned: true }), context);
    expect(response.status).toBe(200);
    expect(mocks.requirePermission).toHaveBeenCalledWith(expect.anything(), "event-1", "MANAGE_COMMUNICATIONS", mocks.findActiveMembership);
    expect(mocks.pinCommunityPost).toHaveBeenCalledWith("event-1", "staff-1", { action: "PIN_POST", postId: "post-1", pinned: true });

    mocks.pinCommunityPost.mockClear();
    mocks.requirePermission.mockRejectedValue(new mocks.AccessDeniedError("No access."));
    const refused = await staffPatch(request("PATCH", { action: "PIN_POST", postId: "post-1", pinned: true }), context);
    expect(refused.status).toBe(403);
    expect(mocks.pinCommunityPost).not.toHaveBeenCalled();
  });
});
