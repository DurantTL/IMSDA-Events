import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who may do what with a club's card payment connection (#2093), through the real route handlers and the roster's real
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

const adapterStub = vi.hoisted(() => ({
  completeConnection: vi.fn(),
  revoke: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-encryption-key-for-card-payment-tests" }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: async (entry: Record<string, unknown>) => { state.audit.push(entry); return entry; } }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubPaymentsRateLimit: async () => ({ allowed: true }) }));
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
vi.mock("@/modules/club-payments/adapters", () => ({
  getClubPaymentAdapter: () => ({
    provider: "SQUARE",
    isConfigured: () => true,
    authorizeUrl: (value: string) => `https://square.test/oauth2/authorize?state=${value}`,
    completeConnection: adapterStub.completeConnection,
    renew: vi.fn(),
    revoke: adapterStub.revoke,
  }),
}));

function matches(row: Record<string, any>, where: Record<string, any> = {}): boolean { // eslint-disable-line @typescript-eslint/no-explicit-any
  return Object.entries(where).every(([key, cond]) => {
    if (key === "organization") return cond.clubOptionalFeatures ? state.features.has(row.organizationId) : true;
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, arg]) => (op === "not" ? value !== arg : op === "gt" ? value instanceof Date && value > (arg as Date) : true));
    }
    return (value ?? null) === (cond ?? null);
  });
}
const orgRow = (id: string) => ({ id, name: id, type: "CLUB", isActive: true, clubKind: "PATHFINDER", parentOrganization: null });
const find = (rows: Record<string, any>[]) => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
  findFirst: async ({ where }: { where?: Record<string, unknown> }) => rows.find((r) => matches(r, where)) ?? null,
  findUnique: async ({ where }: { where: Record<string, unknown> }) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
  create: async ({ data }: { data: Record<string, any> }) => { rows.push({ createdAt: new Date(), ...data }); return data; }, // eslint-disable-line @typescript-eslint/no-explicit-any
  updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
    const hits = rows.filter((r) => matches(r, where));
    hits.forEach((r) => Object.assign(r, data));
    return { count: hits.length };
  },
  update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => { const row = rows.find((r) => r.id === where.id)!; Object.assign(row, data); return row; },
});
const client = {
  clubPaymentConnection: find(state.connections),
  clubPaymentOAuthState: find(state.states),
  clubAutopay: { findMany: async () => [] }, // #2366: disconnecting also stops automatic charges; none here.
  organization: { findUnique: async ({ where }: { where: { id: string } }) => orgRow(where.id) },
  clubOptionalFeature: { findUnique: async ({ where }: { where: { organizationId_featureKey: { organizationId: string } } }) => (state.features.has(where.organizationId_featureKey.organizationId) ? { id: "f" } : null) },
  attendeeMfaEnrollment: { findUnique: async () => ({ status: "ACTIVE" }) },
  attendeePasskey: { count: async () => 0 },
  attendeeSession: { findUnique: async () => ({ secondFactorVerifiedAt: new Date() }) },
  $transaction: async <T,>(fn: (tx: unknown) => Promise<T>) => fn(client),
};
vi.mock("@/lib/prisma", () => ({ getPrisma: () => client }));

import { POST as connectRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/connect/route";
import { POST as disconnectRoute } from "@/app/api/attendee/clubs/[organizationId]/card-payments/disconnect/route";
import { GET as callbackRoute } from "@/app/api/club-payments/square/callback/route";
import { GET as stripeCallbackRoute } from "@/app/api/club-payments/stripe/callback/route";
import { POST as staffRoute } from "@/app/api/admin/club-payment-connections/[connectionId]/route";

const NOW = new Date("2026-12-03T15:00:00Z");
const post = (body?: unknown) => new Request("https://events.example.test/x", { method: "POST", headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
const params = (organizationId: string) => ({ params: Promise.resolve({ organizationId }) });
const staffParams = (connectionId: string) => ({ params: Promise.resolve({ connectionId }) });

function signInAs(who: keyof typeof people) {
  state.attendee = people[who].accountId;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  Object.assign(state, { attendee: null, actingAs: null, staffUser: null });
  state.clubsAdministrators.clear();
  state.connections.length = 0;
  state.states.length = 0;
  state.audit.length = 0;
  state.features.clear();
  state.features.add(CLUB_A);
  adapterStub.completeConnection.mockResolvedValue({
    accessToken: "access-token-synthetic-1", refreshToken: "refresh-token-synthetic-1", expiresAt: new Date("2027-01-02T00:00:00Z"),
    accountId: "MERCHANT-SYNTHETIC", locationId: "LOCATION-SYNTHETIC", businessName: "Test Church",
  });
  adapterStub.revoke.mockResolvedValue("REVOKED");
});

function seedConnection(status = "PENDING_APPROVAL") {
  state.connections.push({ id: "conn-1", organizationId: CLUB_A, provider: "SQUARE", status, businessName: "Test Church", createdAt: NOW, approvedAt: null, pausedAt: null, disconnectedAt: null, sealedAccessToken: null, sealedRefreshToken: null });
}

const clubMatrix: [keyof typeof people, number][] = [
  ["director", 200],
  ["deputy", 200],
  ["registrar", 403],
  ["reporter", 403],
  ["otherDirector", 404],
  ["areaCoordinator", 404],
  ["signedOut", 401],
];

describe("connecting (club side)", () => {
  it.each(clubMatrix)("%s gets %i", async (who, status) => {
    signInAs(who);
    const response = await connectRoute(post(), params(CLUB_A));
    expect(response.status).toBe(status);
    if (status === 200) {
      const body = await response.json() as { redirectUrl: string };
      expect(body.redirectUrl).toMatch(/^https:\/\/square\.test\/oauth2\/authorize\?state=/);
      expect(state.states).toHaveLength(1);
    } else {
      expect(state.states).toHaveLength(0);
    }
  });

  it("gives conference staff without an act-as the signed-out answer, and a staff user acting as the director the director's", async () => {
    state.staffUser = { id: "user-staff", globalRole: "SYSTEM_ADMIN" };
    expect((await connectRoute(post(), params(CLUB_A))).status).toBe(401);
    state.actingAs = { role: "CLUB_DIRECTOR", organizationId: CLUB_A, userId: "user-staff", staffSessionId: "s", actAsId: "act-1", viaClubsAdministrator: true };
    expect((await connectRoute(post(), params(CLUB_A))).status).toBe(200);
    expect(state.states[0]).toMatchObject({ userId: "user-staff", accountId: null });
    // An act-as for one club says nothing about another.
    expect((await connectRoute(post(), params(CLUB_B))).status).toBe(401);
  });

  it("answers 404, like another club, when the club has not turned Card payments on", async () => {
    state.features.clear();
    signInAs("director");
    const response = await connectRoute(post(), params(CLUB_A));
    expect(response.status).toBe(404);
    expect(state.states).toHaveLength(0);
  });
});

describe("disconnecting (club side)", () => {
  it.each(clubMatrix)("%s gets %i", async (who, status) => {
    seedConnection("APPROVED");
    signInAs(who);
    const response = await disconnectRoute(post(), params(CLUB_A));
    expect(response.status).toBe(status);
    expect(state.connections[0]!.status).toBe(status === 200 ? "DISCONNECTED" : "APPROVED");
    if (status === 200) expect(JSON.stringify(await response.json())).not.toMatch(/sealed|token/i);
  });

  it("still works after the club switches the feature off, so a director can always take the connection back", async () => {
    seedConnection("APPROVED");
    state.features.clear();
    signInAs("director");
    expect((await disconnectRoute(post(), params(CLUB_A))).status).toBe(200);
  });

  it("says plainly when there is nothing to disconnect", async () => {
    signInAs("director");
    expect((await disconnectRoute(post(), params(CLUB_A))).status).toBe(404);
  });
});

describe("the conference's approve, pause, resume and disconnect", () => {
  it("lets a system administrator and an active Clubs Administrator, and nobody else", async () => {
    seedConnection();
    // Signed out, and every club role: no staff session at all.
    expect((await staffRoute(post({ action: "approve" }), staffParams("conn-1"))).status).toBe(401);
    for (const who of ["director", "deputy", "registrar", "areaCoordinator", "otherDirector"] as const) {
      signInAs(who);
      expect((await staffRoute(post({ action: "approve" }), staffParams("conn-1"))).status).toBe(401);
    }
    // A staff user with neither role.
    state.staffUser = { id: "user-plain", globalRole: null };
    expect((await staffRoute(post({ action: "approve" }), staffParams("conn-1"))).status).toBe(403);
    expect(state.connections[0]!.status).toBe("PENDING_APPROVAL");

    state.staffUser = { id: "user-clubs", globalRole: null };
    state.clubsAdministrators.add("user-clubs");
    const approved = await staffRoute(post({ action: "approve" }), staffParams("conn-1"));
    expect(approved.status).toBe(200);
    expect(JSON.stringify(await approved.json())).not.toMatch(/sealed|token/i);

    state.staffUser = { id: "user-admin", globalRole: "SYSTEM_ADMIN" };
    expect((await staffRoute(post({ action: "pause" }), staffParams("conn-1"))).status).toBe(200);
    expect(state.connections[0]!.status).toBe("PAUSED");
    expect((await staffRoute(post({ action: "resume" }), staffParams("conn-1"))).status).toBe(200);
    expect((await staffRoute(post({ action: "disconnect" }), staffParams("conn-1"))).status).toBe(200);
    expect(state.connections[0]!.status).toBe("DISCONNECTED");
    expect(state.audit.map((entry) => entry.action)).toContain("CLUB_PAYMENT_APPROVE");
    expect(JSON.stringify(state.audit)).not.toMatch(/token/i);
  });

  it("refuses an unknown action, an extra field and a wrong starting status", async () => {
    seedConnection();
    state.staffUser = { id: "user-admin", globalRole: "SYSTEM_ADMIN" };
    expect((await staffRoute(post({ action: "refund" }), staffParams("conn-1"))).status).toBe(400);
    expect((await staffRoute(post({ action: "approve", status: "APPROVED" }), staffParams("conn-1"))).status).toBe(400);
    expect((await staffRoute(post({ action: "pause" }), staffParams("conn-1"))).status).toBe(409);
    expect((await staffRoute(post({ action: "approve" }), staffParams("missing"))).status).toBe(404);
  });
});

describe("the return from Square", () => {
  async function startAs(who: keyof typeof people) {
    signInAs(who);
    const body = await (await connectRoute(post(), params(CLUB_A))).json() as { redirectUrl: string };
    return new URL(body.redirectUrl).searchParams.get("state")!;
  }
  const callback = (query: string) => callbackRoute(new Request(`https://events.example.test/api/club-payments/square/callback?${query}`));
  const where = (response: Response) => response.headers.get("location");

  it("connects for the same signed-in person, then sends them to the club's page", async () => {
    const value = await startAs("director");
    const response = await callback(`code=one-time-code&state=${value}`);
    expect(response.status).toBe(303);
    expect(where(response)).toBe(`/account/clubs/${CLUB_A}/card-payments?result=connected`);
    expect(state.connections).toHaveLength(1);
    expect(state.connections[0]).toMatchObject({ status: "PENDING_APPROVAL" });
    // A replay is turned away.
    expect(where(await callback(`code=one-time-code&state=${value}`))).toBe("/account");
    expect(state.connections).toHaveLength(1);
  });

  it("does not connect for a different person, a signed-out visitor or a registrar", async () => {
    const value = await startAs("director");
    signInAs("deputy");
    expect(where(await callback(`code=c&state=${value}`))).toBe(`/account/clubs/${CLUB_A}/card-payments?result=expired`);
    expect(state.connections).toHaveLength(0);
    const second = await startAs("director");
    signInAs("signedOut");
    expect(where(await callback(`code=c&state=${second}`))).toBe(`/account/clubs/${CLUB_A}/card-payments`);
    signInAs("registrar");
    expect(where(await callback(`code=c&state=${second}`))).toBe(`/account/clubs/${CLUB_A}/card-payments`);
    expect(state.connections).toHaveLength(0);
    expect(adapterStub.completeConnection).not.toHaveBeenCalled();
  });

  it("says plainly when the person said no at Square, and ignores a state it never issued", async () => {
    const value = await startAs("director");
    expect(where(await callback(`error=access_denied&state=${value}`))).toBe(`/account/clubs/${CLUB_A}/card-payments?result=denied`);
    expect(where(await callback(`code=c&state=${value}`))).toBe("/account");
    expect(where(await callback("code=c&state=forged"))).toBe("/account");
    expect(where(await callback("code=c"))).toBe("/account");
    expect(state.connections).toHaveLength(0);
    const another = await startAs("director");
    expect(where(await callback(`error=server_error&state=${another}`))).toBe(`/account/clubs/${CLUB_A}/card-payments?result=failed`);
  });

  it("never puts the code or a token in the redirect", async () => {
    const value = await startAs("director");
    const response = await callback(`code=one-time-code-synthetic&state=${value}`);
    expect(where(response)).not.toMatch(/one-time-code|access-token|refresh-token/);
  });
});

describe("connecting a Stripe account (#2096)", () => {
  it.each(clubMatrix)("%s gets %i, the same as for Square", async (who, status) => {
    signInAs(who);
    const response = await connectRoute(post({ provider: "STRIPE" }), params(CLUB_A));
    expect(response.status).toBe(status);
    expect(state.states).toHaveLength(status === 200 ? 1 : 0);
    if (status === 200) expect(state.states[0]).toMatchObject({ provider: "STRIPE", organizationId: CLUB_A });
  });

  it("starts Square when no company is named, and starts PayPal when it is named, and refuses a company that is unknown", async () => {
    signInAs("director");
    expect((await connectRoute(post(), params(CLUB_A))).status).toBe(200);
    expect(state.states[0]).toMatchObject({ provider: "SQUARE" });
    expect((await connectRoute(post({ provider: "PAYPAL" }), params(CLUB_A))).status).toBe(200);
    expect(state.states[1]).toMatchObject({ provider: "PAYPAL" });
    expect((await connectRoute(post({ provider: "nope" }), params(CLUB_A))).status).toBe(400);
    expect((await connectRoute(post({ provider: 7 }), params(CLUB_A))).status).toBe(400);
    expect(state.states).toHaveLength(2);
  });

  it("only lets each company's own return complete its own state", async () => {
    signInAs("director");
    const stripeState = new URL(((await (await connectRoute(post({ provider: "STRIPE" }), params(CLUB_A))).json()) as { redirectUrl: string }).redirectUrl).searchParams.get("state")!;
    // The Square return turns a Stripe state away, and spends it.
    const wrong = await callbackRoute(new Request(`https://events.example.test/api/club-payments/square/callback?code=c&state=${stripeState}`));
    expect(wrong.headers.get("location")).toBe(`/account/clubs/${CLUB_A}/card-payments?result=expired`);
    expect(state.connections).toHaveLength(0);

    const second = new URL(((await (await connectRoute(post({ provider: "STRIPE" }), params(CLUB_A))).json()) as { redirectUrl: string }).redirectUrl).searchParams.get("state")!;
    const right = await stripeCallbackRoute(new Request(`https://events.example.test/api/club-payments/stripe/callback?code=c&state=${second}`));
    expect(right.headers.get("location")).toBe(`/account/clubs/${CLUB_A}/card-payments?result=connected`);
    expect(state.connections[0]).toMatchObject({ provider: "STRIPE", status: "PENDING_APPROVAL" });

    // A Square state is not good at the Stripe return either.
    state.connections.length = 0;
    const squareState = new URL(((await (await connectRoute(post(), params(CLUB_A))).json()) as { redirectUrl: string }).redirectUrl).searchParams.get("state")!;
    const crossed = await stripeCallbackRoute(new Request(`https://events.example.test/api/club-payments/stripe/callback?code=c&state=${squareState}`));
    expect(crossed.headers.get("location")).toBe(`/account/clubs/${CLUB_A}/card-payments?result=expired`);
    expect(state.connections).toHaveLength(0);
  });

  it("does not connect for a person who is not the one who started it, or a registrar", async () => {
    signInAs("director");
    const value = new URL(((await (await connectRoute(post({ provider: "STRIPE" }), params(CLUB_A))).json()) as { redirectUrl: string }).redirectUrl).searchParams.get("state")!;
    signInAs("registrar");
    const response = await stripeCallbackRoute(new Request(`https://events.example.test/api/club-payments/stripe/callback?code=c&state=${value}`));
    expect(response.headers.get("location")).toBe(`/account/clubs/${CLUB_A}/card-payments`);
    expect(state.connections).toHaveLength(0);
  });
});
