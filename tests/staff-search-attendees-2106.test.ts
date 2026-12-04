import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Attendees in the header search (#2106): each viewer type's scope, the field list, the 3-letter minimum, confirmation code
 * prefixes, cancelled and draft registrations, the audit entry on open, and the open route's rules. The mocked database
 * applies the `where` the service sends to synthetic rows, so a row outside a viewer's scope is only absent if the query
 * excluded it. Synthetic names only.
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
  if ("has" in c) return Array.isArray(value) && value.includes(c.has);
  if ("some" in c) return Array.isArray(value) && value.some((item) => matches(c.some as Row, item as Row));
  if ("startsWith" in c) return typeof value === "string" && value.toLowerCase().startsWith(String(c.startsWith).toLowerCase());
  if ("contains" in c) return typeof value === "string" && value.toLowerCase().includes(String(c.contains).toLowerCase());
  if ("is" in c) return Boolean(value) && matches(c.is as Row, value as Row);
  return matches(c, (value ?? {}) as Row);
}

const membership = (userId: string, role: string, extra: Row = {}) => ({ userId, role, status: "ACTIVE", permissions: [], ...extra });
const event = (id: string, name: string, extra: Row = {}): Row => ({
  id, name, audience: "GENERAL", archivedAt: null, isBillingContainer: false, memberships: [],
  startsAt: new Date("2027-07-14T15:00:00.000Z"), endsAt: new Date("2027-07-17T15:00:00.000Z"), timezone: "America/Chicago", ...extra,
});
const attendee = (id: string, first: string, last: string, ev: Row, extra: { status?: string; code?: string; registrationId?: string; anonymizedAt?: Date | null } = {}): Row => ({
  id,
  event: ev,
  person: { firstName: first, lastName: last, anonymizedAt: extra.anonymizedAt ?? null },
  registration: { id: extra.registrationId ?? `reg_${id}`, status: extra.status ?? "CONFIRMED", confirmationCode: extra.code ?? `REG-${id.toUpperCase().padEnd(8, "0")}` },
  eventId: ev.id,
  registrationId: extra.registrationId ?? `reg_${id}`,
  // Fields a leaking select could expose; the service must never ask for them.
  profileSnapshot: { sealedBirthDate: "sealed" }, formResponses: { allergy: "sealed" },
});

const database = vi.hoisted(() => ({
  attendees: [] as Row[], calls: [] as { where: Row; select: Row; take: number }[], membershipCalls: 0,
  ignoreTake: false, marked: [] as string[], read: [] as string[], clubsAdmins: new Set<string>(), audits: [] as Row[],
}));

const prisma = {
  registrationAttendee: {
    findMany: vi.fn(async (args: { where: Row; select: Row; take: number }) => {
      database.calls.push(args);
      const found = database.attendees.filter((row) => matches(args.where, row));
      const rows = database.ignoreTake ? found : found.slice(0, args.take);
      database.read = rows.map((row) => row.id as string);
      return rows;
    }),
    findFirst: vi.fn(async (args: { where: Row }) => database.attendees.find((row) => matches(args.where, row)) ?? null),
  },
  eventMembership: {
    findFirst: vi.fn(async (args: { where: Row }) => {
      database.membershipCalls += 1;
      const rows = database.attendees.flatMap((row) => ((row.event as Row).memberships as Row[]).map((m) => ({ ...m, event: row.event })));
      return rows.find((row) => matches(args.where, row)) ? { id: "m" } : null;
    }),
  },
  organization: { findMany: vi.fn(async () => []) },
  event: { findMany: vi.fn(async () => []) },
  user: { findMany: vi.fn(async () => []) },
  attendeeAccount: { findMany: vi.fn(async () => []) },
  clubRosterMember: { findMany: vi.fn(async () => []) },
  invoice: { findMany: vi.fn(async () => []) },
  payment: { findMany: vi.fn(async () => []) },
  informationForm: { findMany: vi.fn(async () => []) },
  clubFormTemplate: { findMany: vi.fn(async () => []) },
  honor: { findMany: vi.fn(async () => []) },
  calendarEntry: { findMany: vi.fn(async () => []) },
  newClubApplication: { findMany: vi.fn(async () => []) },
  conferenceClubOrder: { findMany: vi.fn(async () => []) },
  clubsAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (database.clubsAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  youthAdministratorGrant: { findFirst: vi.fn(async () => null) },
  siteContentEditorGrant: { findFirst: vi.fn(async () => null) },
  auditLog: { create: vi.fn(async (args: { data: Row }) => { database.audits.push(args.data); return args.data; }) },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/events/repository", () => ({ eventAccessFilter: vi.fn(async () => ({ id: "none" })) }));

import { STAFF_SEARCH_ATTENDEE_FIELDS, STAFF_SEARCH_ATTENDEE_SELECT, STAFF_SEARCH_GROUP_LIMIT, staffSearchTermsAllowed } from "@/modules/staff-search/domain";
import { rolesThatViewPeople, searchStaffRecords } from "@/modules/staff-search/service";
import { openAttendeeFromSearch } from "@/modules/staff-search/attendee-open";
vi.mock("@/lib/clubs-administrator-access-record", () => ({ recordClubsAdministratorAccess: (userId: string, eventId: string) => { database.marked.push(`${userId}:${eventId}`); } }));

import { rolePermissions } from "@/modules/access/permissions";

const now = new Date("2027-02-01T12:00:00.000Z");
const sysadmin = { id: "u_sys", globalRole: "SYSTEM_ADMIN" };
const registrar = { id: "u_registrar", globalRole: null };
const finance = { id: "u_finance", globalRole: null };
const checkIn = { id: "u_checkin", globalRole: null };
const readOnly = { id: "u_readonly", globalRole: null };
const readOnlyPlus = { id: "u_readonly_plus", globalRole: null };
const comms = { id: "u_comms", globalRole: null };
const kitchen = { id: "u_kitchen", globalRole: null };
const formerRegistrar = { id: "u_former", globalRole: null };
const clubsAdmin = { id: "u_clubsadmin", globalRole: null };
const nobody = { id: "u_nobody", globalRole: null };

const evOpen = event("ev_open", "Synth Camp Meeting 2027", {
  memberships: [
    membership(registrar.id, "REGISTRATION_MANAGER"), membership(finance.id, "FINANCE_MANAGER"), membership(checkIn.id, "CHECK_IN_STAFF"),
    membership(readOnly.id, "READ_ONLY_STAFF"), membership(readOnlyPlus.id, "READ_ONLY_STAFF", { permissions: ["VIEW_SENSITIVE_DATA"] }),
    membership(comms.id, "COMMUNICATIONS_MANAGER"), membership(kitchen.id, "KITCHEN_STAFF"),
    membership(formerRegistrar.id, "REGISTRATION_MANAGER", { status: "INACTIVE" }),
  ],
});
const evOther = event("ev_other", "Synth Retreat 2027", { memberships: [membership("u_someone_else", "EVENT_ADMIN")] });
const evClub = event("ev_club", "Synth Camporee 2027", { audience: "CLUB" });
const evClubReadOnly = event("ev_club_ro", "Synth Club Training 2027", { audience: "CLUB", memberships: [membership(clubsAdmin.id, "READ_ONLY_STAFF")] });
const evArchived = event("ev_old", "Synth Archive 2027", { archivedAt: new Date("2027-01-01T00:00:00Z"), memberships: [membership(registrar.id, "REGISTRATION_MANAGER")] });
const evBilling = event("ev_billing", "Synth Billing 2027", { isBillingContainer: true, memberships: [membership(registrar.id, "REGISTRATION_MANAGER")] });

beforeEach(() => {
  vi.clearAllMocks();
  database.calls.length = 0;
  database.membershipCalls = 0;
  database.ignoreTake = false;
  database.audits.length = 0;
  database.marked.length = 0;
  database.clubsAdmins = new Set([clubsAdmin.id]);
  database.attendees = [
    attendee("a_open", "Mara", "Quillby", evOpen),
    attendee("a_other", "Marbel", "Fennick", evOther),
    attendee("a_club", "Marta", "Pell", evClub),
    attendee("a_club_ro", "Marvin", "Oakley", evClubReadOnly),
    attendee("a_archived", "Marley", "Cobb", evArchived),
    attendee("a_billing", "Marlon", "Voss", evBilling),
  ];
});

const ids = (group: { items: { id: string }[] }) => group.items.map((item) => item.id).sort();
const readBy = async (viewer: { id: string; globalRole: string | null }, query = "mar") => {
  database.ignoreTake = true;
  await searchStaffRecords(viewer, query, now);
  return [...database.read].sort();
};

describe("who gets which rows", () => {
  it("the roles that view people are derived from the role table, not listed by hand", () => {
    expect([...rolesThatViewPeople].sort()).toEqual(["CHECK_IN_STAFF", "EVENT_ADMIN", "FINANCE_MANAGER", "REGISTRATION_MANAGER"]);
    for (const role of rolesThatViewPeople) expect(rolePermissions[role]).toContain("VIEW_SENSITIVE_DATA");
  });

  it("system administrator: every event that is not archived and not the billing container", async () => {
    expect(await readBy(sysadmin)).toEqual(["a_club", "a_club_ro", "a_open", "a_other"]);
  });

  it.each([["registration manager", registrar], ["finance manager", finance], ["check-in staff", checkIn]])("%s: only the event they are assigned to", async (_name, viewer) => {
    expect(await readBy(viewer)).toEqual(["a_open"]);
  });

  it("read-only staff with the extra people grant: that event", async () => {
    expect(await readBy(readOnlyPlus)).toEqual(["a_open"]);
  });

  it.each([["read-only staff", readOnly], ["communications manager", comms], ["kitchen-only staff", kitchen], ["a former (inactive) registrar", formerRegistrar], ["nobody", nobody]])("%s: nothing, and no registration query runs", async (_name, viewer) => {
    const result = await searchStaffRecords(viewer, "mar", now);
    expect(result.attendees).toEqual({ items: [], more: false, seeAllHref: null });
    expect(prisma.registrationAttendee.findMany).not.toHaveBeenCalled();
  });

  it("an event admin on an archived event sees nothing there", async () => {
    // The registrar is assigned on the archived and billing events too; neither is read.
    expect(await readBy(registrar)).not.toEqual(expect.arrayContaining(["a_archived"]));
    expect(await readBy(registrar)).not.toEqual(expect.arrayContaining(["a_billing"]));
  });

  it("Clubs Administrator: every club event (and the events they are assigned to), never other events", async () => {
    expect(await readBy(clubsAdmin)).toEqual(["a_club", "a_club_ro"]);
  });

  it("a revoked Clubs Administrator grant is no scope", async () => {
    database.clubsAdmins.clear();
    const result = await searchStaffRecords(clubsAdmin, "mar", now);
    expect(result.attendees.items).toEqual([]);
    expect(prisma.registrationAttendee.findMany).not.toHaveBeenCalled();
  });

  it("puts the scope inside the query", async () => {
    await searchStaffRecords(registrar, "mar", now);
    const where = JSON.stringify(database.calls[0].where);
    expect(where).toContain('"userId":"u_registrar"');
    expect(where).toContain('"status":"ACTIVE"');
    expect(where).toContain('"has":"VIEW_SENSITIVE_DATA"');
    expect(where).toContain('"archivedAt":null');
    expect(where).toContain('"isBillingContainer":false');
    expect(where).toContain('"anonymizedAt":null');
  });
});

describe("what a result holds", () => {
  it("selects only the allowed columns and returns only the allowed fields", async () => {
    const result = await searchStaffRecords(sysadmin, "mara", now);
    expect(result.attendees.items).toEqual([{
      id: "a_open", name: "Mara Quillby", registrationId: "reg_a_open", eventId: "ev_open", eventName: "Synth Camp Meeting 2027",
      startsAt: "2027-07-14T15:00:00.000Z", endsAt: "2027-07-17T15:00:00.000Z", timezone: "America/Chicago", status: "Confirmed",
      href: "/api/staff/search/open/attendee/a_open",
    }]);
    expect(Object.keys(result.attendees.items[0]).sort()).toEqual([...STAFF_SEARCH_ATTENDEE_FIELDS].sort());
    expect(database.calls[0].select).toEqual(STAFF_SEARCH_ATTENDEE_SELECT);
    expect(Object.keys(STAFF_SEARCH_ATTENDEE_SELECT).sort()).toEqual(["event", "id", "person", "registration"]);
    expect(Object.keys(STAFF_SEARCH_ATTENDEE_SELECT.person.select).sort()).toEqual(["firstName", "lastName"]);
    expect(Object.keys(STAFF_SEARCH_ATTENDEE_SELECT.registration.select).sort()).toEqual(["id", "status"]);
    expect(Object.keys(STAFF_SEARCH_ATTENDEE_SELECT.event.select).sort()).toEqual(["endsAt", "id", "name", "startsAt", "timezone"]);
    expect(JSON.stringify(result)).not.toMatch(/sealed|allergy|birth|confirmationCode|REG-/i);
    for (const name of STAFF_SEARCH_ATTENDEE_FIELDS) expect(name).not.toMatch(/birth|age$|grade|guardian|address|phone|email|photo|health|note|snapshot|response|payment|balance|code/i);
  });

  it("uses the status words the staff pages use", async () => {
    database.attendees = [attendee("a_w", "Wanda", "Waitly", evOpen, { status: "WAITLISTED" }), attendee("a_s", "Wanda", "Submitly", evOpen, { status: "SUBMITTED" })];
    const words = Object.fromEntries((await searchStaffRecords(sysadmin, "wanda", now)).attendees.items.map((item) => [item.id, item.status]));
    expect(words).toEqual({ a_w: "Waitlisted", a_s: "Submitted" });
  });
});

describe("the 3-letter minimum and words", () => {
  it("returns nothing, and reads nothing, when no word has 3 letters", async () => {
    for (const query of ["ma", "a b", "12", "m.", "ma qu"]) expect((await searchStaffRecords(sysadmin, query, now)).attendees.items).toEqual([]);
    expect(prisma.registrationAttendee.findMany).not.toHaveBeenCalled();
    expect(database.membershipCalls).toBe(0);
    expect((await searchStaffRecords(sysadmin, "mar", now)).attendees.items.length).toBeGreaterThan(0);
  });

  it("is the same rule as club members", () => {
    expect(staffSearchTermsAllowed(["ma", "qui"])).toBe(true);
    expect(staffSearchTermsAllowed(["ma", "qu"])).toBe(false);
  });

  it("needs every word to match a name; a short word only narrows", async () => {
    expect(ids((await searchStaffRecords(sysadmin, "mara quillby", now)).attendees)).toEqual(["a_open"]);
    expect(ids((await searchStaffRecords(sysadmin, "mara qu", now)).attendees)).toEqual(["a_open"]);
    expect((await searchStaffRecords(sysadmin, "mara fennick", now)).attendees.items).toEqual([]);
  });

  it("never finds an anonymised person", async () => {
    database.attendees.push(attendee("a_anon", "Marnie", "Hale", evOpen, { anonymizedAt: new Date("2026-06-01T00:00:00Z") }));
    expect(ids((await searchStaffRecords(sysadmin, "marnie", now)).attendees)).toEqual([]);
  });
});

describe("confirmation codes", () => {
  beforeEach(() => {
    database.attendees = [
      attendee("a_one", "Zed", "Alpha", evOpen, { code: "REG-AB12CD34" }),
      attendee("a_two", "Yan", "Beta", evOpen, { code: "REG-FF99EE00" }),
    ];
  });

  it("an exact code or the start of one finds the registration, in any letter case", async () => {
    expect(ids((await searchStaffRecords(sysadmin, "REG-AB12CD34", now)).attendees)).toEqual(["a_one"]);
    expect(ids((await searchStaffRecords(sysadmin, "reg-ab12", now)).attendees)).toEqual(["a_one"]);
  });

  it("never matches the middle or end of a code", async () => {
    expect((await searchStaffRecords(sysadmin, "AB12CD34", now)).attendees.items).toEqual([]);
    expect((await searchStaffRecords(sysadmin, "ab12cd", now)).attendees.items).toEqual([]);
    const where = JSON.stringify(database.calls.map((call) => call.where));
    expect(where).toContain('"startsAt"'.replace("startsAt", "startsWith"));
    expect(where).not.toMatch(/"confirmationCode":\{"contains"/);
  });

  it("a short word such as REG- is not tried as a code, so it does not list every registration", async () => {
    expect((await searchStaffRecords(sysadmin, "REG-", now)).attendees.items).toEqual([]);
    expect((await searchStaffRecords(sysadmin, "reg", now)).attendees.items).toEqual([]);
  });

  it("a code only finds registrations in the viewer's scope", async () => {
    database.attendees.push(attendee("a_hidden", "Xan", "Gamma", evOther, { code: "REG-ZZ00ZZ00" }));
    expect((await searchStaffRecords(registrar, "REG-ZZ00ZZ00", now)).attendees.items).toEqual([]);
    expect(ids((await searchStaffRecords(sysadmin, "REG-ZZ00ZZ00", now)).attendees)).toEqual(["a_hidden"]);
  });
});

describe("cancelled and draft registrations", () => {
  beforeEach(() => {
    database.attendees = [
      attendee("a_ok", "Pina", "Active", evOpen),
      attendee("a_cancelled", "Pina", "Cancelled", evOpen, { status: "CANCELLED" }),
      attendee("a_draft", "Pina", "Drafty", evOpen, { status: "DRAFT" }),
    ];
  });

  it("cancelled are hidden by default and drafts never show", async () => {
    expect(ids((await searchStaffRecords(sysadmin, "pina", now)).attendees)).toEqual(["a_ok"]);
  });

  it("cancelled show when the search asks; drafts still do not", async () => {
    const result = await searchStaffRecords(sysadmin, "pina", now, { includeCancelled: true });
    expect(ids(result.attendees)).toEqual(["a_cancelled", "a_ok"]);
    expect(result.attendees.items.find((item) => item.id === "a_cancelled")?.status).toBe("Cancelled");
  });
});

describe("limit and See all", () => {
  beforeEach(() => {
    database.attendees = Array.from({ length: 8 }, (_, index) => attendee(`a_${index}`, `Pine${index}`, "Person", evOpen));
  });

  it("reads one more than the limit, orders by name and reports more", async () => {
    const result = await searchStaffRecords(sysadmin, "pine", now);
    expect(result.attendees.items).toHaveLength(STAFF_SEARCH_GROUP_LIMIT);
    expect(result.attendees.more).toBe(true);
    expect(database.calls[0].take).toBe(STAFF_SEARCH_GROUP_LIMIT + 1);
    expect(database.calls[0]).toMatchObject({ take: STAFF_SEARCH_GROUP_LIMIT + 1 });
    expect(JSON.stringify((database.calls[0] as unknown as { orderBy: unknown }).orderBy)).toBe('[{"person":{"lastName":"asc"}},{"person":{"firstName":"asc"}},{"id":"asc"}]');
  });

  it("offers no See all link yet, even when every match is in one event (the full results page, #2109, supplies it)", async () => {
    expect((await searchStaffRecords(sysadmin, "pine", now)).attendees.seeAllHref).toBeNull();
  });

  it("offers no See all when nothing more matches", async () => {
    database.attendees = database.attendees.slice(0, 3);
    const result = await searchStaffRecords(sysadmin, "pine", now);
    expect(result.attendees.more).toBe(false);
    expect(result.attendees.seeAllHref).toBeNull();
  });
});

describe("opening an attendee from search", () => {
  it("writes one audit entry (who, which attendee, event and registration) and returns the People page with the registration", async () => {
    const path = await openAttendeeFromSearch(registrar, "a_open");
    expect(path).toBe("/people?event=ev_open&registration=reg_a_open");
    expect(database.audits).toHaveLength(1);
    expect(database.audits[0]).toMatchObject({
      actorUserId: "u_registrar", eventId: "ev_open", action: "ATTENDEE_OPENED_FROM_SEARCH", entityType: "RegistrationAttendee", entityId: "a_open",
      metadata: { eventId: "ev_open", registrationId: "reg_a_open" },
    });
    expect(JSON.stringify(database.audits[0])).not.toMatch(/Mara|Quillby|mar\b/);
  });

  it("every open is audited, an adult's as well", async () => {
    await openAttendeeFromSearch(sysadmin, "a_open");
    await openAttendeeFromSearch(sysadmin, "a_open");
    expect(database.audits).toHaveLength(2);
  });

  it("opens a cancelled registration (the full results page can list one) but never a draft", async () => {
    database.attendees.push(attendee("a_cancelled", "Pina", "Cancelled", evOpen, { status: "CANCELLED" }), attendee("a_draft", "Pina", "Drafty", evOpen, { status: "DRAFT" }));
    expect(await openAttendeeFromSearch(sysadmin, "a_cancelled")).toBe("/people?event=ev_open&registration=reg_a_cancelled");
    expect(await openAttendeeFromSearch(sysadmin, "a_draft")).toBeNull();
  });

  it("a request from another site writes no entry and goes to the event's People page without the registration", async () => {
    expect(await openAttendeeFromSearch(sysadmin, "a_open", { sameOrigin: false })).toBe("/people?event=ev_open");
    expect(database.audits).toHaveLength(0);
    // Still nothing for someone who may not open it.
    expect(await openAttendeeFromSearch(nobody, "a_open", { sameOrigin: false })).toBeNull();
  });

  it.each([["read-only staff", readOnly], ["kitchen-only staff", kitchen], ["nobody", nobody], ["a registrar of another event", { id: "u_someone_else", globalRole: null }]])("%s: not found and no audit entry", async (_name, viewer) => {
    const outside = viewer.id === "u_someone_else" ? "a_club" : "a_open";
    expect(await openAttendeeFromSearch(viewer, outside)).toBeNull();
    expect(database.audits).toHaveLength(0);
  });

  it("an event outside the viewer's scope, an archived event, an unknown or malformed id: not found and not audited", async () => {
    expect(await openAttendeeFromSearch(registrar, "a_other")).toBeNull();
    for (const id of ["a_archived", "a_billing", "nope", "../x", ""]) expect(await openAttendeeFromSearch(sysadmin, id)).toBeNull();
    expect(database.audits).toHaveLength(0);
  });

  it("marks the audit row's role when access came only from the Clubs Administrator role", async () => {
    await openAttendeeFromSearch(clubsAdmin, "a_club");
    expect(database.marked).toEqual(["u_clubsadmin:ev_club"]);
    expect(database.audits).toHaveLength(1);
  });

  it("does not mark it for a system administrator, an event assignment, or a club event the viewer is assigned on", async () => {
    await openAttendeeFromSearch(sysadmin, "a_club");
    await openAttendeeFromSearch(registrar, "a_open");
    expect(database.marked).toEqual([]);
  });

  it("a Clubs Administrator opens club-event attendees only", async () => {
    expect(await openAttendeeFromSearch(clubsAdmin, "a_club")).toBe("/people?event=ev_club&registration=reg_a_club");
    expect(await openAttendeeFromSearch(clubsAdmin, "a_open")).toBeNull();
  });
});

describe("search words are literal text", () => {
  it.each(["ab%cd", "___xyz", "abc%", "100%_abc", "back\\slash"])("%s reaches the query escaped, for names", async (word) => {
    await searchStaffRecords(sysadmin, word, now);
    const where = JSON.stringify(database.calls[0].where);
    const escaped = word.replace(/[\\%_]/g, (c) => `\\${c}`);
    expect(where).toContain(JSON.stringify(escaped).slice(1, -1));
  });

  it("a confirmation code prefix is escaped too, so '_' and '%' match only themselves", async () => {
    database.attendees = [attendee("a_one", "Zed", "Alpha", evOpen, { code: "REG-AB12CD34" })];
    expect((await searchStaffRecords(sysadmin, "REG-AB__CD34", now)).attendees.items).toEqual([]);
    expect(JSON.stringify(database.calls.at(-1)!.where)).toContain('"startsWith":"REG-AB\\\\_\\\\_CD34"');
  });

  it("words with no real letters never search, whatever the symbols", async () => {
    for (const query of ["%%%", "___", "%_%_%", "a%b"]) expect((await searchStaffRecords(sysadmin, query, now)).attendees.items).toEqual([]);
    expect(prisma.registrationAttendee.findMany).not.toHaveBeenCalled();
  });
});

describe("site rule S12", () => {
  it("is written in docs/SITE-RULES.md", async () => {
    const fs = await import("node:fs");
    expect(fs.readFileSync("docs/SITE-RULES.md", "utf8")).toMatch(/\| S12 \| Exception to S2 for the header search's Attendees group \(#2106, Caleb, December 3, 2026\)/);
  });
});
