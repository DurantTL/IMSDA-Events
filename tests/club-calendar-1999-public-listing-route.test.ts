import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The route that turns a club's meetings on the public finder on or off (#1999), through the real origin check, the real
 * club access check and the real write. Fake database, synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  rateLimit: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubCalendarPublicListing: { findUnique: vi.fn(), upsert: vi.fn() },
  },
  writeAuditLog: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubCalendarRateLimit: mocks.rateLimit }));

import { PUT } from "@/app/api/attendee/clubs/[organizationId]/calendar/public-listing/route";

const origin = "https://events.imsda.test";
const params = { params: Promise.resolve({ organizationId: "club-1" }) };
const put = (body: string, from = origin) => PUT(new Request(`${origin}/api/attendee/clubs/club-1/calendar/public-listing`, {
  method: "PUT",
  headers: { origin: from, "content-type": "application/json" },
  body,
}), params);
const on = JSON.stringify({ enabled: true });

function signedInAs(role: "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER", clubId = "club-1") {
  mocks.listDirectedClubs.mockResolvedValue([{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }]);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubCalendarPublicListing.findUnique.mockResolvedValue(null);
});

const nothingWritten = () => {
  expect(mocks.prisma.clubCalendarPublicListing.upsert).not.toHaveBeenCalled();
  expect(mocks.writeAuditLog).not.toHaveBeenCalled();
};

describe("PUT the club finder switch (#1999)", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s turn it on", async (role) => {
    signedInAs(role);
    const response = await put(on);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ listing: { enabled: true } });
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);
  });

  it("answers 401 to someone signed out", async () => {
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await put(on)).status).toBe(401);
    nothingWritten();
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("answers 403 to a club %s", async (role) => {
    signedInAs(role);
    expect((await put(on)).status).toBe(403);
    nothingWritten();
  });

  it("answers 404 to another club's director and while the calendar is off", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect((await put(on)).status).toBe(404);
    signedInAs("DIRECTOR");
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    expect((await put(on)).status).toBe(404);
    nothingWritten();
  });

  it("refuses a request from another site", async () => {
    signedInAs("DIRECTOR");
    const response = await put(on, "https://elsewhere.example");
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe("INVALID_REQUEST_ORIGIN");
    nothingWritten();
  });

  it.each(["not json", "{}", JSON.stringify({ enabled: "yes" }), JSON.stringify({ enabled: true, extra: 1 })])("answers 400 to the body %s", async (body) => {
    signedInAs("DIRECTOR");
    expect((await put(body)).status).toBe(400);
    nothingWritten();
  });
});
