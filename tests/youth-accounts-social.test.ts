import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  rateLimit: vi.fn(async () => ({ allowed: true })),
  work: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({
  attendeeSignInStepPending: async () => false,
  attendeeSecondStepPending: async () => false,
}));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/community/repository", () => {
  class CommunityError extends Error {}
  return {
    CommunityError,
    acceptCommunityConduct: mocks.work,
    createCommunityPost: mocks.work,
    deleteCommunityPost: mocks.work,
    editCommunityPost: mocks.work,
    markCommunityNotificationsRead: mocks.work,
    getAttendeeCommunityPostPage: mocks.work,
    reportCommunityPost: mocks.work,
    searchAttendeeCommunityPosts: mocks.work,
    setCommunityAmen: mocks.work,
    updateCommunityNotifications: mocks.work,
  };
});
vi.mock("@/modules/profile-photos/member-photos", () => ({ saveOwnAccountPhoto: mocks.work, removeOwnAccountPhoto: mocks.work }));
vi.mock("@/modules/youth-directory/family-contact", () => ({ FamilyContactError: class extends Error {}, setFamilyDirectContact: mocks.work }));
vi.mock("@/modules/visiting-clubs/repository", () => ({ submitVisitingClubRequest: mocks.work }));
vi.mock("@/modules/rate-limit/service", () => ({
  checkNetworkingRateLimit: mocks.rateLimit,
  checkExhibitorRateLimit: mocks.rateLimit,
  checkAttendeeCommunityPostRateLimit: mocks.rateLimit,
  checkVisitingClubLinkRateLimit: mocks.rateLimit,
  checkVisitingClubSharedSubmitRateLimit: mocks.rateLimit,
  checkVisitingClubSubmitRateLimit: mocks.rateLimit,
}));

import { GET as communityGet, POST as communityPost } from "@/app/api/attendee/events/[eventId]/community/route";
import { POST as photoPost } from "@/app/api/attendee/profile/photo/route";
import { POST as visitingPost } from "@/app/api/attendee/visiting-clubs/request/route";
import { PATCH as youthContactPatch } from "@/app/api/attendee/youth-contact/route";
import { photoAttendee } from "@/modules/event-photos/route-support";
import { requireExhibitorAccount } from "@/modules/exhibitor-leads/attendee-route";
import { requireInstructorAccount } from "@/modules/honors/instructor-api";
import { requireNetworkingAccount } from "@/modules/networking/attendee-route";

const account = { id: "acct-1", verifiedEmail: "teen@example.test", displayName: "Sample Teen", minorYouth: true };
const context = { params: Promise.resolve({ eventId: "event-1" }) };
const request = (method = "POST") => new Request("http://localhost/api", { method, ...(method === "GET" ? {} : { body: "{}" }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentAttendee.mockResolvedValue({ account, via: "attendee", sessionId: "session-1" });
});

describe("what a youth account under 18 is refused", () => {
  it.each([
    ["networking", () => requireNetworkingAccount(request(), "profile")],
    ["exhibitor contact sharing", () => requireExhibitorAccount(request(), "share")],
    ["event photos", () => photoAttendee()],
  ])("%s", async (_label, gate) => {
    const result = await gate();
    expect(result.response?.status).toBe(403);
    expect(mocks.rateLimit).not.toHaveBeenCalled();
  });

  it.each([
    ["community posting", () => communityPost(request(), context)],
    ["community reading", () => communityGet(request("GET"), context)],
    ["adding a profile photo", () => photoPost(request())],
    ["the visiting club request", () => visitingPost(request())],
    ["the youth director contact choice", () => youthContactPatch(request("PATCH"))],
  ])("%s", async (_label, call) => {
    expect((await call()).status).toBe(403);
    expect(mocks.work).not.toHaveBeenCalled();
  });

  it("instructor classes", async () => {
    await expect(requireInstructorAccount()).rejects.toMatchObject({ status: 403 });
  });

  it("but not an account without the mark", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct-2", verifiedEmail: "adult@example.test", displayName: "Sample Adult" }, via: "attendee", sessionId: "s" });
    expect((await requireNetworkingAccount(request(), "profile")).account?.id).toBe("acct-2");
    expect((await photoAttendee()).account?.id).toBe("acct-2");
  });
});
