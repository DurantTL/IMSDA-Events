import { beforeEach, describe, expect, it, vi } from "vitest";

// The shared test setup stubs the archived-event classifier out; this file checks the real one.
vi.unmock("@/modules/events/archived-read-only");

/** Attendee groups (#89): the gate every route passes, the pure rules and the archived-event guard. The database rules are proven by `npm run test:attendee-groups`. */
const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn(), findActiveMembership: vi.fn(), moduleOn: { value: true }, repository: {
  loadGroupsState: vi.fn(), loadRoster: vi.fn(), createGroupType: vi.fn(), updateGroupType: vi.fn(), removeGroupType: vi.fn(),
  createGroup: vi.fn(), updateGroup: vi.fn(), removeGroup: vi.fn(), assignAttendee: vi.fn(), removeMember: vi.fn(), recordRosterExport: vi.fn(), createRule: vi.fn(), removeRule: vi.fn(),
  loadTypeRoster: vi.fn(), recordTypeRosterExport: vi.fn(), loadLabelScope: vi.fn(), addToWaitlist: vi.fn(), removeFromWaitlist: vi.fn(),
}, extras: vi.fn(), page: { context: vi.fn() } }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/event-modules/service", () => ({ isModuleEnabled: async () => mocks.moduleOn.value }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/modules/attendee-groups/repository", async (importOriginal) => ({ ...await importOriginal<typeof import("@/modules/attendee-groups/repository")>(), ...mocks.repository }));
vi.mock("@/modules/attendee-groups/roster-extras", () => ({ loadRosterExtras: mocks.extras }));
vi.mock("@/modules/events/selection", () => ({ resolveEventContext: mocks.page.context }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({}) }));

import { GET as getState } from "@/app/api/events/[eventId]/attendee-groups/route";
import { POST as addType } from "@/app/api/events/[eventId]/attendee-groups/types/route";
import { DELETE as deleteType, PATCH as editType } from "@/app/api/events/[eventId]/attendee-groups/types/[typeId]/route";
import { POST as addGroup } from "@/app/api/events/[eventId]/attendee-groups/types/[typeId]/groups/route";
import { DELETE as deleteGroup, GET as getRoster, PATCH as editGroup } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/route";
import { POST as assign } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/members/route";
import { DELETE as remove } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/members/[membershipId]/route";
import { POST as addRule } from "@/app/api/events/[eventId]/attendee-groups/rules/route";
import { DELETE as deleteRule } from "@/app/api/events/[eventId]/attendee-groups/rules/[ruleId]/route";
import { POST as addWait } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/waitlist/route";
import { DELETE as removeWait } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/waitlist/[entryId]/route";
import { GET as exportCsv } from "@/app/api/events/[eventId]/attendee-groups/groups/[groupId]/export/route";
import { GET as exportTypeCsv } from "@/app/api/events/[eventId]/attendee-groups/types/[typeId]/export/route";
import BadgesPage from "@/app/(workspace)/check-in/badges/page";
import { AccessRestricted } from "@/components/access-restricted";
import { brokenRules, conflictsFor, eligibilityProblem, unmetPreferenceText, unmetPreferences, type PairRule } from "@/modules/attendee-groups/constraints";
import { assignInputSchema, groupInputSchema, groupTypeInputSchema, NO_EXTRAS, rosterCsv, labelsForGroups, spacesText, typeRoster, typeRosterCsv, unassignedAttendees, type AttendeeView, type CurrentGroup, type RosterView } from "@/modules/attendee-groups/domain";
import { PublicAttendeeGroups } from "@/components/public-attendee-groups";
import { CheckInGroups } from "@/components/check-in-groups";
import { AttendeeGroupSigns } from "@/components/attendee-group-signs";
import { projectCheckInArrivals } from "@/modules/checkin/arrival-view";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { eventModuleDefinition, defaultModuleKeys } from "@/modules/event-modules/catalog";
import { archivedWriteTarget } from "@/modules/events/archived-read-only";

const as = (role: string | null) => mocks.findActiveMembership.mockImplementation(async () => (role ? { eventId: "event-1", userId: "u1", role, status: "ACTIVE", permissions: [] } : null));
const context = { params: Promise.resolve({ eventId: "event-1", typeId: "type-1", groupId: "group-1", membershipId: "membership-1", ruleId: "rule-1", entryId: "entry-1" }) };
const rule = { attendeeId: "a1", otherAttendeeId: "a2", kind: "KEEP_APART", groupTypeId: null };
const get = () => new Request("https://events.imsda.test/x");
const send = (body: unknown, method = "POST") => new Request("https://events.imsda.test/x", { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const group = { name: "Red", capacity: 8, locationText: "", leaderName: "" };

const attendee = (id: string, personId: string, firstName = "Sam"): AttendeeView => ({ id, personId, firstName, lastName: "Sample", name: `${firstName} Sample`, confirmationCode: "TEST-1", attendeeType: "ADULT", registrationId: `r-${id}`, contactName: "Pat Contact" });
const view = (first: string): RosterView => ({
  group: { id: "group-1", groupTypeId: "type-1", memberCount: 1, ...group, name: "=Red", leaderName: "@lead" },
  type: { id: "type-1", ...groupTypeInputSchema.parse({ name: "Team" }) },
  violations: [],
  otherGroups: [],
  members: [{ membershipId: "m1", since: "2027-01-01T00:00:00.000Z", attendee: attendee("a1", "p1", first) }],
  history: [],
  waitlist: [], waitlistHistory: [], waitCandidates: [], preferences: [], extras: NO_EXTRAS,
});

const everyRoute = () => [
  getState(get(), context), getRoster(get(), context), exportCsv(get(), context), exportTypeCsv(get(), context),
  addType(send({ name: "Team" }), context), editType(send({ name: "Team" }, "PATCH"), context), deleteType(send({}, "DELETE"), context),
  addGroup(send(group), context), editGroup(send(group, "PATCH"), context), deleteGroup(send({}, "DELETE"), context),
  assign(send({ attendeeId: "a1" }), context), remove(send({}, "DELETE"), context),
  addRule(send(rule), context), deleteRule(send({}, "DELETE"), context),
  addWait(send({ attendeeId: "a1" }), context), removeWait(send({}, "DELETE"), context),
];
const changes = () => Object.entries(mocks.repository).filter(([name]) => !name.startsWith("load")).map(([, mock]) => mock);
const roster = () => typeRoster({
  types: [{ id: "type-1", ...groupTypeInputSchema.parse({ name: "Team" }) }],
  groups: [{ id: "g1", groupTypeId: "type-1", memberCount: 1, ...group, leaderName: "@lead" }],
  attendees: [attendee("a1", "p1", "=Sam"), attendee("a2", "p2", "Alex")],
  memberships: [{ id: "m1", groupTypeId: "type-1", groupId: "g1", attendeeId: "a1", personId: "p1" }],
}, "type-1")!;

beforeEach(() => {
  mocks.moduleOn.value = true;
  mocks.extras.mockReset().mockResolvedValue(NO_EXTRAS);
  for (const mock of Object.values(mocks.repository)) mock.mockReset().mockResolvedValue({ id: "new" });
  mocks.repository.loadRoster.mockImplementation(async () => view("=Sam"));
  mocks.repository.loadTypeRoster.mockImplementation(async () => roster());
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
      expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(16).fill(403));
    }
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(16).fill(401));
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("refuses every route while the module is off", async () => {
    mocks.moduleOn.value = false;
    expect((await Promise.all(everyRoute())).map((response) => response.status)).toEqual(Array(16).fill(409));
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("lets only event administrators override keep-apart, remove it or take a type out of private", async () => {
    const flags = () => [
      mocks.repository.assignAttendee.mock.lastCall![4].canOverrideKeepApart,
      mocks.repository.removeRule.mock.lastCall![3],
      mocks.repository.removeGroupType.mock.lastCall![3],
      mocks.repository.createGroupType.mock.lastCall![3],
      mocks.repository.updateGroupType.mock.lastCall![4],
    ];
    await Promise.all(everyRoute());
    expect(flags()).toEqual(Array(5).fill(false));
    as("EVENT_ADMIN");
    await Promise.all(everyRoute());
    expect(flags()).toEqual(Array(5).fill(true));
  });

  it("refuses bad input before any change", async () => {
    expect((await addType(send({ name: " " }), context)).status).toBe(400);
    expect((await addGroup(send({ ...group, capacity: 0 }), context)).status).toBe(400);
    expect((await assign(send({ attendeeId: "a1", personId: "p1" }), context)).status).toBe(400);
    expect((await assign(send({ attendeeId: "a1", overrideReason: "  " }), context)).status).toBe(400);
    expect((await addType(send({ name: "Team", minimumAge: 12, maximumAge: 10 }), context)).status).toBe(400);
    expect((await addRule(send({ ...rule, kind: "MAYBE" }), context)).status).toBe(400);
    for (const mock of changes()) expect(mock).not.toHaveBeenCalled();
  });

  it("is off for new events and every write is covered by the archived-event guard", () => {
    expect(eventModuleDefinition("attendee-groups").offByDefault).toBe(true);
    expect(defaultModuleKeys("CLUB")).not.toContain("attendee-groups");
    expect(defaultModuleKeys("GENERAL")).not.toContain("attendee-groups");
    for (const [method, path] of [["POST", "types"], ["PATCH", "types/t"], ["DELETE", "types/t"], ["POST", "types/t/groups"], ["PATCH", "groups/g"], ["DELETE", "groups/g"], ["POST", "groups/g/members"], ["DELETE", "groups/g/members/m"], ["POST", "rules"], ["DELETE", "rules/r"], ["POST", "groups/g/waitlist"], ["DELETE", "groups/g/waitlist/w"]]) {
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

  it("downloads rooms only for staff who may download lodging reports, and writes what other modules say safely", async () => {
    await exportCsv(get(), context);
    await exportTypeCsv(get(), context);
    mocks.repository.loadRoster.mockImplementation(async (_event: string, _group: string, extras: (ids: string[]) => unknown) => ({ ...view("Sam"), extras: await extras(["a1"]) }));
    await exportCsv(get(), context);
    expect(mocks.extras.mock.lastCall![2]).toEqual({ room: true });
    as("REGISTRATION_MANAGER");
    const csv = rosterCsv({ ...view("Sam"), extras: { shows: { room: true, sessions: true }, byAttendee: { a1: { room: "=Cabin", sessions: "Sample class" } } } });
    expect(csv.split("\r\n")[0]).toContain("Room or housing");
    expect(csv).toContain(`"'=Cabin"`);
    expect(csv).toContain("Sample class");
    expect(rosterCsv(view("Sam"))).not.toContain("Room or housing");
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

describe("attendee group eligibility and rules (#89)", () => {
  const limits = { eligibleAttendeeTypeIds: ["type-youth"], minimumAge: 10, maximumAge: 15 };
  const apart: PairRule = { id: "r1", kind: "KEEP_APART", a: "p1", b: "p2" };
  const together: PairRule = { id: "r2", kind: "KEEP_TOGETHER", a: "p1", b: "p3" };

  it("is private by default and treats a missing type or age as not eligible", () => {
    expect(groupTypeInputSchema.parse({ name: "Team" })).toMatchObject({ isPrivate: true, capacityHardLimit: true, eligibleAttendeeTypeIds: [] });
    expect(assignInputSchema.safeParse({ attendeeId: "a1", overrideReason: "x".repeat(301) }).success).toBe(false);
    expect(eligibilityProblem(limits, { attendeeTypeDefinitionId: "type-youth", age: 10 })).toBeNull();
    expect(eligibilityProblem(limits, { attendeeTypeDefinitionId: null, age: 12 })).toMatch(/No attendee type/);
    expect(eligibilityProblem(limits, { attendeeTypeDefinitionId: "type-adult", age: 12 })).toMatch(/not allowed/);
    expect(eligibilityProblem(limits, { attendeeTypeDefinitionId: "type-youth", age: null })).toMatch(/No age/);
    expect(eligibilityProblem(limits, { attendeeTypeDefinitionId: "type-youth", age: 16 })).toMatch(/outside 10 to 15/);
    expect(eligibilityProblem({ eligibleAttendeeTypeIds: [], minimumAge: null, maximumAge: null }, { attendeeTypeDefinitionId: null, age: null })).toBeNull();
  });

  it("finds what an assignment would break and what is broken now", () => {
    const others = [{ person: "p2", groupId: "red" }, { person: "p3", groupId: "blue" }];
    expect(conflictsFor([apart, together], others, "p1", "red").map((row) => row.kind)).toEqual(["KEEP_APART", "KEEP_TOGETHER"]);
    expect(conflictsFor([apart, together], others, "p1", "blue")).toEqual([]);
    expect(brokenRules([apart, together], [...others, { person: "p1", groupId: "red" }]).map((row) => row.rule.id)).toEqual(["r1", "r2"]);
    expect(brokenRules([apart, together], others)).toEqual([]);
  });
});

describe("attendee group lists and labels (#89)", () => {
  it("lists each group of a type, then who is in none, with formula cells neutralized and the download audited", async () => {
    const lines = typeRosterCsv(roster()).trim().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("Registration contact");
    expect(lines[1]).toContain(`"Red"`);
    expect(lines[1]).toContain(`"'@lead"`);
    expect(lines[1]).toContain(`"'=Sam"`);
    expect(lines[2]).toContain(`"Not in a group"`);
    expect(lines[2]).toContain(`"Alex"`);
    expect(typeRoster({ types: [], groups: [], attendees: [], memberships: [] }, "type-1")).toBeNull();

    const response = await exportTypeCsv(get(), context);
    expect(response.headers.get("Content-Disposition")).toContain("event-1-group-lists-");
    expect(mocks.repository.recordTypeRosterExport).toHaveBeenCalledWith("event-1", "type-1", 2, "u1");
  });

  it("prints labels only for members, sorted by group and then in the badge order", () => {
    const labels = [{ attendeeId: "a1" }, { attendeeId: "a2" }, { attendeeId: "a3" }, { attendeeId: "a4" }];
    const members = new Map([["a1", "Red"], ["a3", "Blue"], ["a4", "Red"]]);
    expect(labelsForGroups(labels, members).map((label) => `${label.attendeeGroupName} ${label.attendeeId}`)).toEqual(["Blue a3", "Red a1", "Red a4"]);
  });

  it("gives group labels only to someone who may view attendee groups, with the module on", async () => {
    const page = (permissions: string[]) => {
      mocks.page.context.mockResolvedValue({ event: { id: "event-1" }, permissions, user: { id: "u1", globalRole: null } });
      return BadgesPage({ searchParams: Promise.resolve({ event: "event-1", group: "group-1" }) });
    };
    const noGroups = await page(["MANAGE_CHECK_IN"]);
    expect(noGroups.type).toBe(AccessRestricted);
    mocks.moduleOn.value = false;
    const off = await page(["MANAGE_CHECK_IN", "MANAGE_REGISTRATION"]);
    expect(JSON.stringify(off)).toContain("Attendee groups are off for this event.");
    expect(mocks.repository.loadLabelScope).not.toHaveBeenCalled();
  });
});

describe("attendee group badge scope (#89)", () => {
  it("treats a repeated, empty or doubled group parameter as a group that does not exist", async () => {
    mocks.page.context.mockResolvedValue({ event: { id: "event-1" }, permissions: ["MANAGE_CHECK_IN", "MANAGE_REGISTRATION"], user: { id: "u1", globalRole: null } });
    for (const query of [{ group: "" }, { group: ["g1", "g2"] }, { groupType: "" }, { groupType: ["t1", "t1"] }, { group: "g1", groupType: "t1" }]) {
      const shown = await BadgesPage({ searchParams: Promise.resolve({ event: "event-1", ...query }) });
      expect(JSON.stringify(shown), JSON.stringify(query)).toContain("That group no longer exists");
    }
    expect(mocks.repository.loadLabelScope).not.toHaveBeenCalled();
  });
});

describe("showing groups outside the groups pages (#89)", () => {
  const current: CurrentGroup = { groupId: "g1", typeName: "Cabin", groupName: "Oak", locationText: "North field", leaderName: "Sample Leader" };

  it("gives the check-in desk the type, group and location, never the leader, and only for people in a group", () => {
    const person = (id: string) => ({ id, firstName: "Sam", lastName: "Sample", attendeeType: "ADULT", checkedIn: false, checkedInAt: null });
    const [first, second] = projectCheckInArrivals([{ confirmationCode: "TEST-1", balanceCents: 0, attendees: [person("a1"), person("a2")] }], {
      showBalances: false, groups: new Map([["a1", { groups: [current] }]]),
    });
    expect(first!.groups).toEqual([{ groupId: "g1", typeName: "Cabin", groupName: "Oak", locationText: "North field" }]);
    expect(second).not.toHaveProperty("groups");
    expect(renderToStaticMarkup(createElement(CheckInGroups, { groups: first!.groups }))).toContain('Cabin: <span translate="no">Oak</span> (North field)');
    expect(renderToStaticMarkup(createElement(CheckInGroups, { groups: undefined }))).toBe("");
  });

  it("shows a registrant each person's group, location and leader, in either language", () => {
    const people: Array<[string, { attendeeName: string; groups: CurrentGroup[] }]> = [["a1", { attendeeName: "Sam Sample", groups: [current] }]];
    const english = renderToStaticMarkup(createElement(PublicAttendeeGroups, { language: "en", people }));
    for (const text of ["Assigned groups", "Sam Sample", "Cabin: Oak", "North field", "Sample Leader"]) expect(english).toContain(text);
    expect(renderToStaticMarkup(createElement(PublicAttendeeGroups, { language: "es", people }))).toContain("Grupos asignados");
  });

  it("prints one sign per group with its name, location and leader and no members", () => {
    const signs = renderToStaticMarkup(createElement(AttendeeGroupSigns, { eventName: "Sample Retreat", groups: [{ id: "g1", groupTypeId: "t1", memberCount: 3, capacity: 8, name: "Oak", locationText: "North field", leaderName: "Sample Leader" }] }));
    for (const text of ["Sample Retreat", "Oak", "North field", "Sample Leader"]) expect(signs).toContain(text);
  });
});

describe("would like to be with (#89)", () => {
  const like: PairRule = { id: "w", kind: "WOULD_LIKE", a: "p1", b: "p2" };

  it("never blocks and is never a broken rule, and is listed while unmet", () => {
    const apart = [{ person: "p2", groupId: "blue" }];
    expect(conflictsFor([like], apart, "p1", "red")).toEqual([]);
    const members = [...apart, { person: "p1", groupId: "red" }];
    expect(brokenRules([like], members)).toEqual([]);
    const both = new Set(["p1", "p2"]);
    expect(unmetPreferences([like], members, both)).toHaveLength(1);
    expect(unmetPreferences([like], apart, both)).toHaveLength(1);
    expect(unmetPreferences([like], [...apart, { person: "p1", groupId: "blue" }], both)).toEqual([]);
    expect(unmetPreferences([like], [], both)).toEqual([]);
    expect(unmetPreferences([like], apart, new Set(["p2"]))).toEqual([]);
    expect(unmetPreferenceText("Alex", "Sam", [], ["Blue"])).toBe("Alex would like to be with Sam. Alex has no group of this type; Sam is in Blue.");
  });
});
