import { beforeEach, describe, expect, it, vi } from "vitest";

// The shared test setup stubs the archived-event classifier out; this file checks the real one.
vi.unmock("@/modules/events/archived-read-only");

/** Attendee groups (#89): the gate every route passes, the pure rules and the archived-event guard. The database rules are proven by `npm run test:attendee-groups`. */
const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), findActiveMembership: vi.fn(), moduleOn: { value: true }, repository: {
  loadGroupsState: vi.fn(), loadRoster: vi.fn(), createGroupType: vi.fn(), updateGroupType: vi.fn(), removeGroupType: vi.fn(),
  createGroup: vi.fn(), updateGroup: vi.fn(), removeGroup: vi.fn(), assignAttendee: vi.fn(), removeMember: vi.fn(), recordRosterExport: vi.fn(),
} }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => mocks.moduleOn.value }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/attendee-groups/repository", async (importOriginal) => ({ ...await importOriginal<typeof import("@/modules/attendee-groups/repository")>(), ...mocks.repository }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));

import { GET as getState } from "@/app/api/events/[eventId]/attendee-groups/route";
import { POST as addType } from "@/app/api/events/[eventId]/attendee-groups/types/route";
import { DELETE as deleteType, PATCH as editType } from "@/app/api/events/[eventId]/attendee-groups/types/[typeId]/route";
import { POST as addGroup } from "@/app/api/events/[eventId]/attendee-groups/types/[typeId]/groups/route";
import { DELETE as deleteGroup, GET as getRoster, PATCH as editGroup } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/route";
import { POST as assign } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/members/route";
import { DELETE as remove } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/members/[membershipId]/route";
import { GET as exportCsv } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/export/route";
import { groupInputSchema, rosterCsv, spacesText, unassignedAttendees, type AttendeeView, type RosterView } from "@/modules/attendee-groups/domain";
import { eventModuleDefinition, defaultModuleKeys } from "@/modules/event-modules/catalog";
import { archivedWriteTarget } from "@/modules/events/archived-read-only";

const as = (role: string | null) => mocks.findActiveMembership.mockImplementation(async () => (role ? { eventId: "event-1", userId: "u1", role, status: "ACTIVE", permissions: [] } : null));
const context = { params: Promise.resolve({ eventId: "event-1", typeId: "type-1", groupId: "group-1", membershipId: "membership-1" }) };
const get = () => new Request("https://events.imsda.test/x");
const send = (body: unknown, method = "POST") => new Request("https://events.imsda.test/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const group = { name: "Red", capacity: 8, locationText: "", leaderName: "" };

const attendee = (id: string, personId: string, firstName = "Sam"): AttendeeView => ({ id, personId, firstName, lastName: "Sample", name: `${firstName} Sample`, confirmationCode: "TEST-1", attendeeType: "ADULT" });
const view = (first: string): RosterView => ({
  group: { id: "group-1", groupTypeId: "type-1", memberCount: 1, ...group, name: "=Red", leaderName: "@lead" },
  type: { id: "type-1", name: "Team", defaultCapacity: null },
  otherGroups: [],
  members: [{ membershipId: "m1", since: "2027-01-01T00:00:00.000Z", attendee: attendee("a1", "p1", first) }],
  history: [],
});

const everyRoute = () => [
  getState(get(), context), getRoster(get(), context), exportCsv(get(), context),
  addType(send({ name: "Team" }), context), editType(send({ name: "Team" }, "PATCH"), context), deleteType(send({}, "DELETE"), context),
  addGroup(send(group), context), editGroup(send(group, "PATCH"), context), deleteGroup(send({}, "DELETE"), context),
  assign(send({ attendeeId: "a1" }), context), remove(send({}, "DELETE"), context),
];
const changes = () => Object.entries(mocks.repository).filter(([name]) => !name.startsWith("load")).map(([, mock]) => mock);

beforeEach(() => {
  mocks.moduleOn.value = true;
  for (const mock of Object.values(mocks.repository)) mock.mockReset().mockResolvedValue({ id: "new" });
  mocks.repository.loadRoster.mockImplementation(async () => view("=Sam"));
  mocks.getCurrentSession.mockResolvedValue({ user: { id: "u1", email: "u@example.org", displayName: "Staff Sample", globalRole: null } });
  as("REGISTRATION_MANAGER");
});

describe("attendee groups permissions and module switch (#89)", () => {
  it("lets registration managers use every route", async () => {
    const statuses = (await Promise.all(everyRoute())).map((response) => response.status);
    expect(statuses.every((status) => status < 300)).toBe(true);
  });

  it("refuses read-only, check-in, finance and signed-out callers on every route and changes nothing", async () => {
    for (const role of ["READ_ONLY_STAFF", "CHECK_IN_STAFF", "FINANCE_MANAGER", null]) {
      as(role);
      expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(11).fill(403));
    }
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(11).fill(401));
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("refuses every route while the module is off", async () => {
    mocks.moduleOn.value = false;
    expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(11).fill(409));
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("refuses bad input before any change", async () => {
    expect((await addType(send({ name: " " }), context)).status).toBe(400);
    expect((await addGroup(send({ ...group, capacity: 0 }), context)).status).toBe(400);
    expect((await assign(send({ attendeeId: "a1", personId: "p1" }), context)).status).toBe(400);
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("is off for new events and every write is covered by the archived-event guard", () => {
    expect(eventModuleDefinition("attendee-groups").offByDefault).toBe(true);
    expect(defaultModuleKeys("CLUB")).not.toContain("attendee-groups");
    expect(defaultModuleKeys("GENERAL")).not.toContain("attendee-groups");
    for (const [method, path] of [["POST", "types"], ["PATCH", "types/t"], ["DELETE", "types/t"], ["POST", "types/t/groups"], ["PATCH", "groups/g"], ["DELETE", "groups/g"], ["POST", "groups/g/members"], ["DELETE", "groups/g/members/m"]]) {
      expect(archivedWriteTarget(method!, `/api/events/e1/attendee-groups/${path}`)).toEqual({ kind: "event", eventId: "e1" });
    }
  });
});

describe("attendee groups rules (#89)", () => {
  it("downloads a CSV with formula cells neutralized and audits the download", async () => {
    const response = await exportCsv(get(), context);
    const body = await response.text();
    expect(response.headers.get("Content-Disposition")).toContain("event-1-group-list-");
    expect(body).toContain(`"'=Red"`);
    expect(body).toContain(`"'@lead"`);
    expect(body).toContain(`"'=Sam"`);
    expect(mocks.repository.recordRosterExport).toHaveBeenCalledWith("event-1", "group-1", 1, "u1");
    expect(rosterCsv(view("Sam")).split("\r\n")[0]).toContain("Registration code");
  });

  it("lists as unassigned only people with no group of that type, once each", () => {
    const attendees = [attendee("a1", "p1"), attendee("a2", "p1"), attendee("a3", "p2"), attendee("a4", "p3")];
    const memberships = [{ id: "m1", groupTypeId: "type-1", groupId: "g1", attendeeId: "a3", personId: "p2" }];
    expect(unassignedAttendees({ attendees, memberships }, "type-1").map((row) => row.id)).toEqual(["a1", "a4"]);
    expect(unassignedAttendees({ attendees, memberships }, "type-2").map((row) => row.id)).toEqual(["a1", "a3", "a4"]);
  });

  it("says when a group is full or over, and needs a capacity of at least one", () => {
    expect(spacesText({ memberCount: 3, capacity: 8 })).toBe("3 of 8");
    expect(spacesText({ memberCount: 8, capacity: 8 })).toBe("8 of 8 (full)");
    expect(spacesText({ memberCount: 9, capacity: 8 })).toBe("9 of 8 (over)");
    expect(groupInputSchema.safeParse({ ...group, capacity: 1.5 }).success).toBe(false);
  });
});
