import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Club members in the header search (#2105): each viewer type's scope, the field list, the 3-letter minimum, past members,
 * the audit entry on open, and the open route. The mocked database applies the `where` the service sends to synthetic rows,
 * so a row outside a viewer's scope is only absent if the query excluded it. Synthetic names only.
 */

type Row = Record<string, unknown>;

function matches(where: Row | undefined, row: Row): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (key === "AND") return (condition as Row[]).every((part) => matches(part, row));
    if (key === "OR") return (condition as Row[]).some((part) => matches(part, row));
    return field(condition, row[key]);
  });
}

function field(condition: unknown, value: unknown): boolean {
  if (condition === null) return value === null || value === undefined;
  if (typeof condition !== "object" || condition instanceof Date) return value === condition;
  const c = condition as Row;
  if ("in" in c) return (c.in as unknown[]).includes(value);
  if ("contains" in c) return typeof value === "string" && value.toLowerCase().includes(String(c.contains).toLowerCase());
  if ("is" in c) return Boolean(value) && matches(c.is as Row, value as Row);
  return matches(c, (value ?? {}) as Row);
}

const now = new Date("2027-02-01T12:00:00.000Z");
const CURRENT = "2026-27";

const org = (id: string, name: string, extra: Row = {}): Row => ({ id, name, type: "CLUB", clubKind: "PATHFINDER", isActive: true, guestEventId: null, ...extra });
const member = (id: string, first: string, last: string, organization: Row, extra: Row = {}): Row => ({
  id, clubYear: CURRENT, status: "ACTIVE", attendeeType: "YOUTH",
  person: { firstName: first, lastName: last, anonymizedAt: null },
  organization,
  // Fields a leaking select could expose; the service must never ask for them.
  sealedBirthDate: "sealed", schoolGrade: "GRADE_5", reportedAge: 11, ...extra,
});

const database = vi.hoisted(() => ({
  members: [] as Row[], calls: [] as { where: Row; select: Row; take: number }[],
  ignoreTake: false, read: [] as string[], clubsAdmins: new Set<string>(), youthAdmins: new Set<string>(), audits: [] as Row[],
}));

const prisma = {
  clubRosterMember: {
    findMany: vi.fn(async (args: { where: Row; select: Row; take: number }) => {
      database.calls.push(args);
      const found = database.members.filter((row) => matches(args.where, row));
      const rows = database.ignoreTake ? found : found.slice(0, args.take);
      database.read = rows.map((row) => row.id as string);
      return rows;
    }),
    findFirst: vi.fn(async (args: { where: Row; select: Row }) => database.members.find((row) => matches(args.where, row)) ?? null),
  },
  organization: { findMany: vi.fn(async () => []) },
  event: { findMany: vi.fn(async () => []) },
  user: { findMany: vi.fn(async () => []) },
  attendeeAccount: { findMany: vi.fn(async () => []) },
  clubsAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (database.clubsAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  youthAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (database.youthAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  // Attendees (#2106) are tested in staff-search-attendees-2106.test.ts; here nobody has registrations to find.
  registrationAttendee: { findMany: vi.fn(async () => []) },
  invoice: { findMany: vi.fn(async () => []) },
  payment: { findMany: vi.fn(async () => []) },
  informationForm: { findMany: vi.fn(async () => []) },
  clubFormTemplate: { findMany: vi.fn(async () => []) },
  honor: { findMany: vi.fn(async () => []) },
  calendarEntry: { findMany: vi.fn(async () => []) },
  newClubApplication: { findMany: vi.fn(async () => []) },
  conferenceClubOrder: { findMany: vi.fn(async () => []) },
  eventMembership: { findFirst: vi.fn(async () => null) },
  siteContentEditorGrant: { findFirst: vi.fn(async () => null) },
  auditLog: { create: vi.fn(async (args: { data: Row }) => { database.audits.push(args.data); return args.data; }) },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/events/repository", () => ({ eventAccessFilter: vi.fn(async () => ({ id: "none" })) }));

import { STAFF_SEARCH_MEMBER_FIELDS, STAFF_SEARCH_MEMBER_SELECT, STAFF_SEARCH_GROUP_LIMIT, clubMemberTermsAllowed } from "@/modules/staff-search/domain";
import { searchStaffRecords } from "@/modules/staff-search/service";
import { openClubMemberFromSearch } from "@/modules/staff-search/club-member-open";

const sysadmin = { id: "u_sys", globalRole: "SYSTEM_ADMIN" };
const clubsAdmin = { id: "u_clubsadmin", globalRole: null };
const youthAdmin = { id: "u_youthadmin", globalRole: null };
const bothAdmin = { id: "u_both", globalRole: null };
const areaCoordinator = { id: "u_area", globalRole: null };
const eventStaff = { id: "u_event", globalRole: null };
const nobody = { id: "u_nobody", globalRole: null };

const pathfinders = org("club_a", "Synth Pathfinders");
const adventurers = org("club_b", "Maple Adventurers", { clubKind: "ADVENTURER" });
const inactiveClub = org("club_c", "Old Pathfinders", { isActive: false });
const guestClub = org("club_d", "Guest Camporee Club", { guestEventId: "ev1" });

beforeEach(() => {
  vi.clearAllMocks();
  database.calls.length = 0;
  database.ignoreTake = false;
  database.audits.length = 0;
  database.clubsAdmins = new Set([clubsAdmin.id, bothAdmin.id]);
  database.youthAdmins = new Set([youthAdmin.id, bothAdmin.id]);
  database.members = [
    member("m_youth", "Mara", "Quillby", pathfinders),
    member("m_adv", "Marbel", "Fennick", adventurers),
    member("m_adult", "Marvin", "Oakley", pathfinders, { attendeeType: "ADULT" }),
    member("m_staff", "Marta", "Pell", pathfinders, { attendeeType: "STAFF" }),
    member("m_underage", "Maren", "Oakley", pathfinders, { attendeeType: "UNDERAGE" }),
    member("m_inactive", "Marcus", "Dunn", pathfinders, { status: "INACTIVE" }),
    member("m_removed", "Marlon", "Voss", pathfinders, { status: "REMOVED" }),
    member("m_lastyear", "Marian", "Bright", pathfinders, { clubYear: "2025-26" }),
    member("m_inactiveclub", "Marley", "Cobb", inactiveClub),
    member("m_guest", "Marisol", "Teal", guestClub),
    member("m_anon", "Marnie", "Hale", pathfinders, { person: { firstName: "Marnie", lastName: "Hale", anonymizedAt: new Date("2026-06-01T00:00:00Z") } }),
    member("m_noperson", "x", "x", pathfinders, { person: null }),
  ];
});

const ids = (group: { items: { id: string }[] }) => group.items.map((item) => item.id).sort();

describe("who gets which rows", () => {
  it("system administrator: current active youth, staff and adults of every club, never underage children", async () => {
    // Which rows match is under test here, not the cut to five.
    database.ignoreTake = true;
    const result = await searchStaffRecords(sysadmin, "mar", now);
    expect([...database.read].sort()).toEqual(["m_adult", "m_adv", "m_guest", "m_inactiveclub", "m_staff", "m_youth"]);
    expect(result.members.items.find((item) => item.id === "m_youth")).toEqual({
      id: "m_youth", name: "Mara Quillby", clubId: "club_a", club: "Synth Pathfinders", memberType: "Pathfinder", href: "/api/staff/search/open/club-member/m_youth",
    });
    const types = Object.fromEntries(result.members.items.map((item) => [item.id, item.memberType]));
    expect(types).toMatchObject({ m_youth: "Pathfinder", m_adv: "Adventurer", m_adult: "Staff or adult" });
  });

  it("Clubs Administrator: the same rows as a system administrator", async () => {
    database.ignoreTake = true;
    const asSys = await searchStaffRecords(sysadmin, "mar", now);
    const readBySys = [...database.read];
    await searchStaffRecords(clubsAdmin, "mar", now);
    expect(database.read).toEqual(readBySys);
    expect(asSys.members.items.length).toBeGreaterThan(0);
  });

  it("Youth Admin: only the youth the Youth directory lists (active youth of an active conference club)", async () => {
    const result = await searchStaffRecords(youthAdmin, "mar", now);
    expect(ids(result.members)).toEqual(["m_adv", "m_youth"]);
    expect(result.members.items.every((item) => item.memberType === "Pathfinder" || item.memberType === "Adventurer")).toBe(true);
    // Adults and staff, inactive clubs and guest-event clubs are not in the directory, so they are not in search.
    expect(JSON.stringify(result)).not.toMatch(/Oakley|Pell|Cobb|Teal/);
  });

  it("someone with both roles gets the wider Clubs Administrator scope", async () => {
    database.ignoreTake = true;
    await searchStaffRecords(bothAdmin, "mar", now);
    expect(database.read).toContain("m_adult");
  });

  it.each([
    ["Area Coordinator", areaCoordinator],
    ["event staff", eventStaff],
    ["nobody", nobody],
  ])("%s: an empty group and no roster query", async (_name, viewer) => {
    const result = await searchStaffRecords(viewer, "mar", now);
    expect(result.members).toEqual({ items: [], more: false, seeAllHref: null });
    expect(prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("a revoked grant is no scope (the grant lookup ignores a revoked one)", async () => {
    database.clubsAdmins.clear();
    database.youthAdmins.clear();
    expect((await searchStaffRecords(clubsAdmin, "mar", now)).members.items).toEqual([]);
    expect(prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  });

  it("puts the scope inside the query for each viewer", async () => {
    await searchStaffRecords(sysadmin, "mar", now);
    await searchStaffRecords(youthAdmin, "mar", now);
    const [full, youth] = database.calls.map((call) => JSON.stringify(call.where));
    expect(full).toContain(`"clubYear":"${CURRENT}"`);
    expect(full).toContain('"status":"ACTIVE"');
    expect(youth).toContain('"attendeeType":"YOUTH"');
    expect(youth).toContain('"guestEventId":null');
    expect(youth).toContain('"isActive":true');
  });
});

describe("what a result holds", () => {
  it("selects only the allowed columns and returns only the allowed fields", async () => {
    const result = await searchStaffRecords(sysadmin, "mara", now);
    expect(result.members.items).toHaveLength(1);
    expect(Object.keys(result.members.items[0]).sort()).toEqual([...STAFF_SEARCH_MEMBER_FIELDS].sort());
    expect(database.calls[0].select).toEqual(STAFF_SEARCH_MEMBER_SELECT);
    expect(Object.keys(STAFF_SEARCH_MEMBER_SELECT).sort()).toEqual(["attendeeType", "id", "organization", "person"]);
    expect(Object.keys(STAFF_SEARCH_MEMBER_SELECT.person.select).sort()).toEqual(["firstName", "lastName"]);
    expect(Object.keys(STAFF_SEARCH_MEMBER_SELECT.organization.select).sort()).toEqual(["clubKind", "id", "name"]);
    const text = JSON.stringify(result);
    expect(text).not.toMatch(/sealed|GRADE|reportedAge|birth/i);
    for (const name of STAFF_SEARCH_MEMBER_FIELDS) expect(name).not.toMatch(/birth|age$|grade|school|guardian|address|phone|email|photo|health|note/i);
  });
});

describe("the 3-letter minimum", () => {
  it("returns nothing, and reads nothing, when no word has 3 letters", async () => {
    for (const query of ["ma", "a b", "12", "m.", "ma qu"]) {
      const result = await searchStaffRecords(sysadmin, query, now);
      expect(result.members.items).toEqual([]);
    }
    expect(prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
    expect((await searchStaffRecords(sysadmin, "mar", now)).members.items.length).toBeGreaterThan(0);
  });

  it("counts letters, not characters", () => {
    expect(clubMemberTermsAllowed(["mar"])).toBe(true);
    expect(clubMemberTermsAllowed(["ma1"])).toBe(false);
    expect(clubMemberTermsAllowed(["ma", "qu"])).toBe(false);
    expect(clubMemberTermsAllowed(["ma", "qui"])).toBe(true);
    expect(clubMemberTermsAllowed([])).toBe(false);
  });

  it("a short word beside a long one still has to match: every word must match the name", async () => {
    expect(ids((await searchStaffRecords(sysadmin, "mara qu", now)).members)).toEqual(["m_youth"]);
    expect((await searchStaffRecords(sysadmin, "mara zz", now)).members.items).toEqual([]);
  });

  it("needs every word to match the name", async () => {
    expect(ids((await searchStaffRecords(sysadmin, "mara quillby", now)).members)).toEqual(["m_youth"]);
    expect((await searchStaffRecords(sysadmin, "mara fennick", now)).members.items).toEqual([]);
  });
});

describe("search words are literal text", () => {
  it.each(["ab%cd", "___xyz", "abc%"])("%s reaches the roster query escaped", async (word) => {
    await searchStaffRecords(sysadmin, word, now);
    const where = JSON.stringify(database.calls[0].where);
    expect(where).toContain(JSON.stringify(word.replace(/[\\%_]/g, (c) => `\\${c}`)).slice(1, -1));
  });
});

describe("past members", () => {
  it("are hidden by default, including last year's roster and removed people", async () => {
    database.ignoreTake = true;
    await searchStaffRecords(sysadmin, "mar", now);
    for (const id of ["m_inactive", "m_lastyear", "m_removed"]) expect(database.read).not.toContain(id);
  });

  it("are included when the search asks, except removed people", async () => {
    database.ignoreTake = true;
    await searchStaffRecords(sysadmin, "mar", now, { includePast: true });
    expect(database.read).toEqual(expect.arrayContaining(["m_inactive", "m_lastyear"]));
    expect(database.read).not.toContain("m_removed");
  });

  it("are limited to the club years the staff club page offers", async () => {
    database.ignoreTake = true;
    database.members.push(member("m_old", "Marvel", "Ancient", pathfinders, { clubYear: "2019-20" }), member("m_next", "Marcel", "Future", pathfinders, { clubYear: "2027-28" }));
    await searchStaffRecords(sysadmin, "mar", now, { includePast: true });
    expect(database.read).toEqual(expect.arrayContaining(["m_lastyear", "m_next"]));
    expect(database.read).not.toContain("m_old");
    expect(JSON.stringify(database.calls[0].where)).toContain('"clubYear":{"in":');
  });

  it("are never shown to a Youth Admin, asked for or not", async () => {
    const result = await searchStaffRecords(youthAdmin, "mar", now, { includePast: true });
    expect(ids(result.members)).toEqual(["m_adv", "m_youth"]);
  });

  it("anonymised people are never found", async () => {
    expect(ids((await searchStaffRecords(sysadmin, "marnie", now, { includePast: true })).members)).toEqual([]);
  });
});

describe("site rule S11", () => {
  it("is written in docs/SITE-RULES.md", async () => {
    const fs = await import("node:fs");
    expect(fs.readFileSync("docs/SITE-RULES.md", "utf8")).toMatch(/\| S11 \| Exception to S2 for the header search's Club members group \(#2105, Caleb, December 3, 2026\)/);
  });
});

describe("limit and See all", () => {
  beforeEach(() => {
    database.members = Array.from({ length: 8 }, (_, index) => member(`m_${index}`, `Pine${index}`, "Person", index < 8 ? pathfinders : adventurers));
  });

  it("reads one more than the limit and reports more", async () => {
    const result = await searchStaffRecords(sysadmin, "pine", now);
    expect(result.members.items).toHaveLength(STAFF_SEARCH_GROUP_LIMIT);
    expect(result.members.more).toBe(true);
    expect(database.calls[0].take).toBe(STAFF_SEARCH_GROUP_LIMIT + 1);
  });

  it("Clubs Administrator: See all is that club's page when every match is in one club, else none", async () => {
    expect((await searchStaffRecords(clubsAdmin, "pine", now)).members.seeAllHref).toBe("/admin/organizations/club_a/club");
    database.members[1] = member("m_1", "Pine1", "Person", adventurers);
    expect((await searchStaffRecords(clubsAdmin, "pine", now)).members.seeAllHref).toBeNull();
  });

  it("Youth Admin: See all is the Youth directory, filtered to the club when every match is in one", async () => {
    expect((await searchStaffRecords(youthAdmin, "pine", now)).members.seeAllHref).toBe("/admin/youth?club=club_a");
    database.members[1] = member("m_1", "Pine1", "Person", adventurers);
    expect((await searchStaffRecords(youthAdmin, "pine", now)).members.seeAllHref).toBe("/admin/youth");
  });

  it("offers no See all when nothing more matches", async () => {
    database.members = database.members.slice(0, 3);
    const result = await searchStaffRecords(sysadmin, "pine", now);
    expect(result.members.more).toBe(false);
    expect(result.members.seeAllHref).toBeNull();
  });
});

describe("opening a member from search", () => {
  it("system administrator: writes one audit entry (who, which member, which club) and returns the roster row", async () => {
    const path = await openClubMemberFromSearch(sysadmin, "m_youth", now);
    expect(path).toBe("/admin/organizations/club_a/club#member-m_youth");
    expect(database.audits).toHaveLength(1);
    expect(database.audits[0]).toMatchObject({
      actorUserId: "u_sys", action: "CLUB_MEMBER_OPENED_FROM_SEARCH", entityType: "ClubRosterMember", entityId: "m_youth",
      metadata: { organizationId: "club_a", clubYear: CURRENT, viewerScope: "full" },
    });
    const text = JSON.stringify(database.audits[0]);
    expect(text).not.toMatch(/Mara|Quillby|mar\b/);
  });

  it("opens a past member on the right club year", async () => {
    expect(await openClubMemberFromSearch(clubsAdmin, "m_lastyear", now)).toBe("/admin/organizations/club_a/club?year=2025-26#member-m_lastyear");
    expect(database.audits).toHaveLength(1);
  });

  it("a request from another site writes no entry and goes to the club page without the row", async () => {
    expect(await openClubMemberFromSearch(sysadmin, "m_youth", now, { sameOrigin: false })).toBe("/admin/organizations/club_a/club");
    expect(await openClubMemberFromSearch(youthAdmin, "m_youth", now, { sameOrigin: false })).toBe("/admin/youth?club=club_a");
    expect(database.audits).toHaveLength(0);
    // Still no member for someone who may not open it.
    expect(await openClubMemberFromSearch(nobody, "m_youth", now, { sameOrigin: false })).toBeNull();
  });

  it("the audit entry is about the member, as other roster entries are, so entity-based readers find it", async () => {
    await openClubMemberFromSearch(sysadmin, "m_youth", now);
    expect(database.audits[0]).toMatchObject({ entityType: "ClubRosterMember", entityId: "m_youth" });
  });

  it("Youth Admin: the Youth directory for that club, audited; an adult row is not found", async () => {
    expect(await openClubMemberFromSearch(youthAdmin, "m_youth", now)).toBe("/admin/youth?club=club_a");
    expect(database.audits[0].metadata).toMatchObject({ viewerScope: "youth" });
    database.audits.length = 0;
    expect(await openClubMemberFromSearch(youthAdmin, "m_adult", now)).toBeNull();
    expect(database.audits).toHaveLength(0);
  });

  it.each([["Area Coordinator", areaCoordinator], ["event staff", eventStaff], ["nobody", nobody]])("%s: not found and no audit entry", async (_name, viewer) => {
    expect(await openClubMemberFromSearch(viewer, "m_youth", now)).toBeNull();
    expect(database.audits).toHaveLength(0);
    expect(prisma.clubRosterMember.findFirst).not.toHaveBeenCalled();
  });

  it("an unknown, underage, removed or malformed id is not found and not audited", async () => {
    for (const id of ["nope", "m_underage", "m_removed", "../x", ""]) expect(await openClubMemberFromSearch(sysadmin, id, now)).toBeNull();
    expect(database.audits).toHaveLength(0);
  });
});
