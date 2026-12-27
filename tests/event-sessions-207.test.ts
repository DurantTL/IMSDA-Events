import { beforeEach, describe, expect, it, vi } from "vitest";

// The shared test setup stubs the archived-event classifier out; this file checks the real one.
vi.unmock("@/modules/events/archived-read-only");

/** Session schedule (#207): the gate every route passes, the time rules and the CSV. The database rules are proven by `npm run test:event-sessions`. */
const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), findActiveMembership: vi.fn(), moduleOn: { value: true }, repository: {
  loadSchedule: vi.fn(), createSession: vi.fn(), updateSession: vi.fn(), setSessionCancelled: vi.fn(),
  createOccurrence: vi.fn(), updateOccurrence: vi.fn(), setOccurrenceCancelled: vi.fn(), recordScheduleExport: vi.fn(),
  loadRoster: vi.fn(), staffSignUp: vi.fn(), staffRemoveSignup: vi.fn(), setSignupOpen: vi.fn(), recordRosterExport: vi.fn(),
} }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => mocks.moduleOn.value }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/event-sessions/repository", async (importOriginal) => ({ ...await importOriginal<typeof import("@/modules/event-sessions/repository")>(), ...mocks.repository }));
vi.mock("@/modules/event-sessions/signups", () => mocks.repository);
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));

import { GET as getState, POST as addSession } from "@/app/api/events/[eventId]/sessions/route";
import { PATCH as editSession } from "@/app/api/events/[eventId]/sessions/[sessionId]/route";
import { PUT as sessionStatus } from "@/app/api/events/[eventId]/sessions/[sessionId]/status/route";
import { POST as addTime } from "@/app/api/events/[eventId]/sessions/[sessionId]/occurrences/route";
import { PATCH as editTime } from "@/app/api/events/[eventId]/sessions/[sessionId]/occurrences/[occurrenceId]/route";
import { PUT as timeStatus } from "@/app/api/events/[eventId]/sessions/[sessionId]/occurrences/[occurrenceId]/status/route";
import { GET as exportCsv } from "@/app/api/events/[eventId]/sessions/export/route";
import { PUT as signupSetting } from "@/app/api/events/[eventId]/sessions/signup-setting/route";
import { DELETE as removePerson, GET as getRoster, POST as addPerson } from "@/app/api/events/[eventId]/sessions/signups/[occurrenceId]/route";
import { GET as exportRoster } from "@/app/api/events/[eventId]/sessions/signups/[occurrenceId]/export/route";
import { defaultModuleKeys, eventModuleDefinition } from "@/modules/event-modules/catalog";
import { occurrenceTimeProblem, scheduleCsv, whenText, type ScheduleState } from "@/modules/event-sessions/domain";
import { EventSessionError } from "@/modules/event-sessions/repository";
import { archivedWriteTarget } from "@/modules/events/archived-read-only";

const zone = "America/Chicago";
const as = (role: string | null) => mocks.findActiveMembership.mockImplementation(async () => (role ? { eventId: "event-1", userId: "u1", role, status: "ACTIVE", permissions: [] } : null));
const context = { params: Promise.resolve({ eventId: "event-1", sessionId: "s1", occurrenceId: "o1" }) };
const get = () => new Request("https://events.imsda.test/x");
const send = (body: unknown, method = "POST", origin = "https://events.imsda.test") => new Request("https://events.imsda.test/x", { method, headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) });
const version = "2027-01-01T00:00:00.000Z";
const session = { title: "Workshop" };

const time = { startsAt: "2027-06-05T09:00", endsAt: "2027-06-05T10:00" };

const state: ScheduleState = {
  timeZone: zone,
  signupOpen: false,
  signupCounts: {},
  attendeeTypes: [{ id: "t1", label: "Adult", isActive: true }],
  sessions: [{ id: "s1", title: "=Workshop", instructions: "+bring", isVisible: false, cancelled: true, feeCents: 0, attendeeTypeIds: ["t1"], updatedAt: "2027-01-01T00:00:00.000Z" }],
  occurrences: [{ id: "o1", sessionId: "s1", ...time, locationText: "-Hall", leaderName: "@lead", capacity: null, cancelled: false, updatedAt: "2027-01-01T00:00:00.000Z" }],
};

const everyRoute = () => [
  getState(get(), context), exportCsv(get(), context), addSession(send(session), context), editSession(send({ ...session, updatedAt: version }, "PATCH"), context),
  sessionStatus(send({ cancelled: true }, "PUT"), context), addTime(send(time), context), editTime(send({ ...time, updatedAt: version }, "PATCH"), context),
  timeStatus(send({ cancelled: true }, "PUT"), context),
  getRoster(get(), context), exportRoster(get(), context),
  addPerson(send({ attendeeId: "a1" }), context), removePerson(send({ signupId: "x1" }, "DELETE"), context),
];
const changes = () => Object.entries(mocks.repository).filter(([name]) => !name.startsWith("load")).map(([, mock]) => mock);

beforeEach(() => {
  mocks.moduleOn.value = true;
  for (const mock of Object.values(mocks.repository)) mock.mockReset().mockResolvedValue({ id: "new" });
  mocks.repository.loadSchedule.mockResolvedValue(state);
  mocks.repository.loadRoster.mockResolvedValue({ title: "Workshop", when: "Saturday", entries: [] });
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", email: "u@example.org", displayName: "Staff Sample", globalRole: null } });
  as("REGISTRATION_MANAGER");
});

describe("session schedule permissions and module switch (#207)", () => {
  it("lets registration managers use every route", async () => {
    expect((await Promise.all(everyRoute())).every((response) => response.status < 300)).toBe(true);
  });

  it("refuses read-only, check-in, finance and signed-out callers on every route and changes nothing", async () => {
    for (const role of ["READ_ONLY_STAFF", "CHECK_IN_STAFF", "FINANCE_MANAGER", null]) {
      as(role);
      expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(12).fill(403));
    }
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(12).fill(401));
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("keeps opening sign-up to event configuration: a registration manager is refused", async () => {
    as("REGISTRATION_MANAGER");
    expect((await signupSetting(send({ open: true }, "PUT"), context)).status).toBe(403);
    expect(mocks.repository.setSignupOpen).not.toHaveBeenCalled();
    as("EVENT_ADMIN");
    expect((await signupSetting(send({ open: true }, "PUT"), context)).status).toBe(200);
    expect((await signupSetting(send({ open: true }, "PUT", "https://elsewhere.example"), context)).status).toBe(403);
    mocks.moduleOn.value = false;
    expect((await signupSetting(send({ open: true }, "PUT"), context)).status).toBe(409);
    expect(mocks.repository.setSignupOpen).toHaveBeenCalledTimes(1);
  });

  it("refuses every route while the module is off", async () => {
    mocks.moduleOn.value = false;
    expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(12).fill(409));
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("refuses bad input before any change", async () => {
    expect((await addSession(send({ title: " " }), context)).status).toBe(400);
    expect((await addTime(send({ ...time, capacity: 0 }), context)).status).toBe(400);
    expect((await addTime(send({ ...time, leaderUserId: "u1" }), context)).status).toBe(400);
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it.each([
    ["add a session", () => addSession(send(session, "POST", "https://elsewhere.example"), context)],
    ["edit a session", () => editSession(send({ ...session, updatedAt: version }, "PATCH", "https://elsewhere.example"), context)],
    ["cancel a session", () => sessionStatus(send({ cancelled: true }, "PUT", "https://elsewhere.example"), context)],
    ["add a time", () => addTime(send(time, "POST", "https://elsewhere.example"), context)],
    ["edit a time", () => editTime(send({ ...time, updatedAt: version }, "PATCH", "https://elsewhere.example"), context)],
    ["cancel a time", () => timeStatus(send({ cancelled: true }, "PUT", "https://elsewhere.example"), context)],
  ])("refuses a cross-origin request to %s", async (_name, call) => {
    expect((await call()).status).toBe(403);
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("lets only someone who may change prices set a session fee (#2428)", async () => {
    await addSession(send({ ...session, feeCents: 500 }), context);
    expect(mocks.repository.createSession).toHaveBeenLastCalledWith("event-1", expect.objectContaining({ feeCents: 500 }), "u1", true);
    // Registration management granted on its own, without the form permission that changes event prices.
    mocks.findActiveMembership.mockImplementation(async () => ({ eventId: "event-1", userId: "u1", role: "READ_ONLY_STAFF", status: "ACTIVE", permissions: ["MANAGE_REGISTRATION"] }));
    await addSession(send({ ...session, feeCents: 500 }), context);
    expect(mocks.repository.createSession).toHaveBeenLastCalledWith("event-1", expect.anything(), "u1", false);
    await editSession(send({ ...session, feeCents: 0, updatedAt: version }, "PATCH"), context);
    expect(mocks.repository.updateSession).toHaveBeenLastCalledWith("event-1", "s1", expect.anything(), "u1", false);
    mocks.repository.createSession.mockRejectedValue(new EventSessionError("FEE_NOT_ALLOWED", "No."));
    expect((await addSession(send({ ...session, feeCents: 500 }), context)).status).toBe(403);
  });

  it("answers 409 to an edit made from an old version, and requires the version", async () => {
    const stale = new EventSessionError("STALE", "This changed since you opened it. Reload and try again.");
    mocks.repository.updateSession.mockRejectedValue(stale);
    mocks.repository.updateOccurrence.mockRejectedValue(stale);
    for (const response of [await editSession(send({ ...session, updatedAt: version }, "PATCH"), context), await editTime(send({ ...time, updatedAt: version }, "PATCH"), context)]) {
      expect(response.status).toBe(409);
      expect((await response.json() as { message: string }).message).toBe("This changed since you opened it. Reload and try again.");
    }
    expect((await editSession(send(session, "PATCH"), context)).status).toBe(400);
    expect((await editTime(send(time, "PATCH"), context)).status).toBe(400);
  });

  it("is off for new events and every write is covered by the archived-event guard", () => {
    expect(eventModuleDefinition("event-sessions").offByDefault).toBe(true);
    expect(defaultModuleKeys("CLUB")).not.toContain("event-sessions");
    expect(defaultModuleKeys("GENERAL")).not.toContain("event-sessions");
    for (const [method, path] of [["POST", ""], ["PATCH", "/s"], ["PUT", "/s/status"], ["POST", "/s/occurrences"], ["PATCH", "/s/occurrences/o"], ["PUT", "/s/occurrences/o/status"], ["PUT", "/signup-setting"], ["POST", "/signups/o"], ["DELETE", "/signups/o"]]) {
      expect(archivedWriteTarget(method!, `/api/events/e1/sessions${path}`)).toEqual({ kind: "event", eventId: "e1" });
    }
  });
});

describe("session times and download (#207)", () => {
  it("refuses times that don't happen and ends that aren't after the start", () => {
    // Clocks go forward at 2:00 on March 14, 2027 in Chicago.
    expect(occurrenceTimeProblem("2027-03-14T02:30", "2027-03-14T03:30", zone)?.field).toBe("startsAt");
    expect(occurrenceTimeProblem("2027-03-14T01:30", "2027-03-14T02:15", zone)?.field).toBe("endsAt");
    expect(occurrenceTimeProblem("2027-02-30T09:00", "2027-02-30T10:00", zone)?.field).toBe("startsAt");
    expect(occurrenceTimeProblem(time.startsAt, time.startsAt, zone)?.field).toBe("endsAt");
    expect(occurrenceTimeProblem("2027-03-14T01:30", "2027-03-14T03:00", zone)).toBeNull();
    // The repeated autumn hour (November 7, 2027) is accepted.
    expect(occurrenceTimeProblem("2027-11-07T01:00", "2027-11-07T01:30", zone)).toBeNull();
  });

  it("labels times with the event's zone on each side of a daylight-saving change", () => {
    expect(whenText(time, zone)).toContain("9:00 AM – 10:00 AM CDT");
    expect(whenText({ startsAt: "2027-01-05T09:00", endsAt: "2027-01-05T10:00" }, zone)).toContain("CST");
    expect(whenText(time, "America/Denver")).toContain("MDT");
  });

  it("downloads a CSV with formula cells neutralized and audits the download", async () => {
    const response = await exportCsv(get(), context);
    const body = await response.text();
    expect(response.headers.get("Content-Disposition")).toContain("event-1-session-schedule-");
    for (const cell of ["'=Workshop", "'+bring", "'-Hall", "'@lead"]) expect(body).toContain(`"${cell}"`);
    expect(body).toContain('"Cancelled"');
    expect(mocks.repository.recordScheduleExport).toHaveBeenCalledWith("event-1", 1, "u1");
    expect(scheduleCsv({ ...state, occurrences: [] }).split("\r\n")[0]).toContain("Time zone");
  });
});
