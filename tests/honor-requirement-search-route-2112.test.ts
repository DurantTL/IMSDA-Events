import { beforeEach, describe, expect, it, vi } from "vitest";

// #2112: the honor requirement search route. Synthetic data only.
const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  hasClubsAdministration: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  attendeeSecondStepPending: vi.fn(),
  searchHonorRequirements: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/access/admin-roles", () => ({ hasClubsAdministration: mocks.hasClubsAdministration }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/club-rosters/access", () => ({ attendeeSecondStepPending: mocks.attendeeSecondStepPending }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/requirements/repository", () => ({ searchHonorRequirements: mocks.searchHonorRequirements }));

import { GET } from "@/app/api/honors/requirement-search/route";

const ask = (q?: string) => GET(new Request(`https://events.imsda.test/api/honors/requirement-search${q === undefined ? "" : `?q=${encodeURIComponent(q)}`}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user: null });
  mocks.hasClubsAdministration.mockResolvedValue(false);
  mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
  mocks.listDirectedClubs.mockResolvedValue([]);
  mocks.attendeeSecondStepPending.mockResolvedValue(false);
  mocks.searchHonorRequirements.mockResolvedValue([{ honorId: "h-knots", snippet: "Tie three sample knots." }]);
});

describe("honor requirement search route (#2112)", () => {
  it("answers 401 to someone signed out and reads nothing", async () => {
    const response = await ask("knots");
    expect(response.status).toBe(401);
    expect(mocks.searchHonorRequirements).not.toHaveBeenCalled();
  });

  it("answers 403 to a staff user without the catalog and an attendee with no club role, and reads nothing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "staff-1", globalRole: "STAFF" } });
    expect((await ask("knots")).status).toBe(403);
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct-1" }, via: "attendee", sessionId: "s-1" });
    expect((await ask("knots")).status).toBe(403);
    expect(mocks.searchHonorRequirements).not.toHaveBeenCalled();
  });

  it("answers 403 to a club reporter, whose role does not reach the Honors page", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct-1" }, via: "attendee", sessionId: "s-1" });
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", role: "REPORTER" }]);
    expect((await ask("knots")).status).toBe(403);
    expect(mocks.searchHonorRequirements).not.toHaveBeenCalled();
  });

  it("answers 403 to a club leader whose second sign-in step is still pending, and reads nothing", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct-1" }, via: "attendee", sessionId: "s-1" });
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", role: "DIRECTOR" }]);
    mocks.attendeeSecondStepPending.mockResolvedValue(true);
    const response = await ask("knots");
    expect(response.status).toBe(403);
    expect((await response.json()).message).toContain("two-step");
    expect(mocks.attendeeSecondStepPending).toHaveBeenCalledWith("acct-1", "attendee", "s-1", expect.any(Date));
    expect(mocks.searchHonorRequirements).not.toHaveBeenCalled();
  });

  it("lets honor catalog staff search", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.hasClubsAdministration.mockResolvedValue(true);
    const response = await ask("tie knots");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ matches: [{ honorId: "h-knots", snippet: "Tie three sample knots." }] });
    expect(mocks.searchHonorRequirements).toHaveBeenCalledWith(["tie", "knots"]);
    expect(mocks.getCurrentAttendee).not.toHaveBeenCalled();
  });

  it.each(["DIRECTOR", "DEPUTY", "REGISTRAR"])("lets a club %s search", async (role) => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "acct-1" }, via: "attendee", sessionId: "s-1" });
    mocks.listDirectedClubs.mockResolvedValue([{ organizationId: "club-1", role }]);
    expect((await ask("knots")).status).toBe(200);
    expect(mocks.searchHonorRequirements).toHaveBeenCalledWith(["knots"]);
  });

  it("returns no matches, without a read, for an empty or too-short search", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.hasClubsAdministration.mockResolvedValue(true);
    for (const q of [undefined, "", "a", "ab !"]) {
      expect(await (await ask(q)).json()).toEqual({ matches: [] });
    }
    expect(mocks.searchHonorRequirements).not.toHaveBeenCalled();
  });

  it("caps the text and the words it reads", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.hasClubsAdministration.mockResolvedValue(true);
    await ask("one two three four five six seven");
    expect(mocks.searchHonorRequirements).toHaveBeenLastCalledWith(["one", "two", "three", "four", "five"]);
    await ask(`${"x".repeat(500)}`);
    expect(mocks.searchHonorRequirements).toHaveBeenLastCalledWith(["x".repeat(80)]);
  });

  it("answers 500 without details when the read fails", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: { id: "admin-1", globalRole: "SYSTEM_ADMIN" } });
    mocks.hasClubsAdministration.mockResolvedValue(true);
    mocks.searchHonorRequirements.mockRejectedValue(new Error("db down"));
    const response = await ask("knots");
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("db down");
  });
});
