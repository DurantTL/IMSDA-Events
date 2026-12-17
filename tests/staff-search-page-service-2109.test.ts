import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The full results page's service side (#2109): which groups a viewer may search (what the filter chips list), paging passed to
 * each read, one group read at a time, and the past and cancelled choices reaching only their own group. The mocked database
 * records every read and returns synthetic rows whatever the filter says, so a group is only empty when the service never read it.
 */

type Row = Record<string, unknown>;
type Call = { table: string; args: { where: Row; take: number; select: Row } };

const db = vi.hoisted(() => ({
  calls: [] as Call[],
  rows: {} as Record<string, Row[]>,
  clubsAdmins: new Set<string>(),
  youthAdmins: new Set<string>(),
  campHeritageEvent: false,
  memberships: [] as { userId: string; role: string; status: string; permissions: string[] }[],
}));

const reader = (table: (args: { where: Row }) => string) => vi.fn(async (args: { where: Row; take: number; select: Row }) => {
  const name = table(args);
  db.calls.push({ table: name, args });
  return (db.rows[name] ?? []).slice(0, args.take);
});

/** The membership filter the service sends: the account, ACTIVE, and (for a permission) a role that carries it or an extra grant. */
function membershipMatches(where: Row, row: { userId: string; role: string; status: string; permissions: string[] }): boolean {
  if (where.userId !== row.userId || where.status !== row.status) return false;
  const any = where.OR as Row[] | undefined;
  if (!any) return true;
  return any.some((part) => {
    const role = part.role as { in: string[] } | undefined;
    const permissions = part.permissions as { has: string } | undefined;
    return (role && role.in.includes(row.role)) || (permissions && row.permissions.includes(permissions.has));
  });
}

const prisma = {
  organization: { findMany: reader((args) => `organization:${String(args.where.type)}`) },
  event: { findMany: reader(() => "event"), findFirst: vi.fn(async () => (db.campHeritageEvent ? { id: "camp-heritage-event" } : null)) },
  user: { findMany: reader(() => "user") },
  attendeeAccount: { findMany: reader(() => "attendeeAccount") },
  clubRosterMember: { findMany: reader(() => "clubRosterMember") },
  registrationAttendee: { findMany: reader(() => "registrationAttendee") },
  invoice: { findMany: reader(() => "invoice") },
  payment: { findMany: reader(() => "payment") },
  informationForm: { findMany: reader(() => "informationForm") },
  clubFormTemplate: { findMany: reader(() => "clubFormTemplate") },
  honor: { findMany: reader(() => "honor") },
  calendarEntry: { findMany: reader(() => "calendarEntry") },
  newClubApplication: { findMany: reader(() => "newClubApplication") },
  conferenceClubOrder: { findMany: reader(() => "conferenceClubOrder") },
  eventMembership: {
    findFirst: vi.fn(async (args: { where: Row }) => (db.memberships.some((row) => membershipMatches(args.where, row)) ? { id: "m" } : null)),
  },
  clubsAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (db.clubsAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  youthAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (db.youthAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  siteContentEditorGrant: { findFirst: vi.fn(async () => null) },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/events/repository", () => ({ eventAccessFilter: vi.fn(async () => ({})) }));

import {
  STAFF_SEARCH_ATTENDEE_FIELDS,
  STAFF_SEARCH_DROPDOWN_PAGING,
  STAFF_SEARCH_MEMBER_FIELDS,
  STAFF_SEARCH_PAGE_SIZE,
  staffSearchGroupKeys,
  staffSearchPagingForPage,
  type StaffSearchGroupKey,
} from "@/modules/staff-search/domain";
import { searchStaffRecords, visibleStaffSearchGroups } from "@/modules/staff-search/service";

const now = new Date("2027-03-01T12:00:00.000Z");
const sysadmin = { id: "u_sys", globalRole: "SYSTEM_ADMIN" };
const clubsAdmin = { id: "u_clubs", globalRole: null };
const youthAdmin = { id: "u_youth", globalRole: null };
const registration = { id: "u_registration", globalRole: null };
const finance = { id: "u_finance", globalRole: null };
const readOnly = { id: "u_readonly", globalRole: null };
const nobody = { id: "u_nobody", globalRole: null };

const named = (table: string, count: number, make: (index: number) => Row) => { db.rows[table] = Array.from({ length: count }, (_, index) => make(index)); };
const club = (index: number): Row => ({ id: `c_${index}`, name: `Synth Club ${String(index).padStart(2, "0")}`, city: "Synthville", isActive: true, parentOrganization: null });
const member = (index: number): Row => ({
  id: `m_${index}`, attendeeType: "YOUTH", person: { firstName: "Pine", lastName: `Member${index}`, birthDate: "sealed" },
  organization: { id: "c_1", name: "Synth Club", clubKind: "PATHFINDER", directorEmail: "sealed@example.org" }, guardianPhone: "sealed",
});
const attendee = (index: number): Row => ({
  id: `a_${index}`, person: { firstName: "Pine", lastName: `Guest${index}`, birthDate: "sealed" },
  registration: { id: `r_${index}`, status: "CONFIRMED", confirmationCode: "REG-SEALED" },
  event: { id: "e_1", name: "Synth Camp", startsAt: new Date("2027-07-14T15:00:00Z"), endsAt: new Date("2027-07-17T15:00:00Z"), timezone: "America/Chicago" },
  healthNote: "sealed",
});

beforeEach(() => {
  db.calls = [];
  db.rows = {};
  db.clubsAdmins = new Set([clubsAdmin.id]);
  db.youthAdmins = new Set([youthAdmin.id]);
  db.campHeritageEvent = false;
  db.memberships = [
    { userId: registration.id, role: "REGISTRATION_MANAGER", status: "ACTIVE", permissions: [] },
    { userId: finance.id, role: "FINANCE_MANAGER", status: "ACTIVE", permissions: [] },
    { userId: readOnly.id, role: "READ_ONLY_STAFF", status: "ACTIVE", permissions: [] },
  ];
});

describe("the groups a viewer may search (the filter chips)", () => {
  const visible = (viewer: { id: string; globalRole: string | null }) => visibleStaffSearchGroups(viewer);

  it("system administrator: every group, in the chip order", async () => {
    expect(await visible(sysadmin)).toEqual(["people", "members", "attendees", "clubs", "events", "churches", "money", "records"]);
    expect(await visible(sysadmin)).toEqual(staffSearchGroupKeys);
  });

  it("Clubs Administrator: everything except churches", async () => {
    expect(await visible(clubsAdmin)).toEqual(["people", "members", "attendees", "clubs", "events", "money", "records"]);
  });

  it("Youth Admin: club members only, until an event is held at Camp Heritage", async () => {
    expect(await visible(youthAdmin)).toEqual(["members"]);
    db.campHeritageEvent = true;
    expect(await visible(youthAdmin)).toEqual(["members", "attendees", "events", "money"]);
  });

  it("event staff: by the permissions their role carries on an event", async () => {
    expect(await visible(registration)).toEqual(["attendees", "events"]);
    expect(await visible(finance)).toEqual(["attendees", "events", "money"]);
    expect(await visible(readOnly)).toEqual(["events"]);
  });

  it("a revoked or unassigned account gets no chips", async () => {
    db.memberships.push({ userId: nobody.id, role: "EVENT_ADMIN", status: "REMOVED", permissions: [] });
    expect(await visible(nobody)).toEqual([]);
  });

  it("an extra grant on an otherwise read-only assignment adds its group", async () => {
    db.memberships = [{ userId: readOnly.id, role: "READ_ONLY_STAFF", status: "ACTIVE", permissions: ["MANAGE_FINANCE"] }];
    expect(await visible(readOnly)).toEqual(["events", "money"]);
  });

  it("matches what the search itself reads: a listed group can return records, an unlisted one is never read", async () => {
    named("organization:CLUB", 2, club);
    named("organization:CHURCH", 2, club);
    named("user", 2, (index) => ({ id: `s_${index}`, email: `s${index}@example.test`, displayName: `Pine Staff ${index}`, attendeeAccountId: null }));
    named("clubRosterMember", 2, member);
    named("registrationAttendee", 2, attendee);
    named("invoice", 2, (index) => ({ id: `i_${index}`, createdAt: now, baseNumber: `SC27-000${index}`, event: { id: "e_1", name: "Synth Camp" }, versions: [{ number: `SC27-000${index}`, amountDueCents: 100, groupTitle: "Synth Church" }], payments: [] }));
    named("honor", 2, (index) => ({ id: `h_${index}`, name: `Pine Honor ${index}`, category: "NATURE", isActive: true }));
    for (const viewer of [sysadmin, clubsAdmin, youthAdmin, registration, finance, readOnly, nobody]) {
      db.calls = [];
      const shown = await visibleStaffSearchGroups(viewer);
      const result = await searchStaffRecords(viewer, "pine synth SC27", now);
      for (const key of staffSearchGroupKeys.filter((group) => group !== "events")) {
        expect(result[key].items.length > 0, `${viewer.id} ${key}`).toBe(shown.includes(key));
      }
    }
  });
});

describe("paging passed to each read", () => {
  it("the dropdown reads the first five and one more", async () => {
    named("organization:CLUB", 20, club);
    const result = await searchStaffRecords(sysadmin, "synth", now, { groups: ["clubs"] });
    expect(db.calls.map((call) => call.args.take)).toEqual([STAFF_SEARCH_DROPDOWN_PAGING.limit + 1]);
    expect(result.clubs.items).toHaveLength(5);
    expect(result.clubs.more).toBe(true);
  });

  it("page 2 reads to the end of the page plus one and shows rows 26 to 50", async () => {
    named("organization:CLUB", 80, club);
    const paging = staffSearchPagingForPage("2");
    expect(paging).toMatchObject({ page: 2, offset: STAFF_SEARCH_PAGE_SIZE, limit: STAFF_SEARCH_PAGE_SIZE });
    const result = await searchStaffRecords(sysadmin, "synth", now, { groups: ["clubs"], paging });
    expect(db.calls[0].args.take).toBe(2 * STAFF_SEARCH_PAGE_SIZE + 1);
    expect(result.clubs.items).toHaveLength(STAFF_SEARCH_PAGE_SIZE);
    expect((result.clubs.items[0] as { name: string }).name).toBe("Synth Club 25");
    expect((result.clubs.items.at(-1) as { name: string }).name).toBe("Synth Club 49");
    expect(result.clubs.more).toBe(true);
    expect(result.clubs.seeAllHref).toBe("/search?q=synth&type=clubs");
  });

  it("the last page has no next page, and a page past the end is empty", async () => {
    named("organization:CLUB", 30, club);
    const last = await searchStaffRecords(sysadmin, "synth", now, { groups: ["clubs"], paging: staffSearchPagingForPage(2) });
    expect(last.clubs.items).toHaveLength(5);
    expect(last.clubs.more).toBe(false);
    expect(last.clubs.seeAllHref).toBeNull();
    const beyond = await searchStaffRecords(sysadmin, "synth", now, { groups: ["clubs"], paging: staffSearchPagingForPage(9) });
    expect(beyond.clubs).toEqual({ items: [], more: false, seeAllHref: null });
  });

  it("a bad or huge page number is page 1 or the last page offered", () => {
    for (const bad of [undefined, "", "0", "-3", "abc", "2.5", "NaN"]) expect(staffSearchPagingForPage(bad).page, String(bad)).toBe(1);
    expect(staffSearchPagingForPage("9999").page).toBe(20);
  });

  it("merged groups read each source to the end of the page: people, money and other records", async () => {
    named("user", 80, (index) => ({ id: `s_${index}`, email: `s${index}@example.test`, displayName: `Pine Staff ${String(index).padStart(2, "0")}`, attendeeAccountId: null }));
    named("attendeeAccount", 3, (index) => ({ id: `w_${index}`, email: `w${index}@example.test`, displayName: `Pine Web ${index}`, linkedUser: null }));
    const paging = staffSearchPagingForPage(2);
    const people = await searchStaffRecords(sysadmin, "pine", now, { groups: ["people"], paging });
    expect(db.calls.filter((call) => call.table === "user" || call.table === "attendeeAccount").map((call) => call.args.take)).toEqual([51, 51]);
    expect(people.people.items).toHaveLength(25);
    expect(people.people.items[0].name).toBe("Pine Staff 25");

    db.calls = [];
    named("honor", 60, (index) => ({ id: `h_${index}`, name: `Pine Honor ${String(index).padStart(2, "0")}`, category: "NATURE", isActive: true }));
    named("clubFormTemplate", 2, (index) => ({ key: `k_${index}`, name: `Pine Form ${index}`, enabled: true }));
    const records = await searchStaffRecords(sysadmin, "pine", now, { groups: ["records"], paging });
    expect(db.calls.every((call) => call.args.take === 51)).toBe(true);
    expect(db.calls.map((call) => call.table).sort()).toEqual(["calendarEntry", "clubFormTemplate", "conferenceClubOrder", "honor", "informationForm", "newClubApplication"]);
    expect(records.records.items).toHaveLength(25);
    expect(records.records.more).toBe(true);
  });
});

describe("one group at a time", () => {
  it("reads only the chosen group and leaves the rest empty", async () => {
    named("organization:CLUB", 3, club);
    named("organization:CHURCH", 3, club);
    named("honor", 3, (index) => ({ id: `h_${index}`, name: `Synth Honor ${index}`, category: "NATURE", isActive: true }));
    const result = await searchStaffRecords(sysadmin, "synth", now, { groups: ["churches"], paging: staffSearchPagingForPage(1) });
    expect(db.calls.map((call) => call.table)).toEqual(["organization:CHURCH"]);
    expect(result.churches.items).toHaveLength(3);
    for (const key of staffSearchGroupKeys.filter((group) => group !== "churches")) expect(result[key].items, key).toEqual([]);
  });

  it("a group the viewer cannot search stays unread even when asked for", async () => {
    named("organization:CHURCH", 3, club);
    named("clubRosterMember", 3, member);
    const asked: StaffSearchGroupKey[] = ["churches", "members", "money", "records", "people", "clubs", "attendees"];
    const result = await searchStaffRecords(readOnly, "synth pine", now, { groups: asked });
    expect(db.calls).toEqual([]);
    for (const key of asked) expect(result[key].items, key).toEqual([]);
  });

  it("every group's See all points at the results page with that group chosen", async () => {
    named("organization:CLUB", 20, club);
    named("organization:CHURCH", 20, club);
    named("clubRosterMember", 20, member);
    named("registrationAttendee", 20, attendee);
    named("honor", 20, (index) => ({ id: `h_${index}`, name: `Synth Honor ${index}`, category: "NATURE", isActive: true }));
    named("event", 20, (index) => ({ id: `e_${index}`, name: `Synth Event ${index}`, startsAt: now, endsAt: now, timezone: "America/Chicago", audience: "GENERAL", memberships: [] }));
    const result = await searchStaffRecords(sysadmin, "synth", now);
    for (const key of ["clubs", "events", "churches", "records"] as const) {
      expect(result[key].more, key).toBe(true);
      expect(result[key].seeAllHref, key).toBe(`/search?q=synth&type=${key}`);
    }
    const people = await searchStaffRecords(sysadmin, "pine", now);
    expect(people.members.seeAllHref).toBe("/search?q=pine&type=members");
    expect(people.attendees.seeAllHref).toBe("/search?q=pine&type=attendees");
  });
});

describe("past members and cancelled registrations", () => {
  const whereOf = (table: string) => JSON.stringify(db.calls.find((call) => call.table === table)?.args.where);

  beforeEach(() => {
    named("clubRosterMember", 2, member);
    named("registrationAttendee", 2, attendee);
    named("organization:CLUB", 2, club);
  });

  it("past members widen the roster read only when asked, and only the members group", async () => {
    await searchStaffRecords(sysadmin, "pine", now, { groups: ["members"] });
    expect(whereOf("clubRosterMember")).not.toContain("INACTIVE");
    db.calls = [];
    await searchStaffRecords(sysadmin, "pine", now, { groups: ["members"], includePast: true });
    expect(whereOf("clubRosterMember")).toContain("INACTIVE");
  });

  it("cancelled registrations are read only when asked, and only for the attendees group", async () => {
    await searchStaffRecords(sysadmin, "pine", now, { groups: ["attendees"] });
    expect(whereOf("registrationAttendee")).not.toContain("CANCELLED");
    db.calls = [];
    await searchStaffRecords(sysadmin, "pine", now, { groups: ["attendees"], includeCancelled: true });
    expect(whereOf("registrationAttendee")).toContain("CANCELLED");
  });

  it("the choices change nothing for the other groups, and a Youth Admin never gets past members", async () => {
    await searchStaffRecords(sysadmin, "synth", now, { groups: ["clubs"], includePast: true, includeCancelled: true });
    expect(db.calls.map((call) => call.table)).toEqual(["organization:CLUB"]);
    expect(whereOf("organization:CLUB")).not.toContain("CANCELLED");
    expect(whereOf("organization:CLUB")).not.toContain("INACTIVE");
    db.calls = [];
    await searchStaffRecords(youthAdmin, "pine", now, { groups: ["members"], includePast: true });
    expect(whereOf("clubRosterMember")).not.toContain("INACTIVE");
  });
});

describe("the same field limits as the dropdown", () => {
  it("a paged club member or attendee holds only the dropdown's fields, and links through the audited open route", async () => {
    named("clubRosterMember", 40, member);
    named("registrationAttendee", 40, attendee);
    const paging = staffSearchPagingForPage(2);
    const result = await searchStaffRecords(sysadmin, "pine", now, { groups: ["members", "attendees"], paging });
    expect(result.members.items).toHaveLength(15);
    for (const item of result.members.items) {
      expect(Object.keys(item).sort()).toEqual([...STAFF_SEARCH_MEMBER_FIELDS].sort());
      expect(item.href).toMatch(/^\/api\/staff\/search\/open\/club-member\//);
    }
    for (const item of result.attendees.items) {
      expect(Object.keys(item).sort()).toEqual([...STAFF_SEARCH_ATTENDEE_FIELDS].sort());
      expect(item.href).toMatch(/^\/api\/staff\/search\/open\/attendee\//);
    }
    expect(JSON.stringify(result)).not.toMatch(/sealed|REG-SEALED/);
  });
});

describe("events the viewer cannot open", () => {
  it("do not hide the next page: more follows the rows read, and each page is cut from them", async () => {
    const withMembership = (index: number): Row => ({ id: `e_${index}`, name: `Synth Event ${index}`, startsAt: now, endsAt: now, timezone: "America/Chicago", audience: "GENERAL", memberships: [{ role: "REGISTRATION_MANAGER", status: "ACTIVE", permissions: [] }] });
    // The first five rows are events this viewer holds no assignment on, so they have no link and are dropped.
    named("event", 60, (index) => (index < 5 ? { ...withMembership(index), memberships: [] } : withMembership(index)));
    const first = await searchStaffRecords(registration, "synth", now, { groups: ["events"], paging: staffSearchPagingForPage(1) });
    expect(first.events.items).toHaveLength(20);
    expect(first.events.more).toBe(true);
    expect(first.events.seeAllHref).toBe("/search?q=synth&type=events");
    const second = await searchStaffRecords(registration, "synth", now, { groups: ["events"], paging: staffSearchPagingForPage(2) });
    expect((second.events.items[0] as { id: string }).id).toBe("e_25");
    expect(second.events.items).toHaveLength(25);
    const last = await searchStaffRecords(registration, "synth", now, { groups: ["events"], paging: staffSearchPagingForPage(3) });
    expect(last.events.more).toBe(false);
  });
});
