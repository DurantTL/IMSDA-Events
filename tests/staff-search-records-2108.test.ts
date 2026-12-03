import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Other records in the header search (#2108): information forms, club form templates, honors, calendar entries, new club
 * applications and conference club orders, by title or name only. Each viewer's scope per kind, that no answer, response, note,
 * message or personal column is ever selected or matched, escaped wildcards, the words, the links and the dropdown row. The
 * mocked database applies the `where` the service sends to synthetic rows, so a row is only absent if the query excluded it.
 * Synthetic data only.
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
  if ("contains" in c) return typeof value === "string" && value.toLowerCase().includes(unescape(String(c.contains)).toLowerCase());
  if ("is" in c) return Boolean(value) && matches(c.is as Row, value as Row);
  return matches(c, (value ?? {}) as Row);
}

const unescape = (text: string) => text.replace(/\\([\\%_])/g, "$1");

/** Only the selected columns come back, as the database would do. */
function project(row: Row, select: Row): Row {
  return Object.fromEntries(Object.entries(select).map(([key, value]) => [key, value === true ? row[key] : project(row[key] as Row, (value as { select: Row }).select)]));
}

const database = vi.hoisted(() => ({
  tables: {} as Record<string, Row[]>,
  calls: [] as { kind: string; where: Row; select: Row; take: number }[],
  clubsAdmins: new Set<string>(),
}));

const table = (name: string) => ({
  findMany: vi.fn(async (args: { where: Row; select: Row; take: number }) => {
    database.calls.push({ kind: name, ...args });
    return (database.tables[name] ?? []).filter((row) => matches(args.where, row)).slice(0, args.take).map((row) => project(row, args.select));
  }),
});

const prisma = {
  informationForm: table("informationForm"),
  clubFormTemplate: table("clubFormTemplate"),
  honor: table("honor"),
  calendarEntry: table("calendarEntry"),
  newClubApplication: table("newClubApplication"),
  conferenceClubOrder: table("conferenceClubOrder"),
  organization: { findMany: vi.fn(async () => []) },
  event: { findMany: vi.fn(async () => []) },
  user: { findMany: vi.fn(async () => []) },
  attendeeAccount: { findMany: vi.fn(async () => []) },
  clubRosterMember: { findMany: vi.fn(async () => []) },
  registrationAttendee: { findMany: vi.fn(async () => []) },
  invoice: { findMany: vi.fn(async () => []) },
  payment: { findMany: vi.fn(async () => []) },
  eventMembership: { findFirst: vi.fn(async () => null) },
  clubsAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (database.clubsAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  youthAdministratorGrant: { findFirst: vi.fn(async () => null) },
  siteContentEditorGrant: { findFirst: vi.fn(async () => null) },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/events/repository", () => ({ eventAccessFilter: vi.fn(async () => ({ id: "none" })) }));

import { STAFF_SEARCH_GROUP_LIMIT, STAFF_SEARCH_RECORD_FIELDS, STAFF_SEARCH_RECORD_SELECTS, interleaveRecords, staffSearchRecordKinds } from "@/modules/staff-search/domain";
import { searchStaffRecords } from "@/modules/staff-search/service";

const now = new Date("2026-12-03T12:00:00.000Z");
const sysadmin = { id: "u_sys", globalRole: "SYSTEM_ADMIN" };
const clubsAdmin = { id: "u_clubsadmin", globalRole: null };
const eventStaff = { id: "u_event", globalRole: null };

/** Columns that hold what people wrote; a leaking select or match would show here. */
const sealed = { answers: "sealed-answer", notes: "sealed-note", message: "sealed-message", description: "sealed-description", directorName: "Sealed Person", directorEmail: "sealed@example.org", pastorName: "Sealed Pastor", declineReason: "sealed-reason", lines: ["sealed-line"], responseCount: 9, slug: "sealed-slug", submissionNotifyEmails: ["sealed@example.org"] };

beforeEach(() => {
  vi.clearAllMocks();
  database.calls.length = 0;
  database.clubsAdmins = new Set([clubsAdmin.id]);
  database.tables = {
    informationForm: [
      { id: "if_1", scope: "GENERAL", eventId: null, name: "Synth Volunteer Interest", status: "OPEN", ...sealed },
      { id: "if_event", scope: "EVENT", eventId: "ev_1", name: "Synth Event Survey", status: "OPEN", ...sealed },
    ],
    clubFormTemplate: [
      { id: "cf_1", key: "synth-permission-slip", name: "Synth Permission Slip", enabled: true, sortOrder: 1, ...sealed },
      { id: "cf_2", key: "synth-medical", name: "Synth Medical Form", enabled: false, sortOrder: 2, ...sealed },
    ],
    honor: [
      { id: "h_1", code: "SYN-1", name: "Synth Birds", category: "NATURE", isActive: true, ...sealed },
      { id: "h_2", code: "SYN-2", name: "Synth Retired Craft", category: null, isActive: false, ...sealed },
    ],
    calendarEntry: [
      { id: "c_1", title: "Synth Board Meeting", startsOn: "2026-12-07", endsOn: "2026-12-07", sourceRemovedAt: null, location: "sealed-place", ...sealed },
      { id: "c_gone", title: "Synth Removed Item", startsOn: "2026-12-08", endsOn: "2026-12-08", sourceRemovedAt: new Date("2026-11-01T00:00:00Z"), ...sealed },
    ],
    newClubApplication: [
      { id: "a_1", clubName: "Synth Eagles Pathfinders", status: "PENDING", createdAt: new Date("2026-11-20T00:00:00Z"), ...sealed },
      { id: "a_2", clubName: "Synth Owls Adventurers", status: "DECLINED", createdAt: new Date("2026-11-10T00:00:00Z"), ...sealed },
    ],
    conferenceClubOrder: [
      { id: "o_1", status: "SUBMITTED", submittedAt: new Date("2026-12-02T20:00:00Z"), club: { name: "Synth Hawks Club" }, itemsTotalCents: 1234, ...sealed },
    ],
  };
});

const recordsFor = async (viewer: { id: string; globalRole: string | null }, query = "synth") => (await searchStaffRecords(viewer, query, now)).records;
const ids = async (viewer: { id: string; globalRole: string | null }, query = "synth") => (await recordsFor(viewer, query)).items.map((item) => item.id).sort();
const readKinds = () => [...new Set(database.calls.map((call) => call.kind))].sort();

describe("who gets which kind", () => {
  it("system administrator: every kind", async () => {
    database.tables.clubFormTemplate = [];
    database.tables.honor = [];
    expect(await ids(sysadmin)).toEqual(["a_1", "a_2", "c_1", "if_1", "o_1"]);
    expect(readKinds()).toEqual(["calendarEntry", "clubFormTemplate", "conferenceClubOrder", "honor", "informationForm", "newClubApplication"]);
  });

  it("system administrator: with one match in each of the six kinds, the first five in kind order show and the group says there is more", async () => {
    database.tables.clubFormTemplate = database.tables.clubFormTemplate.slice(0, 1);
    database.tables.honor = database.tables.honor.slice(0, 1);
    database.tables.newClubApplication = database.tables.newClubApplication.slice(0, 1);
    const result = await recordsFor(sysadmin);
    expect(result.items.map((item) => item.kind)).toEqual(["Information form", "Club form", "Honor", "Calendar", "Club application"]);
    expect(result.more).toBe(true);
  });

  it("Clubs Administrator: club forms, honors, applications and orders; never information forms or the calendar", async () => {
    const result = await recordsFor(clubsAdmin);
    expect(new Set(result.items.map((item) => item.kind))).toEqual(new Set(["Club form", "Honor", "Club application", "Club order"]));
    expect(readKinds()).toEqual(["clubFormTemplate", "conferenceClubOrder", "honor", "newClubApplication"]);
    expect(prisma.informationForm.findMany).not.toHaveBeenCalled();
    expect(prisma.calendarEntry.findMany).not.toHaveBeenCalled();
  });

  it("ordinary event staff, a former Clubs Administrator and anyone else: nothing, and no record query runs", async () => {
    database.clubsAdmins.clear();
    for (const viewer of [eventStaff, clubsAdmin]) expect(await recordsFor(viewer)).toEqual({ items: [], more: false, seeAllHref: null });
    expect(database.calls).toEqual([]);
  });

  it("information forms are the general ones only, never an event's own", async () => {
    const result = await recordsFor(sysadmin, "synth survey");
    expect(result.items).toEqual([]);
    const found = await recordsFor(sysadmin, "volunteer");
    expect(found.items.map((item) => item.id)).toEqual(["if_1"]);
    expect(JSON.stringify(database.calls.find((call) => call.kind === "informationForm")?.where)).toContain('"scope":"GENERAL"');
  });

  it("a calendar entry gone from its feed is left out", async () => {
    expect((await recordsFor(sysadmin, "removed")).items).toEqual([]);
  });

  it("puts each page's rule inside the query, not after it", async () => {
    await recordsFor(sysadmin, "synth");
    const wheres = Object.fromEntries(database.calls.map((call) => [call.kind, JSON.stringify(call.where)]));
    expect(wheres.informationForm).toContain('"scope":"GENERAL"');
    expect(wheres.calendarEntry).toContain('"sourceRemovedAt":null');
    expect(wheres.conferenceClubOrder).toContain('"club":{"is"');
  });
});

describe("what a result holds", () => {
  it("returns only the allowed fields, with the title and where it lives in words", async () => {
    const result = await recordsFor(sysadmin);
    for (const item of result.items) expect(Object.keys(item).sort()).toEqual([...STAFF_SEARCH_RECORD_FIELDS].sort());
    const byId = async (query: string, id: string) => (await recordsFor(sysadmin, query)).items.find((item) => item.id === id);
    expect(await byId("volunteer", "if_1")).toEqual({ id: "if_1", kind: "Information form", title: "Synth Volunteer Interest", where: "Information form · Open", href: "/admin/information-forms/if_1" });
    expect(await byId("permission", "synth-permission-slip")).toEqual({ id: "synth-permission-slip", kind: "Club form", title: "Synth Permission Slip", where: "Club form · On", href: "/admin/club-forms/synth-permission-slip" });
    expect((await byId("medical", "synth-medical"))?.where).toBe("Club form · Off");
    expect(await byId("birds", "h_1")).toEqual({ id: "h_1", kind: "Honor", title: "Synth Birds", where: "Honor · Nature", href: "/admin/honors/h_1" });
    expect((await byId("retired", "h_2"))?.where).toBe("Honor · Inactive");
    expect(await byId("board", "c_1")).toEqual({ id: "c_1", kind: "Calendar", title: "Synth Board Meeting", where: "Calendar · Dec 7, 2026", href: "/admin/calendar?q=Synth+Board+Meeting&time=all" });
    expect(await byId("eagles", "a_1")).toEqual({ id: "a_1", kind: "Club application", title: "Synth Eagles Pathfinders", where: "Club application · Waiting", href: "/admin/clubs/applications?application=a_1" });
    expect((await byId("owls", "a_2"))?.where).toBe("Club application · Declined");
    expect(await byId("hawks", "o_1")).toEqual({ id: "o_1", kind: "Club order", title: "Synth Hawks Club", where: "Club order · Submitted · Dec 2, 2026", href: "/admin/club-supplies/conference-orders" });
    expect(JSON.stringify(result)).not.toMatch(/sealed/i);
  });

  it("pins every select: titles and the words that describe them, never an answer, response, note, message, description or personal column", async () => {
    await recordsFor(sysadmin);
    const bySelect = Object.fromEntries(database.calls.map((call) => [call.kind, call.select]));
    expect(bySelect).toEqual({
      informationForm: STAFF_SEARCH_RECORD_SELECTS.informationForm,
      clubFormTemplate: STAFF_SEARCH_RECORD_SELECTS.clubForm,
      honor: STAFF_SEARCH_RECORD_SELECTS.honor,
      calendarEntry: STAFF_SEARCH_RECORD_SELECTS.calendarEntry,
      newClubApplication: STAFF_SEARCH_RECORD_SELECTS.clubApplication,
      conferenceClubOrder: STAFF_SEARCH_RECORD_SELECTS.clubOrder,
    });
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.informationForm).sort()).toEqual(["id", "name", "status"]);
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.clubForm).sort()).toEqual(["enabled", "key", "name"]);
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.honor).sort()).toEqual(["category", "id", "isActive", "name"]);
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.calendarEntry).sort()).toEqual(["id", "startsOn", "title"]);
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.clubApplication).sort()).toEqual(["clubName", "id", "status"]);
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.clubOrder).sort()).toEqual(["club", "id", "status", "submittedAt"]);
    expect(Object.keys(STAFF_SEARCH_RECORD_SELECTS.clubOrder.club.select)).toEqual(["name"]);
    const text = JSON.stringify(STAFF_SEARCH_RECORD_SELECTS);
    expect(text).not.toMatch(/answer|response|note|message|description|definition|director|pastor|applicant|email|phone|address|signature|decline|attachment|lines|reason|location|slug|submission/i);
    for (const name of STAFF_SEARCH_RECORD_FIELDS) expect(name).not.toMatch(/answer|response|note|message|description|email|phone|director|applicant/i);
  });

  it("matches the title or name only, never what is written inside", async () => {
    for (const query of ["sealed-answer", "sealed-note", "sealed-message", "sealed-description", "sealed-place", "Sealed Person", "sealed@example.org", "Sealed Pastor", "sealed-reason", "sealed-slug"]) {
      expect((await recordsFor(sysadmin, query)).items).toEqual([]);
    }
    // The columns the filters name (not the typed words): titles and names only.
    const columns = (value: unknown): string[] => (value && typeof value === "object" ? Object.entries(value).flatMap(([key, inner]) => [key, ...columns(inner)]) : []);
    const named = new Set(database.calls.flatMap((call) => columns(call.where)).filter((name) => !/^\d+$/.test(name)));
    expect([...named].sort()).toEqual(["AND", "club", "clubName", "contains", "eventId", "is", "mode", "name", "scope", "sourceRemovedAt", "title"]);
  });

  it("an application is matched by the proposed club's name, not by who applied", async () => {
    expect(await ids(clubsAdmin, "eagles")).toEqual(["a_1"]);
    expect(await ids(clubsAdmin, "Sealed")).toEqual([]);
    expect(JSON.stringify(database.calls.find((call) => call.kind === "newClubApplication")?.where)).toContain("clubName");
  });

  it("an order is matched by the club's name and shows no line or amount", async () => {
    expect(await ids(clubsAdmin, "hawks")).toEqual(["o_1"]);
    expect(JSON.stringify(await recordsFor(clubsAdmin, "hawks"))).not.toMatch(/1234|1,234|sealed/);
  });
});

describe("the words", () => {
  it("every word must match, case does not matter", async () => {
    expect(await ids(sysadmin, "BOARD synth")).toEqual(["c_1"]);
    expect(await ids(sysadmin, "board hawks")).toEqual([]);
  });

  it("passes % _ and backslash escaped, so they are only literal text", async () => {
    await recordsFor(sysadmin, "Synth_%");
    const where = JSON.stringify(database.calls.map((call) => call.where));
    expect(where).toContain("Synth\\\\_\\\\%");
    expect(where).not.toMatch(/Synth_%/);
    expect(await ids(sysadmin, "%%%")).toEqual([]);
    expect(await ids(sysadmin, "s_nth")).toEqual([]);
  });
});

describe("limits and the dropdown group", () => {
  it("asks for one more than the limit from each kind, shows the limit, and says there is more", async () => {
    database.tables.honor = Array.from({ length: STAFF_SEARCH_GROUP_LIMIT + 3 }, (_, index) => ({ id: `h_${index}`, name: `Synth Honor ${index}`, category: "NATURE", isActive: true }));
    const result = await recordsFor(clubsAdmin, "synth");
    expect(database.calls.every((call) => call.take === STAFF_SEARCH_GROUP_LIMIT + 1)).toBe(true);
    expect(result.items).toHaveLength(STAFF_SEARCH_GROUP_LIMIT);
    expect(result.more).toBe(true);
    expect(result.seeAllHref).toBe("/search?q=synth&type=records");
  });

  it("one kind with many matches does not push the other kinds out of the rows", async () => {
    database.tables.honor = Array.from({ length: 12 }, (_, index) => ({ id: `h_${index}`, name: `Synth Honor ${index}`, category: "NATURE", isActive: true }));
    const kinds = (await recordsFor(clubsAdmin, "synth")).items.map((item) => item.kind);
    expect(new Set(kinds)).toEqual(new Set(["Club form", "Honor", "Club application", "Club order"]));
  });

  it("interleaves in kind order, one from each in turn", () => {
    expect(interleaveRecords([["a1", "a2", "a3"], [], ["c1"], ["d1", "d2"]])).toEqual(["a1", "c1", "d1", "a2", "d2", "a3"]);
    expect(interleaveRecords([])).toEqual([]);
  });

  it("lists every kind once, in the order the group interleaves them", () => {
    expect([...staffSearchRecordKinds]).toEqual(["Information form", "Club form", "Honor", "Calendar", "Club application", "Club order"]);
  });
});

describe("the dropdown row", () => {
  it("is one 'Other records' group that shows only when it has matches, each row with a kind badge and its where words", async () => {
    const { staffRecordSearch, buildResultLayout } = await import("@/components/destination-search-model");
    const result = await searchStaffRecords(sysadmin, "board", now);
    const group = staffRecordSearch.groups(result).find((entry) => entry.key === "records")!;
    expect(group.heading).toBe("Other records");
    expect(group.entries.map((entry) => [entry.label, entry.badge, entry.badgeSpoken, entry.description, entry.href])).toEqual([
      ["Synth Board Meeting", "Calendar", "Calendar entry", "Calendar · Dec 7, 2026", "/admin/calendar?q=Synth+Board+Meeting&time=all"],
    ]);
    const empty = await searchStaffRecords(sysadmin, "zzzz", now);
    const layout = buildResultLayout({ pages: [], hasQuery: true, records: { enabled: true, result: empty } });
    expect(layout.sections?.map((section) => section.id)).not.toContain("records");
    expect(buildResultLayout({ pages: [], hasQuery: true, records: { enabled: true, result } }).sections?.map((section) => section.id)).toEqual(["records"]);
  });
});
