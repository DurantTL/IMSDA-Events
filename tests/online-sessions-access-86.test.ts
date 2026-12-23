import { beforeEach, describe, expect, it, vi } from "vitest";
import { eventRow, LINKS, NOW, project, SECRET_MARKS, sessionRow } from "./helpers/online-sessions-fixture";

/** Online sessions (#86): who may open a join or recording link, and that every staff route checks CONFIGURE_EVENT. */

const mocks = vi.hoisted(() => ({
  event: {} as Record<string, unknown>,
  sessions: [] as Record<string, unknown>[],
  moduleOn: true,
  status: "SUBMITTED",
  tokenAccess: vi.fn(),
  ownedRegistration: vi.fn(),
  attendee: vi.fn(),
  secondStep: vi.fn(),
  rateLimit: vi.fn(),
  requirePermission: vi.fn(),
  audit: vi.fn(),
  logError: vi.fn(),
}));

vi.mock("server-only", () => ({}));
// The real archived-event rule, not the suite's pass-through.
vi.unmock("@/modules/events/archived-read-only");
vi.mock("@/lib/env", () => ({ getServerEnv: () => ({ SECRET_ENCRYPTION_KEY: "a-synthetic-key-for-online-session-tests-only", APP_BASE_URL: "https://events.example.test" }) }));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/lib/logger", async (original) => ({ ...(await original<Record<string, unknown>>()), logError: mocks.logError }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.audit }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => mocks.moduleOn }));
vi.mock("@/modules/public-access/repository", () => ({ authorizeRegistrationAccessToken: mocks.tokenAccess }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({ authorizeAttendeeRegistration: mocks.ownedRegistration }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.attendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: mocks.secondStep }));
vi.mock("@/modules/rate-limit/service", async (original) => ({ ...(await original<Record<string, unknown>>()), checkPublicManageRateLimit: mocks.rateLimit }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: async () => ({ user: { id: "u1" } }) }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: vi.fn() }));
vi.mock("@/modules/access/authorization", async (original) => ({ ...(await original<Record<string, unknown>>()), requirePermission: mocks.requirePermission }));
vi.mock("@/lib/prisma", () => {
  const find = (where: { id?: string; eventId?: string }) => mocks.sessions.find((row) => row.id === where.id && row.eventId === where.eventId) ?? null;
  const client = {
    event: { findUnique: async ({ select }: { select: Record<string, unknown> }) => project(mocks.event, select) },
    registration: { findUnique: async () => ({ status: mocks.status }) },
    onlineEventSettings: { findUnique: async () => null, upsert: async () => ({}) },
    onlineSession: {
      findFirst: async ({ where, select }: { where: { id: string; eventId: string }; select: Record<string, unknown> }) => project(find(where), select),
      findMany: async ({ select }: { select: Record<string, unknown> }) => mocks.sessions.map((row) => project(row, select)),
      create: async () => ({ id: "session-new" }),
      update: async () => ({}),
      deleteMany: async () => ({ count: 1 }),
    },
    $queryRaw: async () => [],
    $transaction: async (run: (tx: unknown) => unknown) => run(client),
  };
  return { getPrisma: () => client };
});

import { POST as joinByAccount } from "@/app/api/attendee/registrations/[registrationId]/online-sessions/[sessionId]/route";
import { POST as joinByToken } from "@/app/api/public/manage/[token]/online-sessions/[sessionId]/route";
import { GET as listSessions, POST as createSession } from "@/app/api/events/[eventId]/online-sessions/route";
import { PUT as saveSettings } from "@/app/api/events/[eventId]/online-sessions/settings/route";
import { DELETE as deleteSession, PATCH as patchSession } from "@/app/api/events/[eventId]/online-sessions/[sessionId]/route";
import { POST as showLink } from "@/app/api/events/[eventId]/online-sessions/[sessionId]/link/route";
import { AccessDeniedError } from "@/modules/access/authorization";
import { openLinkByManageToken, openLinkForAttendee } from "@/modules/online-sessions/access";
import { sealedLinkColumns } from "@/modules/online-sessions/links";
import { publicManageBudgets } from "@/modules/rate-limit/service";
import { archivedWriteTarget } from "@/modules/events/archived-read-only";
import { classifyPausableArea } from "@/modules/system-admin/area-pause-model";

const sealed = () => ({
  join: sealedLinkColumns("join", LINKS.join).sealedJoinUrl as string,
  host: sealedLinkColumns("host", LINKS.host).sealedHostUrl as string,
  recording: sealedLinkColumns("recording", LINKS.recording).sealedRecordingUrl as string,
});
const request = (body: unknown, origin = "https://events.example.test", method = "POST") => new Request("https://events.example.test/api/x", {
  method, headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
});
const attendeeContext = { params: Promise.resolve({ registrationId: "reg-1", sessionId: "session-1" }) };
const tokenContext = { params: Promise.resolve({ token: "synthetic-token", sessionId: "session-1" }) };
const staffContext = { params: Promise.resolve({ eventId: "event-1", sessionId: "session-1" }) };

const paths = {
  token: (kind: "join" | "recording", now = NOW) => openLinkByManageToken("synthetic-token", "session-1", kind, now),
  account: (kind: "join" | "recording", now = NOW) => openLinkForAttendee("holder@example.test", "reg-1", "session-1", kind, now),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  mocks.event = eventRow();
  mocks.sessions = [sessionRow(sealed())];
  mocks.moduleOn = true;
  mocks.status = "SUBMITTED";
  mocks.tokenAccess.mockImplementation(async () => ({ eventId: "event-1", registrationId: "reg-1", registrationStatus: mocks.status }));
  mocks.ownedRegistration.mockResolvedValue({ eventId: "event-1", registrationId: "reg-1" });
  mocks.attendee.mockResolvedValue({ account: { verifiedEmail: "holder@example.test" }, via: "attendee" });
  mocks.secondStep.mockResolvedValue(false);
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.requirePermission.mockResolvedValue({ user: { id: "u1" } });
});

describe.each(Object.entries(paths))("the %s path", (_name, open) => {
  it("opens the join link for Submitted and Confirmed, and no other status", async () => {
    for (const status of ["SUBMITTED", "CONFIRMED"]) {
      mocks.status = status;
      expect(await open("join")).toEqual({ kind: "ok", url: LINKS.join });
    }
    for (const status of ["DRAFT", "WAITLISTED", "CANCELLED", "PENDING_PAYMENT"]) {
      mocks.status = status;
      expect((await open("join")).kind, status).toBe("unavailable");
    }
  });

  it("gives the same unavailable answer for every other refusal", async () => {
    const cases: Array<[string, () => void]> = [
      ["module off", () => { mocks.moduleOn = false; }],
      ["unpublished", () => { mocks.event = eventRow({ isPublished: false }); }],
      ["archived", () => { mocks.event = eventRow({ archivedAt: new Date() }); }],
      ["another event's session", () => { mocks.sessions = [sessionRow(sealed(), { eventId: "event-2" })]; }],
      ["no link saved", () => { mocks.sessions = [sessionRow({})]; }],
      ["not the holder", () => { mocks.tokenAccess.mockResolvedValue(null); mocks.ownedRegistration.mockResolvedValue(null); }],
    ];
    for (const [name, arrange] of cases) {
      mocks.event = eventRow();
      mocks.sessions = [sessionRow(sealed())];
      mocks.moduleOn = true;
      mocks.tokenAccess.mockImplementation(async () => ({ eventId: "event-1", registrationId: "reg-1", registrationStatus: "SUBMITTED" }));
      mocks.ownedRegistration.mockResolvedValue({ eventId: "event-1", registrationId: "reg-1" });
      arrange();
      expect(await open("join"), name).toEqual({ kind: "unavailable" });
    }
  });

  it("says when it is not open yet or has ended, only to the holder", async () => {
    expect(await open("join", new Date(NOW.getTime() - 3 * 3_600_000))).toEqual({ kind: "not-open", message: "The session opens at 11:00 AM CST." });
    expect((await open("join", new Date(NOW.getTime() + 2 * 3_600_000))).kind).toBe("not-open");
    expect((await open("recording")).kind).toBe("not-open");
    expect(await open("recording", new Date(NOW.getTime() + 2 * 3_600_000))).toEqual({ kind: "ok", url: LINKS.recording });
    expect((await open("recording", new Date("2027-03-20T12:00:00Z")))).toEqual({ kind: "not-open", message: "The recording was available until March 10." });
  });

  it("never serves a recording on a youth event", async () => {
    mocks.event = eventRow({ audience: "CLUB" });
    expect((await open("recording", new Date(NOW.getTime() + 2 * 3_600_000))).kind).toBe("unavailable");
  });
});

describe("attendee routes", () => {
  it("returns only the asked-for link, never the host link, uncached and without a referrer", async () => {
    for (const response of [await joinByToken(request({ kind: "join" }), tokenContext), await joinByAccount(request({ kind: "join" }), attendeeContext)]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
      expect(response.headers.get("cache-control")).toContain("private");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      const body = await response.text();
      expect(body).toContain("JOINSECRET");
      expect(body).not.toContain("HOSTSECRET");
    }
  });

  it("cannot be asked for the host link", async () => {
    for (const response of [await joinByToken(request({ kind: "host" }), tokenContext), await joinByAccount(request({ kind: "host" }), attendeeContext)]) {
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain("HOSTSECRET");
    }
  });

  it("refuses a signed-out visitor, staff acting as the attendee, and a pending second step", async () => {
    mocks.attendee.mockResolvedValue({ account: null, via: null });
    expect((await joinByAccount(request({ kind: "join" }), attendeeContext)).status).toBe(401);
    mocks.attendee.mockResolvedValue({ account: { verifiedEmail: "holder@example.test" }, via: "staff" });
    expect((await joinByAccount(request({ kind: "join" }), attendeeContext)).status).toBe(403);
    mocks.attendee.mockResolvedValue({ account: { verifiedEmail: "holder@example.test" }, via: "attendee" });
    mocks.secondStep.mockResolvedValue(true);
    expect((await joinByAccount(request({ kind: "join" }), attendeeContext)).status).toBe(403);
    expect(mocks.ownedRegistration).not.toHaveBeenCalled();
  });

  it("refuses another site's request and a crowd over the join budget", async () => {
    expect((await joinByToken(request({ kind: "join" }, "https://elsewhere.example.test"), tokenContext)).status).toBe(403);
    expect((await joinByAccount(request({ kind: "join" }, "https://elsewhere.example.test"), attendeeContext)).status).toBe(403);
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    const limited = await joinByToken(request({ kind: "join" }), tokenContext);
    expect(limited.status).toBe(429);
    expect(mocks.tokenAccess).not.toHaveBeenCalled();
    expect(mocks.rateLimit).toHaveBeenCalledWith(expect.anything(), "synthetic-token", "join");
    expect(publicManageBudgets.join).toEqual(publicManageBudgets.pass);
  });

  it("says temporarily unavailable, without any detail, when a saved link cannot be opened", async () => {
    mocks.sessions = [sessionRow({ join: "d1.1.aaaa.bbbb.cccc" })];
    const response = await joinByToken(request({ kind: "join" }), tokenContext);
    expect(response.status).toBe(503);
    const logged = JSON.stringify(mocks.logError.mock.calls.map(([message, error]) => [message, (error as Error).message]));
    for (const mark of SECRET_MARKS) expect(logged + (await response.clone().text())).not.toContain(mark);
  });

  it("keeps working while registration changes are paused, since opening a link changes nothing", () => {
    expect(classifyPausableArea("POST", "/api/public/manage/abc/online-sessions/s1")).toBeNull();
    expect(classifyPausableArea("POST", "/api/attendee/registrations/r1/online-sessions/s1")).toBeNull();
  });
});

describe("staff routes", () => {
  const calls = () => [
    listSessions(new Request("https://events.example.test/x"), staffContext),
    createSession(request({ title: "A", startsAt: "2027-03-02T12:00", endsAt: "2027-03-02T13:00" }), staffContext),
    saveSettings(request({ format: "ONLINE", fallbackInstructions: null }, undefined, "PUT"), staffContext),
    patchSession(request({ title: "B" }, undefined, "PATCH"), staffContext),
    deleteSession(request({}, undefined, "DELETE"), staffContext),
    showLink(request({ kind: "host" }), staffContext),
  ];

  it("requires CONFIGURE_EVENT on every route", async () => {
    mocks.requirePermission.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    for (const response of await Promise.all(calls())) expect(response.status).toBe(403);
    expect(mocks.requirePermission.mock.calls.map((call) => call[2])).toEqual(Array(6).fill("CONFIGURE_EVENT"));
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("refuses every route while the module is off", async () => {
    mocks.moduleOn = false;
    for (const response of await Promise.all(calls())) expect(response.status).toBe(409);
  });

  it("refuses another site's writes", async () => {
    const elsewhere = "https://elsewhere.example.test";
    for (const response of await Promise.all([
      createSession(request({}, elsewhere), staffContext),
      saveSettings(request({}, elsewhere, "PUT"), staffContext),
      patchSession(request({}, elsewhere, "PATCH"), staffContext),
      deleteSession(request({}, elsewhere, "DELETE"), staffContext),
      showLink(request({ kind: "join" }, elsewhere), staffContext),
    ])) expect(response.status).toBe(403);
  });

  it("answers uncached, with a link only from Show link, and audits showing it", async () => {
    for (const response of await Promise.all(calls())) {
      expect(response.status).toBeLessThan(300);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = await response.text();
      if (body.includes('"url"')) expect(body).toContain("HOSTSECRET");
      else for (const mark of SECRET_MARKS) expect(body).not.toContain(mark);
    }
    expect(mocks.audit.mock.calls.map(([entry]) => entry.action)).toContain("ONLINE_SESSION_LINK_VIEWED");
  });

  it("will not show a link of another event's session", async () => {
    mocks.sessions = [sessionRow(sealed(), { eventId: "event-2" })];
    expect((await showLink(request({ kind: "join" }), staffContext)).status).toBe(404);
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it("still shows a saved link on an archived event, but changes nothing there", () => {
    expect(archivedWriteTarget("POST", "/api/events/e1/online-sessions/s1/link")).toBeNull();
    expect(archivedWriteTarget("POST", "/api/events/e1/online-sessions")).toEqual({ kind: "event", eventId: "e1" });
  });
});
