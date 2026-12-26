import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  event: { findUnique: vi.fn(), findFirst: vi.fn() },
  honorInstructorClass: { findFirst: vi.fn() },
  honorInstructor: { findFirst: vi.fn() },
  memberTransferRegistrationMove: { findUnique: vi.fn() },
}));
const access = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  peekRegistrationAccessEventId: vi.fn(),
  getCurrentAttendee: vi.fn(),
  attendeeSignInStepPending: vi.fn(),
  authorizeAttendeeRegistration: vi.fn(),
  getRosterAccessState: vi.fn(),
  clubMayUseEvent: vi.fn(),
  requireStaffRegistrationMoveAccess: vi.fn(),
  resolveStation: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.unmock("@/modules/events/archived-read-only");
vi.mock("@/lib/prisma", () => ({ getPrisma: () => db }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: access.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: access.findActiveMembership }));
vi.mock("@/modules/public-access/repository", () => ({ peekRegistrationAccessEventId: access.peekRegistrationAccessEventId }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: access.getCurrentAttendee }));
vi.mock("@/modules/attendee-accounts/portal-second-step", () => ({ attendeeSignInStepPending: access.attendeeSignInStepPending }));
vi.mock("@/modules/attendee-accounts/registrations-repository", () => ({ authorizeAttendeeRegistration: access.authorizeAttendeeRegistration }));
vi.mock("@/modules/club-rosters/access", () => ({ getRosterAccessState: access.getRosterAccessState }));
vi.mock("@/modules/club-registrations/event-gate", () => ({
  clubMayUseEvent: access.clubMayUseEvent,
  CLUB_EVENT_GATE: { isPublished: true, archivedAt: null, audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE" },
}));
vi.mock("@/modules/club-transfers/access", () => ({ requireStaffRegistrationMoveAccess: access.requireStaffRegistrationMoveAccess }));
vi.mock("@/modules/checkin-stations/repository", () => ({ resolveStation: access.resolveStation }));

import { withRequestContext } from "@/lib/request-context";
import { AccessDeniedError } from "@/modules/access/authorization";
import { stationPostHandler } from "@/modules/checkin-stations/http";
import {
  EVENT_ARCHIVED_READ_ONLY_MESSAGE,
  EVENT_ARCHIVED_SELF_SERVICE_MESSAGE,
  EVENT_ARCHIVED_STATION_MESSAGE,
  archivedWriteTarget,
} from "@/modules/events/archived-read-only";

const archived = { archivedAt: new Date("2026-10-01T00:00:00Z"), isBillingContainer: false };
const account = { account: { id: "a1", verifiedEmail: "sample@example.test" }, via: "attendee" };

beforeEach(() => {
  vi.clearAllMocks();
  db.event.findUnique.mockResolvedValue(archived);
  access.getCurrentSession.mockResolvedValue({ user: { id: "u1", globalRole: "SYSTEM_ADMIN" } });
  access.peekRegistrationAccessEventId.mockResolvedValue("e1");
  access.getCurrentAttendee.mockResolvedValue(account);
  access.attendeeSignInStepPending.mockResolvedValue(false);
  access.authorizeAttendeeRegistration.mockResolvedValue({ eventId: "e1", registrationId: "r1" });
  access.getRosterAccessState.mockResolvedValue({ state: "OPEN", capabilities: { registerForEvents: true } });
  db.event.findFirst.mockResolvedValue({ id: "e1" });
  access.clubMayUseEvent.mockResolvedValue(true);
  access.requireStaffRegistrationMoveAccess.mockResolvedValue({ userId: "u1" });
  db.honorInstructorClass.findFirst.mockResolvedValue({ offering: { eventId: "e1" } });
  db.honorInstructor.findFirst.mockResolvedValue({ eventId: "e1" });
  db.memberTransferRegistrationMove.findUnique.mockResolvedValue({ eventId: "e1" });
});

const handler = vi.fn(async () => Response.json({ ok: true }));
const call = (method: string, pathname: string) =>
  withRequestContext(handler)(new Request(`https://events.imsda.test${pathname}`, { method }));

const selfService: Array<[string, string, () => void]> = [
  ["PATCH", "/api/public/manage/t0k3n", () => access.peekRegistrationAccessEventId.mockResolvedValue(null)],
  ["POST", "/api/public/manage/t0k3n/payment", () => access.peekRegistrationAccessEventId.mockResolvedValue(null)],
  ["PUT", "/api/attendee/registrations/r1/answers", () => access.authorizeAttendeeRegistration.mockResolvedValue(null)],
  ["POST", "/api/attendee/clubs/o1/events/e1/registration", () => access.getRosterAccessState.mockResolvedValue({ state: "SIGN_IN" })],
  ["DELETE", "/api/attendee/clubs/o1/events/e1/classes/waitlist/w1", () => access.clubMayUseEvent.mockResolvedValue(false)],
  ["POST", "/api/attendee/honor-instructor/classes/c1/marks", () => db.honorInstructorClass.findFirst.mockResolvedValue(null)],
  ["POST", "/api/attendee/honor-instructor/invites/i1/accept", () => db.honorInstructor.findFirst.mockResolvedValue(null)],
  ["PUT", "/api/attendee/honor-instructor/preferences/i1", () => access.getCurrentAttendee.mockResolvedValue({ account: null })],
];

describe("self-service writes on an archived event (#159)", () => {
  it.each(selfService)("%s %s is refused as view-only", async (method, pathname) => {
    const response = await call(method, pathname);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "EVENT_ARCHIVED", message: EVENT_ARCHIVED_SELF_SERVICE_MESSAGE });
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(selfService)("%s %s goes to the route for someone without that access", async (method, pathname, deny) => {
    deny();
    expect((await call(method, pathname)).status).toBe(200);
    expect(db.event.findUnique).not.toHaveBeenCalled();
  });

  it.each(selfService)("%s %s goes through when the event is not archived", async (method, pathname) => {
    db.event.findUnique.mockResolvedValue({ archivedAt: null, isBillingContainer: false });
    expect((await call(method, pathname)).status).toBe(200);
  });

  it.each([
    ["a role that may not register", () => access.getRosterAccessState.mockResolvedValue({ state: "OPEN", capabilities: { registerForEvents: false } })],
    ["an event the club has no part in", () => db.event.findFirst.mockResolvedValue(null)],
  ])("gives %s the route's own answer for a club event", async (_name, deny) => {
    deny();
    expect((await call("POST", "/api/attendee/clubs/o1/events/e1/registration")).status).toBe(200);
  });

  it("looks up only published club events or ones the club is registered for", async () => {
    await call("POST", "/api/attendee/clubs/o1/events/e1/registration");
    expect(db.event.findFirst).toHaveBeenCalledWith({
      where: {
        id: "e1",
        OR: [
          { isPublished: true, audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE" },
          { clubRegistrations: { some: { organizationId: "o1" } } },
        ],
      },
      select: { id: true },
    });
  });

  it("lets the private link be read", async () => {
    expect((await call("GET", "/api/public/manage/t0k3n")).status).toBe(200);
    expect(db.event.findUnique).not.toHaveBeenCalled();
  });

  it("never classifies a payment provider webhook, so money that moved is recorded", () => {
    for (const name of ["square", "square-club", "stripe-club", "paypal-club"]) {
      expect(archivedWriteTarget("POST", `/api/webhooks/${name}`)).toBeNull();
    }
  });
});

describe("staff writes outside /api/events (#159)", () => {
  it.each([
    ["PATCH", "/api/admin/calendar/events/e1"],
    ["POST", "/api/admin/calendar/events/e1/date-change"],
    ["POST", "/api/admin/club-transfers/registration-moves/m1/approve"],
  ])("%s %s is refused", async (method, pathname) => {
    const response = await call(method, pathname);
    expect(response.status).toBe(409);
    expect((await response.json()).message).toBe(EVENT_ARCHIVED_READ_ONLY_MESSAGE);
  });

  it("gives a caller who may not approve moves the route's own answer", async () => {
    access.requireStaffRegistrationMoveAccess.mockRejectedValue(new AccessDeniedError("No.", 403, "PERMISSION_DENIED"));
    expect((await call("POST", "/api/admin/club-transfers/registration-moves/m1/approve")).status).toBe(200);
    expect(db.memberTransferRegistrationMove.findUnique).not.toHaveBeenCalled();
  });
});

describe("check-in station writes (#159)", () => {
  const station = (eventReadOnly: boolean) => ({
    station: { id: "s1", eventId: "e1" },
    eventReadOnly,
    capabilities: { canCheckIn: true, canRecordPayments: true },
  });
  const run = vi.fn(async () => ({ ok: true }));
  const post = (allowedWhenArchived?: boolean) =>
    stationPostHandler({ allowedWhenArchived }, run)(new Request("https://events.imsda.test/api/check-in-station/x", { method: "POST", headers: { origin: "https://events.imsda.test" } }));

  it("refuses a write and allows a lookup", async () => {
    access.resolveStation.mockResolvedValue(station(true));
    const refused = await post();
    expect(refused.status).toBe(409);
    expect((await refused.json()).message).toBe(EVENT_ARCHIVED_STATION_MESSAGE);
    expect(run).not.toHaveBeenCalled();
    expect((await post(true)).status).toBe(200);
  });

  it("writes as usual when the event is not archived", async () => {
    access.resolveStation.mockResolvedValue(station(false));
    expect((await post()).status).toBe(200);
  });

  it("allows only the lookups, the poll and stopping", () => {
    const root = "app/api/check-in-station";
    const allowed = readdirSync(root)
      .filter((name) => readFileSync(path.join(root, name, "route.ts"), "utf8").includes("allowedWhenArchived: true"))
      .sort();
    expect(allowed).toEqual(["gate-lookup", "gate-status", "lookup", "square-unmatched", "stop"]);
  });
});

/**
 * Every write route that can reach an event must be refused for an archived event by the shared check, or be listed here
 * with why not. "Own gate" routes load their event with `archivedAt: null` (or an equivalent) themselves.
 */
const NOT_CHECKED_CENTRALLY: Record<string, string> = {
  "admin/club-transfers/registration-moves/[moveId]/skip": "closes a pending to-do; no registration changes",
  "attendee/clubs/[organizationId]/team/invites/[inviteId]": "club team invite, not an event",
  "attendee/clubs/[organizationId]/team/invites/[inviteId]/resend": "club team invite, not an event",
  "admin/club-forms/deletion-requests/[requestId]/approve": "club form record, not an event record",
  "admin/club-forms/deletion-requests/[requestId]/decline": "club form record, not an event record",
  "admin/module-requests/[requestId]/decision": "approving is refused where the request is decided; declining stays",
  "attendee/clubs/[organizationId]/forms/deletion-requests/[requestId]/cancel": "club form record, not an event record",
  "attendee/booth-leads": "refused in the exhibitor repository",
  "attendee/booth-shares": "sharing is refused in the exhibitor repository; taking your own card back always works",
  "attendee/networking/meetings": "refused in the networking repository",
  "attendee/networking/profile": "refused in the networking repository; leaving always works",
  "attendee/networking/safety": "refused in the networking repository; reporting always works",
  "events/[eventId]/online-sessions/[sessionId]/link": "reads only",
  "events/[eventId]/archive": "the archive action",
  "events/[eventId]/unarchive": "must always work",
  "events/[eventId]/attendee-passes/resolve": "reads only",
  "events/[eventId]/form-uploads/[uploadId]/access": "reads only: opens an uploaded file",
  "events/[eventId]/photos": "take down and reject stay available; the handler refuses approve and dismiss",
  "events/[eventId]/registrations/[registrationId]/acknowledgments/[evidenceId]/withdraw": "a withdrawal is always recorded",
  "public/manage/[token]/photo-permission": "a Yes can be taken back; the consent code refuses a new Yes",
  "events/[eventId]/cancellation-policy/preview": "reads only",
  "events/[eventId]/club-reports/columns": "report; the handler refuses saving a layout",
  "events/[eventId]/content/html-preview": "reads only",
  "events/[eventId]/forms/[formId]/field-answer-counts": "reads only",
  "events/[eventId]/general-link/teams/[submissionId]/similar-clubs": "reads only",
  "v1/events/[eventId]/check-ins": "own gate (external API)",
  "attendee/events/[eventId]/community": "own gate",
  "attendee/events/[eventId]/photo-permission": "a Yes can be taken back; the consent code refuses a new Yes",
  "attendee/events/[eventId]/photos": "own gate",
  "attendee/events/[eventId]/photos/[photoId]": "an uploader deleting their own photo always works",
  "attendee/events/[eventId]/photos/[photoId]/takedown": "own gate",
  "public/parent-signups/[token]": "own gate",
  "public/parent-signups/invite/[token]": "own gate",
  "public/parent-signups/status/[token]": "refused where the change is made; the page stays view-only",
  "public/quiz/[token]": "club quiz attempt, not an event record",
  "public/course/[token]": "training course link, not an event record",
  "attendee/area-coordinator-invites/[inviteId]/accept": "no event",
  "attendee/club-invites/[inviteId]/accept": "no event",
  "public/events/[eventSlug]/day-passes": "own gate",
  "public/events/[eventSlug]/forms/[formSlug]/promo-code": "own gate",
  "public/events/[eventSlug]/forms/[formSlug]/registrations": "own gate",
  "public/events/[eventSlug]/general-registrations": "own gate",
  "public/events/[eventSlug]/group-registrations": "own gate",
  "public/staff-invitations/[token]": "own gate",
  "public/information-forms": "own gate",
  "public/club-applications": "no event",
  "public/club-autopay/[token]": "club money, not an event record",
  "public/club-charges/[token]": "club money, not an event record",
  "public/club-form-applications/[templateKey]": "no event",
  "public/club-forms/[token]": "club form, not an event record",
  "public/club-made-forms/[token]": "club form, not an event record",
  "public/constituency/church/[token]": "no event",
  "public/constituency/church/[token]/[submissionId]": "no event",
  "public/health-records/[token]": "club health record, not an event record",
  "public/youth-approval/[token]": "a parent's decision on an account, not an event record",
  "public/youth-approval/[token]/club-chat": "a parent's permission for club chat, not an event record",
  "public/registration-recovery": "sends a private link so a past registration can still be viewed",
  "public/unsubscribe/[token]": "email preference",
  "webhooks/paypal-club": "money that moved is always recorded",
  "webhooks/square": "money that moved is always recorded",
  "webhooks/square-club": "money that moved is always recorded",
  "webhooks/stripe-club": "money that moved is always recorded",
  "webhooks/resend": "email delivery result",
  "webhooks/ses": "email delivery result",
};
const OWN_GATE_PREFIXES = ["attendee/area-clubs/events/[eventId]/", "attendee/area-clubs/tlt-staffing/[eventId]/"];

describe("write routes that can reach an event are accounted for (#159)", () => {
  const walk = (dir: string, files: string[] = []) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full, files);
      else if (name === "route.ts") files.push(full);
    }
    return files;
  };
  const writes = /export\s+(?:const|async function|function)\s+(POST|PUT|PATCH|DELETE)\b|export\s*\{[^}]*\b(POST|PUT|PATCH|DELETE)\b/g;
  const reachesAnEvent = /\[(eventId|eventSlug|registrationId|offeringId|instructorId|moveId|inviteId|requestId)\]|^(public|webhooks|v1)\/|^attendee\/(booth|networking)|calendar\/events|manage\/\[token\]/;
  const routes = walk("app/api")
    .map((file) => ({ route: path.relative("app/api", path.dirname(file)).split(path.sep).join("/"), source: readFileSync(file, "utf8") }))
    .filter(({ route, source }) => reachesAnEvent.test(route) && !route.startsWith("check-in-station/") && source.match(writes));
  const methods = (source: string) => [...source.matchAll(writes)].map((match) => match[1] ?? match[2]);
  const sample = (route: string) => `/api/${route.replace(/\[[^\]]+\]/g, "x1")}`;
  // Club invitations and other staff invite lists are not events.
  const unrelated = (route: string) => /^admin\/(area-coordinator-invites|club-applications|club-invites|visiting-clubs)\//.test(route);

  it("finds the routes", () => expect(routes.length).toBeGreaterThan(200));

  it("has no unaccounted write route", () => {
    const missing = routes.filter(({ route, source }) =>
      !unrelated(route)
      && !(route in NOT_CHECKED_CENTRALLY)
      && !OWN_GATE_PREFIXES.some((prefix) => route.startsWith(prefix))
      && !methods(source).every((method) => method === "DELETE" && route === "events/[eventId]" ? true : archivedWriteTarget(method, sample(route))));
    expect(missing.map(({ route }) => route)).toEqual([]);
  });

  it("lists no route that is gone or is in fact checked", () => {
    const stale = Object.keys(NOT_CHECKED_CENTRALLY).filter((route) => {
      const found = routes.find((entry) => entry.route === route);
      return !found || methods(found.source).every((method) => archivedWriteTarget(method, sample(route)));
    });
    expect(stale).toEqual([]);
  });
});
