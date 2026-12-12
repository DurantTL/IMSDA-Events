import { beforeEach, describe, expect, it, vi } from "vitest";

/** #1685: the family's PATCH route takes the account and email from the session only. Synthetic data only. */
const mocks = vi.hoisted(() => ({
  getCurrentAttendee: vi.fn(),
  stepPending: vi.fn(),
  crossOrigin: null as Response | null,
  setFamilyDirectContact: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => mocks.crossOrigin }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: mocks.stepPending }));
vi.mock("@/modules/youth-directory/family-contact", async () => {
  class FamilyContactError extends Error {
    constructor(readonly code: "NOT_FOUND", message: string) { super(message); }
  }
  return { FamilyContactError, setFamilyDirectContact: mocks.setFamilyDirectContact };
});

import { PATCH } from "@/app/api/attendee/youth-contact/route";
import { FamilyContactError } from "@/modules/youth-directory/family-contact";

const patch = (body: unknown) => PATCH(new Request("https://events.example.org/api/attendee/youth-contact", { method: "PATCH", body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.crossOrigin = null;
  mocks.stepPending.mockResolvedValue(false);
  mocks.getCurrentAttendee.mockResolvedValue({ via: "attendee", account: { id: "acct-1", verifiedEmail: "parent@example.org" } });
});

describe("PATCH /api/attendee/youth-contact", () => {
  it("is refused for anyone who is not a signed-in attendee, and for a cross-origin request", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ via: null, account: null });
    expect((await patch({ memberId: "m1", allow: false })).status).toBe(401);
    mocks.getCurrentAttendee.mockResolvedValue({ via: "staff", account: { id: "acct-1", verifiedEmail: "x@example.org" } });
    expect((await patch({ memberId: "m1", allow: false })).status).toBe(401);
    mocks.crossOrigin = new Response("no", { status: 403 });
    expect((await patch({ memberId: "m1", allow: false })).status).toBe(403);
    expect(mocks.setFamilyDirectContact).not.toHaveBeenCalled();
  });

  it("waits for the second sign-in step", async () => {
    mocks.stepPending.mockResolvedValue(true);
    expect((await patch({ memberId: "m1", allow: false })).status).toBe(403);
    expect(mocks.setFamilyDirectContact).not.toHaveBeenCalled();
  });

  it("uses the session's account and email, never ones in the body, and refuses extra fields", async () => {
    mocks.setFamilyDirectContact.mockResolvedValue({ memberId: "m1", firstName: "Riley", club: "Example Pathfinders", directContact: "WITHDRAWN" });
    const response = await patch({ memberId: "m1", allow: false });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(mocks.setFamilyDirectContact).toHaveBeenCalledWith({ accountId: "acct-1", verifiedEmail: "parent@example.org", memberId: "m1", allow: false });
    expect((await patch({ memberId: "m1", allow: false, accountId: "acct-2" })).status).toBe(400);
    expect((await patch("not json")).status).toBe(400);
  });

  it("answers not found for a child that is not this family's", async () => {
    mocks.setFamilyDirectContact.mockRejectedValue(new FamilyContactError("NOT_FOUND", "That child could not be found."));
    expect((await patch({ memberId: "m9", allow: true })).status).toBe(404);
  });
});
