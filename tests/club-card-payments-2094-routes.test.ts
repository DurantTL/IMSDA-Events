import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may do what with a club's charges (#2094), through the real route handlers and the roster's real
 * access gate. People come from a table of synthetic accounts; the database is a small in-memory fake and the payment
 * provider a stub. Synthetic data only.
 */

type ClubRole = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const CLUB_A = "club-a";
const CLUB_B = "club-b";

const people: Record<string, { accountId: string | null; clubs: { organizationId: string; role: ClubRole }[] }> = {
  director: { accountId: "acct-director", clubs: [{ organizationId: CLUB_A, role: "DIRECTOR" }] },
  deputy: { accountId: "acct-deputy", clubs: [{ organizationId: CLUB_A, role: "DEPUTY" }] },
  registrar: { accountId: "acct-registrar", clubs: [{ organizationId: CLUB_A, role: "REGISTRAR" }] },
  reporter: { accountId: "acct-reporter", clubs: [{ organizationId: CLUB_A, role: "REPORTER" }] },
  otherDirector: { accountId: "acct-other", clubs: [{ organizationId: CLUB_B, role: "DIRECTOR" }] },
  areaCoordinator: { accountId: "acct-coordinator", clubs: [] },
  signedOut: { accountId: null, clubs: [] },
};

const state = vi.hoisted(() => ({
  attendee: null as string | null,
  actingAs: null as null | { role: string; organizationId: string; userId: string; staffSessionId: string; actAsId: string; viaClubsAdministrator?: true },
  staffUser: null as null | { id: string; globalRole: "SYSTEM_ADMIN" | null },
  clubsAdministrators: new Set<string>(),
  connections: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  states: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
  features: new Set<string>(),
  audit: [] as Record<string, any>[], // eslint-disable-line @typescript-eslint/no-explicit-any
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-card-payment-tests" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { state.audit.push(entry); return entry; } }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({
  checkClubPaymentsRateLimit: async () => ({ allowed: true }),
  checkClubChargeEmailRateLimit: async () => ({ allowed: true }),
  checkClubChargePayRateLimit: async () => ({ allowed: true }),
}));
vi.mock("@/modules/rate-limit/domain", () => ({ applyRateLimitHeaders: (response: Response) => response }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({
  getCurrentAttendee: async () => (state.attendee ? { account: { id: state.attendee }, via: "attendee", sessionId: "s-1" } : { account: null, via: null, sessionId: null }),
}));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: async () => "OK" }));
vi.mock("@/modules/attendee-accounts/passkeys", () => ({ passkeysConfigured: async () => false }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: async () => "/account/two-step" }));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: async () => state.actingAs }));
vi.mock("@/modules/organizations/director-access", () => ({
  listDirectedClubs: async (accountId: string) => Object.values(people)
    .filter((person) => person.accountId === accountId)
    .flatMap((person) => person.clubs.map((club) => ({ organizationId: club.organizationId, name: club.organizationId, role: club.role, sponsoringChurch: null, clubKind: "PATHFINDER" }))),
}));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: state.staffUser, sessionId: "staff-1" }) }));
vi.mock("@/modules/access/admin-roles", () => ({ isActiveClubsAdministrator: async (id: string) => state.clubsAdministrators.has(id) }));

const repo = vi.hoisted(() => ({
  createClubCharge: vi.fn(),
  cancelClubCharge: vi.fn(),
  replaceClubChargeLink: vi.fn(),
  emailClubChargeLink: vi.fn(),
  loadClubChargesPage: vi.fn(),
}));
vi.mock("@/modules/club-payments/charge-repository", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/modules/club-payments/charge-repository")>()), ...repo }));
vi.mock("@/modules/communications/email-delivery", () => ({ processAccountEmailQueue: vi.fn(async () => ({})) }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after: (fn: () => unknown) => { void fn(); } }));

const plans = vi.hoisted(() => ({ createClubPaymentPlan: vi.fn(), cancelUnpaidPlanParts: vi.fn() }));
vi.mock("@/modules/club-payments/plan-repository", () => plans);

const orgRow = (id: string) => ({ id, name: id, type: "CLUB", isActive: true, clubKind: "PATHFINDER", parentOrganization: null });
const client = {
  organization: { findUnique: async ({ where }: { where: { id: string } }) => orgRow(where.id) },
  clubOptionalFeature: { findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string } } }) => (state.features.has(where.organizationId_featureKey.organizationId) ? { id: "f" } : null) },
  attendeeMfaEnrollment: { findUnique: async () => ({ status: "ACTIVE" }) },
  attendeePasskey: { count: async () => 0 },
  attendeeSession: { findUnique: async () => ({ secondFactorVerifiedAt: new Date() }) },
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));

import { GET as listRoute, POST as createRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/charges/route";
import { POST as cancelRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/charges/[chargeId]/cancel/route";
import { POST as linkRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/charges/[chargeId]/link/route";
import { POST as emailRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/charges/[chargeId]/email/route";

import { POST as planRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/plans/route";
import { POST as planCancelRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/plans/[planId]/cancel/route";

const NOW = new Date("2026-12-03T15:00:00Z");
const post = (body?: unknown) => new Request("https://events.example.test/x", { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const params = (organizationId: string, chargeId = "charge-1") => ({ params: Promise.resolve({ organizationId, chargeId }) });
const validCharge = { description: "Camporee fee", amountCents: 2500, payerPaysCardFee: true };
const validPlan = { description: "Camporee fee", totalCents: 3000, payerEmail: "payer@example.test", dueDates: ["2027-01-05", "2027-02-05"] };
const planParams = (organizationId: string) => ({ params: Promise.resolve({ organizationId, planId: "plan-1" }) });

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.assign(state, { attendee: null, actingAs: null, staffUser: null });
  state.clubsAdministrators.clear();
  state.features.clear();
  state.features.add(CLUB_A);
  plans.createClubPaymentPlan.mockResolvedValue({ id: "plan-1" });
  plans.cancelUnpaidPlanParts.mockResolvedValue({ cancelled: 2, leftAlone: 0 });
  repo.createClubCharge.mockResolvedValue({ id: "charge-1", payUrl: "https://events.example.test/pay/club/synthetic" });
  repo.cancelClubCharge.mockResolvedValue(undefined);
  repo.replaceClubChargeLink.mockResolvedValue({ payUrl: "https://events.example.test/pay/club/synthetic-2" });
  repo.emailClubChargeLink.mockResolvedValue({ messageId: "msg-1" });
  repo.loadClubChargesPage.mockResolvedValue({ state: "APPROVED", canCreate: true, charges: [], roster: [] });
});

const matrix: [keyof typeof people, number][] = [
  ["director", 200],
  ["deputy", 200],
  ["registrar", 403],
  ["reporter", 403],
  ["otherDirector", 404],
  ["areaCoordinator", 404],
  ["signedOut", 401],
];

describe("who may use the charge routes (club side)", () => {
  it.each(matrix)("%s: list gets %i", async (who, status) => {
    state.attendee = people[who].accountId;
    const response = await listRoute(new Request("https://events.example.test/x"), params(CLUB_A));
    expect(response.status).toBe(status);
    expect(repo.loadClubChargesPage).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });

  it.each(matrix)("%s: create, cancel, new link and email give the same answer", async (who, status) => {
    state.attendee = people[who].accountId;
    const created = await createRoute(post(validCharge), params(CLUB_A));
    expect(created.status).toBe(status === 200 ? 201 : status);
    expect((await cancelRoute(post(), params(CLUB_A))).status).toBe(status);
    expect((await linkRoute(post(), params(CLUB_A))).status).toBe(status);
    expect((await emailRoute(post({ recipientEmail: "payer@example.test" }), params(CLUB_A))).status).toBe(status === 200 ? 201 : status);
    const allowed = status === 200 ? 1 : 0;
    expect(repo.createClubCharge).toHaveBeenCalledTimes(allowed);
    expect(repo.cancelClubCharge).toHaveBeenCalledTimes(allowed);
    expect(repo.replaceClubChargeLink).toHaveBeenCalledTimes(allowed);
    expect(repo.emailClubChargeLink).toHaveBeenCalledTimes(allowed);
  });

  it.each(matrix)("%s: making and cancelling a payment plan give the same answer (#2289)", async (who, status) => {
    state.attendee = people[who].accountId;
    expect((await planRoute(post(validPlan), params(CLUB_A))).status).toBe(status === 200 ? 201 : status);
    expect((await planCancelRoute(post(), planParams(CLUB_A))).status).toBe(status);
    const allowed = status === 200 ? 1 : 0;
    expect(plans.createClubPaymentPlan).toHaveBeenCalledTimes(allowed);
    expect(plans.cancelUnpaidPlanParts).toHaveBeenCalledTimes(allowed);
  });

  it("answers 404, like another club, when the club has not turned Card payments on", async () => {
    state.features.clear();
    state.attendee = people.director.accountId;
    expect((await createRoute(post(validCharge), params(CLUB_A))).status).toBe(404);
    expect((await listRoute(new Request("https://events.example.test/x"), params(CLUB_A))).status).toBe(404);
    expect(repo.createClubCharge).not.toHaveBeenCalled();
  });

  it("lets a staff user acting as the director in, for that club only", async () => {
    state.staffUser = { id: "user-staff", globalRole: "SYSTEM_ADMIN" };
    expect((await createRoute(post(validCharge), params(CLUB_A))).status).toBe(401);
    state.actingAs = { role: "CLUB_DIRECTOR", organizationId: CLUB_A, userId: "user-staff", staffSessionId: "s", actAsId: "act-1", viaClubsAdministrator: true };
    expect((await createRoute(post(validCharge), params(CLUB_A))).status).toBe(201);
    expect(repo.createClubCharge.mock.calls[0]![2]).toMatchObject({ userId: "user-staff", actAsId: "act-1" });
    expect((await createRoute(post(validCharge), params(CLUB_B))).status).toBe(401);
  });

  it("refuses a bad charge before it reaches the repository", async () => {
    state.attendee = people.director.accountId;
    for (const body of [{ ...validCharge, amountCents: 0 }, { ...validCharge, organizationId: CLUB_B }, { description: "", amountCents: 2500 }]) {
      expect((await createRoute(post(body), params(CLUB_A))).status).toBe(400);
    }
    expect(repo.createClubCharge).not.toHaveBeenCalled();
  });

  it("returns the pay link in the create answer and never in the list", async () => {
    state.attendee = people.director.accountId;
    const created = await createRoute(post(validCharge), params(CLUB_A));
    expect(JSON.stringify(await created.json())).toContain("/pay/club/");
    const list = await listRoute(new Request("https://events.example.test/x"), params(CLUB_A));
    expect(JSON.stringify(await list.json())).not.toContain("/pay/club/");
  });
});
