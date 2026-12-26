import { beforeEach, describe, expect, it, vi } from "vitest";

/** Who may remove a course pass (#493). Sample data only; sign-in, the rate limit and the delete itself are mocked. */

const mocks = vi.hoisted(() => ({ rosterAccess: vi.fn(), featureOn: vi.fn(), remove: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ APP_BASE_URL: "https://events.imsda.test" }), isServerEnvironmentError: () => false }));
vi.mock("@/modules/club-features/repository", () => ({ isClubFeatureEnabled: mocks.featureOn }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubCourseRateLimit: async () => ({ allowed: true }) }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/training-courses/repository", () => ({ deleteCourseCompletion: mocks.remove }));
vi.mock("@/modules/club-rosters/access", async () => {
  const actual = await vi.importActual<typeof import("@/modules/club-rosters/access")>("@/modules/club-rosters/access");
  return { ...actual, requireRosterAccess: mocks.rosterAccess };
});

import { DELETE } from "@/app/api/attendee/clubs/[organizationId]/courses/completions/[completionId]/route";
import { RosterAccessError } from "@/modules/club-rosters/access";

const director = { actor: { kind: "ATTENDEE", accountId: "account-1" }, capabilities: { editProfile: true } };

const remove = (origin = "https://events.imsda.test") => DELETE(
  new Request("https://events.imsda.test/x", { method: "DELETE", headers: { origin } }),
  { params: Promise.resolve({ organizationId: "club-1", completionId: "done-1" }) },
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.rosterAccess.mockResolvedValue(director);
  mocks.featureOn.mockResolvedValue(true);
});

describe("DELETE a course pass", () => {
  it("lets the club's own director or deputy remove it", async () => {
    expect((await remove()).status).toBe(200);
    expect(mocks.remove).toHaveBeenCalledWith("club-1", "done-1", "account-1");
  });

  it.each([
    ["staff acting as director", () => mocks.rosterAccess.mockResolvedValue({ actor: { kind: "STAFF_ACTING", userId: "u", actAsId: "a" }, capabilities: { editProfile: true } })],
    ["a registrar", () => mocks.rosterAccess.mockResolvedValue({ ...director, capabilities: { editProfile: false, editRoster: true } })],
    ["a reporter", () => mocks.rosterAccess.mockResolvedValue({ ...director, capabilities: { editProfile: false, editRoster: false } })],
    ["another club's director", () => mocks.rosterAccess.mockRejectedValue(new RosterAccessError("NOT_FOUND", 404, "That page could not be found."))],
    ["a club with courses off", () => mocks.featureOn.mockResolvedValue(false)],
  ])("answers 404 and removes nothing for %s", async (_name, arrange) => {
    arrange();
    expect((await remove()).status).toBe(404);
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("refuses a request from another site", async () => {
    expect((await remove("https://elsewhere.example")).status).toBe(403);
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
