import { beforeEach, describe, expect, it, vi } from "vitest";

/** Session sign-up (#207): the shared rules and the private-link route's checks. The database rules are proven by `npm run test:event-sessions`. */
const mocks = vi.hoisted(() => ({
  authorize: vi.fn(), rateLimit: vi.fn(), signUp: vi.fn(), remove: vi.fn(), view: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/public-access/repository", () => ({ authorizeRegistrationAccessToken: mocks.authorize }));
vi.mock("@/modules/rate-limit/service", () => ({ checkPublicManageRateLimit: mocks.rateLimit }));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/event-sessions/repository", () => ({
  EventSessionError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock("@/modules/event-sessions/signups", () => ({ registrantSignUp: mocks.signUp, registrantRemoveSignup: mocks.remove, getRegistrantSessionView: mocks.view }));

import { DELETE, POST } from "@/app/api/public/manage/[token]/sessions/route";
import { EventSessionError } from "@/modules/event-sessions/repository";
import { overlaps, rosterCsv, signupProblem, type SignupTarget } from "@/modules/event-sessions/signup-domain";

const target: SignupTarget = { id: "t1", startsAt: "2027-06-05T09:00", endsAt: "2027-06-05T10:00", cancelled: false, capacity: 2, attendeeTypeIds: [] };
const free = { attendeeTypeId: null, held: [] };
const other = { occurrenceId: "t2", startsAt: "2027-06-05T09:30", endsAt: "2027-06-05T10:30", cancelled: false };

describe("sign-up rules (#207)", () => {
  it("treats back-to-back times as free and any shared minute as a clash", () => {
    expect(overlaps(target, { startsAt: "2027-06-05T10:00", endsAt: "2027-06-05T11:00" })).toBe(false);
    expect(overlaps(target, other)).toBe(true);
  });

  it("refuses cancelled, full, repeated, clashing and not-allowed sign-ups", () => {
    expect(signupProblem(target, free, 1)).toBeNull();
    expect(signupProblem(target, free, 2)).toBe("FULL");
    expect(signupProblem({ ...target, capacity: null }, free, 500)).toBeNull();
    expect(signupProblem({ ...target, cancelled: true }, free, 0)).toBe("CANCELLED");
    expect(signupProblem(target, { ...free, held: [{ ...other, occurrenceId: "t1" }] }, 0)).toBe("ALREADY");
    expect(signupProblem(target, { ...free, held: [other] }, 0)).toBe("OVERLAP");
    expect(signupProblem(target, { ...free, held: [{ ...other, cancelled: true }] }, 0)).toBeNull();
    const limited = { ...target, attendeeTypeIds: ["adult"] };
    expect(signupProblem(limited, free, 0)).toBe("NOT_ELIGIBLE");
    expect(signupProblem(limited, { ...free, attendeeTypeId: "youth" }, 0)).toBe("NOT_ELIGIBLE");
    expect(signupProblem(limited, { ...free, attendeeTypeId: "adult" }, 0)).toBeNull();
  });

  it("keeps a typed name from running as a spreadsheet formula", () => {
    const csv = rosterCsv({
      timeZone: "America/Chicago", occurrenceId: "t1", title: "Workshop", when: "Saturday", location: "", leader: "", capacity: null, feeCents: 0, cancelled: false, eligible: [],
      entries: [{ signupId: "s", name: "=1+1", confirmationCode: "ABC", attendeeType: "", addedBy: "Staff", addedAt: "2027-01-01T00:00:00.000Z", feeCents: 0, notes: [] }],
    });
    expect(csv).not.toContain(",=1+1");
  });
});

describe("the private-link sign-up route (#207)", () => {
  const context = { params: Promise.resolve({ token: "synthetic-token" }) };
  const send = (handler: typeof POST, body: unknown = { attendeeId: "a1", occurrenceId: "t1" }, origin = "http://localhost") => (
    handler(new Request("http://localhost/api/public/manage/synthetic-token/sessions", { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) }), context)
  );

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rateLimit.mockResolvedValue({ allowed: true });
    mocks.authorize.mockResolvedValue({ registrationId: "r1", eventId: "e1" });
    mocks.view.mockResolvedValue({ readOnly: false, times: [], people: [] });
  });

  it("takes the registration from the link, never from the browser", async () => {
    expect((await send(POST)).status).toBe(200);
    expect(mocks.rateLimit).toHaveBeenCalledWith(expect.any(Request), "synthetic-token", "sessions");
    expect(mocks.signUp).toHaveBeenCalledWith({ registrationId: "r1", eventId: "e1" }, { attendeeId: "a1", occurrenceId: "t1" });
    expect((await send(POST, { attendeeId: "a1", occurrenceId: "t1", registrationId: "r2" })).status).toBe(400);
    expect(mocks.signUp).toHaveBeenCalledTimes(1);
  });

  it("refuses a dead link, a rate-limited caller and another origin before changing anything", async () => {
    expect((await send(POST, undefined, "https://elsewhere.example")).status).toBe(403);
    mocks.authorize.mockResolvedValue(null);
    expect((await send(DELETE)).status).toBe(404);
    mocks.rateLimit.mockResolvedValue({ allowed: false });
    expect((await send(POST)).status).toBe(429);
    expect(mocks.signUp).not.toHaveBeenCalled();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("answers a refused rule with its own words and no caching", async () => {
    mocks.signUp.mockRejectedValue(new EventSessionError("FULL", "That time is full."));
    const response = await send(POST);
    expect(response.status).toBe(409);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(await response.json()).toEqual({ error: "FULL", message: "That time is full." });
  });
});
