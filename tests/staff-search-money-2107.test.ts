import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Money in the header search (#2107): each viewer type's scope, the field list, invoice number and confirmation code prefixes
 * (never the middle), the minimum lengths, names with the 3-letter rule, escaped wildcards, state words, and that a viewer with no
 * finance access triggers no read. The mocked database applies the `where` the service sends to synthetic rows, so a row outside a
 * viewer's scope is only absent if the query excluded it. Synthetic data only.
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
  if ("not" in c) return value !== c.not && value !== undefined;
  if ("in" in c) return (c.in as unknown[]).includes(value);
  if ("has" in c) return Array.isArray(value) && value.includes(c.has);
  if ("some" in c) return Array.isArray(value) && value.some((item) => matches(c.some as Row, item as Row));
  if ("startsWith" in c) return typeof value === "string" && value.toLowerCase().startsWith(unescape(String(c.startsWith)).toLowerCase());
  if ("contains" in c) return typeof value === "string" && value.toLowerCase().includes(unescape(String(c.contains)).toLowerCase());
  if ("is" in c) return Boolean(value) && matches(c.is as Row, value as Row);
  return matches(c, (value ?? {}) as Row);
}

/** What the database does with the escape character: a backslash makes the next character literal. */
const unescape = (text: string) => text.replace(/\\([\\%_])/g, "$1");

const membership = (userId: string, role: string, extra: Row = {}) => ({ userId, role, status: "ACTIVE", permissions: [], ...extra });
const event = (id: string, name: string, extra: Row = {}): Row => ({ id, name, audience: "GENERAL", archivedAt: null, isBillingContainer: false, memberships: [], ...extra });

let clock = 0;
const invoice = (id: string, number: string, ev: Row, extra: { org?: string; title?: string; amount?: number; payments?: Row[]; versions?: Row[] } = {}): Row => ({
  id,
  createdAt: new Date(Date.UTC(2027, 0, 1, 0, 0, 0) + (clock += 1000)),
  baseNumber: number.replace(/-R\d+$/, ""),
  event: ev,
  versions: extra.versions ?? [{ status: "FINALIZED", revision: 0, number, amountDueCents: extra.amount ?? 50000, organizationName: extra.org ?? "Synth Valley Church", groupTitle: extra.title ?? extra.org ?? "Synth Valley Church" }],
  payments: extra.payments ?? [],
  // Columns a leaking select could expose; the service must never ask for them.
  snapshot: { lines: ["sealed"] }, contactEmail: "sealed@example.org",
});
const payment = (id: string, code: string, first: string, last: string, ev: Row, extra: { amount?: string; status?: string; regStatus?: string; refunds?: string[]; anonymizedAt?: Date | null } = {}): Row => ({
  id,
  createdAt: new Date(Date.UTC(2027, 0, 1, 0, 0, 0) + (clock += 1000)),
  amount: extra.amount ?? "150.00",
  status: extra.status ?? "SUCCEEDED",
  event: ev,
  registration: { id: `reg_${id}`, status: extra.regStatus ?? "CONFIRMED", confirmationCode: code, accountHolderPerson: { firstName: first, lastName: last, anonymizedAt: extra.anonymizedAt ?? null } },
  refunds: (extra.refunds ?? []).map((amount) => ({ amount })),
  // Fields a leaking select could expose.
  externalReference: "sq_sealed_token", idempotencyKey: "sealed", card: { last4: "4242" },
});

const database = vi.hoisted(() => ({
  invoices: [] as Row[], payments: [] as Row[], calls: [] as { kind: string; where: Row; select: Row; take: number }[],
  membershipCalls: 0, ignoreTake: false, clubsAdmins: new Set<string>(),
}));

const prisma = {
  invoice: {
    findMany: vi.fn(async (args: { where: Row; select: Row; take: number }) => {
      database.calls.push({ kind: "invoice", ...args });
      const found = database.invoices.filter((row) => matches(args.where, row));
      // The select's version filter: only the live finalized version, newest revision first.
      return (database.ignoreTake ? found : found.slice(0, args.take)).map((row) => ({
        ...row,
        versions: (row.versions as Row[]).filter((version) => version.status === "FINALIZED").sort((a, b) => Number(b.revision) - Number(a.revision)).slice(0, 1),
      }));
    }),
  },
  payment: {
    findMany: vi.fn(async (args: { where: Row; select: Row; take: number }) => {
      database.calls.push({ kind: "payment", ...args });
      const found = database.payments.filter((row) => matches(args.where, row));
      return database.ignoreTake ? found : found.slice(0, args.take);
    }),
  },
  eventMembership: {
    findFirst: vi.fn(async (args: { where: Row }) => {
      database.membershipCalls += 1;
      const events = [...database.invoices, ...database.payments].map((row) => row.event as Row);
      const rows = events.flatMap((ev) => (ev.memberships as Row[]).map((m) => ({ ...m, event: ev })));
      return rows.find((row) => matches(args.where, row)) ? { id: "m" } : null;
    }),
  },
  organization: { findMany: vi.fn(async () => []) },
  event: { findMany: vi.fn(async () => []) },
  user: { findMany: vi.fn(async () => []) },
  attendeeAccount: { findMany: vi.fn(async () => []) },
  clubRosterMember: { findMany: vi.fn(async () => []) },
  registrationAttendee: { findMany: vi.fn(async () => []) },
  informationForm: { findMany: vi.fn(async () => []) },
  clubFormTemplate: { findMany: vi.fn(async () => []) },
  honor: { findMany: vi.fn(async () => []) },
  calendarEntry: { findMany: vi.fn(async () => []) },
  newClubApplication: { findMany: vi.fn(async () => []) },
  conferenceClubOrder: { findMany: vi.fn(async () => []) },
  clubsAdministratorGrant: { findFirst: vi.fn(async (args: { where: { userId: string } }) => (database.clubsAdmins.has(args.where.userId) ? { id: "g" } : null)) },
  youthAdministratorGrant: { findFirst: vi.fn(async () => null) },
  siteContentEditorGrant: { findFirst: vi.fn(async () => null) },
};

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => prisma }));
vi.mock("@/modules/events/repository", () => ({ eventAccessFilter: vi.fn(async () => ({ id: "none" })) }));

import { STAFF_SEARCH_GROUP_LIMIT, STAFF_SEARCH_INVOICE_SELECT, STAFF_SEARCH_MONEY_FIELDS, STAFF_SEARCH_PAYMENT_SELECT, staffSearchPaymentState } from "@/modules/staff-search/domain";
import { rolesThatManageFinance, searchStaffRecords } from "@/modules/staff-search/service";
import { rolePermissions } from "@/modules/access/permissions";

const now = new Date("2027-02-01T12:00:00.000Z");
const sysadmin = { id: "u_sys", globalRole: "SYSTEM_ADMIN" };
const finance = { id: "u_finance", globalRole: null };
const eventAdmin = { id: "u_eventadmin", globalRole: null };
const registrar = { id: "u_registrar", globalRole: null };
const registrarPlus = { id: "u_registrar_plus", globalRole: null };
const formerFinance = { id: "u_former", globalRole: null };
const clubsAdmin = { id: "u_clubsadmin", globalRole: null };
const nobody = { id: "u_nobody", globalRole: null };

const evOpen = event("ev_open", "Synth Camp Meeting 2027", {
  memberships: [
    membership(finance.id, "FINANCE_MANAGER"), membership(eventAdmin.id, "EVENT_ADMIN"), membership(registrar.id, "REGISTRATION_MANAGER"),
    membership(registrarPlus.id, "REGISTRATION_MANAGER", { permissions: ["MANAGE_FINANCE"] }), membership(formerFinance.id, "FINANCE_MANAGER", { status: "INACTIVE" }),
  ],
});
const evOther = event("ev_other", "Synth Retreat 2027", { memberships: [membership("u_someone_else", "EVENT_ADMIN")] });
const evClub = event("ev_club", "Synth Camporee 2027", { audience: "CLUB" });
const evArchived = event("ev_old", "Synth Archive 2027", { archivedAt: new Date("2027-01-01T00:00:00Z"), memberships: [membership(finance.id, "FINANCE_MANAGER")] });
const evBilling = event("ev_billing", "Synth Billing 2027", { isBillingContainer: true, memberships: [membership(finance.id, "FINANCE_MANAGER")] });

beforeEach(() => {
  vi.clearAllMocks();
  database.calls.length = 0;
  database.membershipCalls = 0;
  database.ignoreTake = false;
  database.clubsAdmins = new Set([clubsAdmin.id]);
  database.invoices = [
    invoice("i_open", "SC27-0001", evOpen, { org: "Synth Valley Church" }),
    invoice("i_other", "SC27-0002", evOther, { org: "Synth Hilltop Church" }),
    invoice("i_club", "SC27-0003", evClub, { org: "Synth Pathfinder Club", title: "Synth Pathfinder Club" }),
    invoice("i_old", "SC26-0001", evArchived, { org: "Synth Valley Church" }),
    invoice("i_billing", "CO27-0001", evBilling, { org: "Synth Valley Church" }),
  ];
  database.payments = [
    payment("p_open", "REG-QUILLBY1", "Mara", "Quillby", evOpen),
    payment("p_other", "REG-FENNICK1", "Marbel", "Fennick", evOther),
    payment("p_club", "REG-PELLWOOD1", "Marta", "Pell", evClub),
    payment("p_old", "REG-COBBLEY1", "Marley", "Cobb", evArchived),
    payment("p_billing", "REG-VOSSTON1", "Marlon", "Voss", evBilling),
  ];
});

const ids = (group: { items: { id: string }[] }) => group.items.map((item) => item.id).sort();
const moneyFor = async (viewer: { id: string; globalRole: string | null }, query: string) => {
  database.ignoreTake = true;
  return ids((await searchStaffRecords(viewer, query, now)).money);
};
/** Matches every row by name or number: "mar" for payments, the shared "synth" for invoices. */
const both = async (viewer: { id: string; globalRole: string | null }) => [...(await moneyFor(viewer, "mar")), ...(await moneyFor(viewer, "synth"))].sort();

describe("who gets which rows", () => {
  it("the roles that manage finance are derived from the role table, not listed by hand", () => {
    expect([...rolesThatManageFinance].sort()).toEqual(["EVENT_ADMIN", "FINANCE_MANAGER"]);
    for (const role of rolesThatManageFinance) expect(rolePermissions[role]).toContain("MANAGE_FINANCE");
  });

  it("system administrator: every event that is not archived and not the billing container", async () => {
    expect(await both(sysadmin)).toEqual(["i_club", "i_open", "i_other", "p_club", "p_open", "p_other"]);
  });

  it.each([["finance manager", finance], ["event admin", eventAdmin], ["registration manager with an extra finance grant", registrarPlus]])("%s: only the event they are assigned to", async (_name, viewer) => {
    expect(await both(viewer)).toEqual(["i_open", "p_open"]);
  });

  it.each([["registration manager without finance", registrar], ["a former (inactive) finance manager", formerFinance], ["nobody", nobody]])("%s: nothing, and no invoice or payment query runs", async (_name, viewer) => {
    const result = await searchStaffRecords(viewer, "synth mar", now);
    expect(result.money).toEqual({ items: [], more: false, seeAllHref: null });
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
  });

  it("Clubs Administrator: club events only (they hold the Event Admin set there)", async () => {
    expect(await both(clubsAdmin)).toEqual(["i_club", "p_club"]);
  });

  it("a revoked Clubs Administrator grant is no scope", async () => {
    database.clubsAdmins.clear();
    expect((await searchStaffRecords(clubsAdmin, "synth", now)).money.items).toEqual([]);
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
  });

  it("puts the scope inside the query", async () => {
    await searchStaffRecords(finance, "synth", now);
    for (const call of database.calls) {
      const where = JSON.stringify(call.where);
      expect(where).toContain('"userId":"u_finance"');
      expect(where).toContain('"status":"ACTIVE"');
      expect(where).toContain('"has":"MANAGE_FINANCE"');
      expect(where).toContain('"archivedAt":null');
      expect(where).toContain('"isBillingContainer":false');
    }
    expect(database.calls.map((call) => call.kind).sort()).toEqual(["invoice", "payment"]);
  });
});

describe("what a result holds", () => {
  it("selects only the allowed columns and returns only the allowed fields", async () => {
    const result = await searchStaffRecords(sysadmin, "SC27-0001", now);
    expect(result.money.items).toEqual([{
      id: "i_open", kind: "Invoice", number: "SC27-0001", amountCents: 50000, state: "Unpaid", payer: "Synth Valley Church",
      eventId: "ev_open", eventName: "Synth Camp Meeting 2027", href: "/finance/invoices/i_open?event=ev_open",
    }]);
    expect(Object.keys(result.money.items[0]).sort()).toEqual([...STAFF_SEARCH_MONEY_FIELDS].sort());
    const paid = (await searchStaffRecords(sysadmin, "quillby", now)).money.items[0];
    expect(paid).toEqual({
      id: "p_open", kind: "Payment", number: "REG-QUILLBY1", amountCents: 15000, state: "Paid", payer: "Mara Quillby",
      eventId: "ev_open", eventName: "Synth Camp Meeting 2027", href: "/finance?event=ev_open&registration=reg_p_open",
    });
    expect(Object.keys(paid).sort()).toEqual([...STAFF_SEARCH_MONEY_FIELDS].sort());
    expect(JSON.stringify(result)).not.toMatch(/sealed|4242|last4|token|idempotency|snapshot|externalReference/i);
  });

  it("pins the selects", async () => {
    await searchStaffRecords(sysadmin, "synth", now);
    expect(database.calls.find((call) => call.kind === "invoice")?.select).toEqual(STAFF_SEARCH_INVOICE_SELECT);
    expect(database.calls.find((call) => call.kind === "payment")?.select).toEqual(STAFF_SEARCH_PAYMENT_SELECT);
    expect(Object.keys(STAFF_SEARCH_INVOICE_SELECT).sort()).toEqual(["baseNumber", "createdAt", "event", "id", "payments", "versions"]);
    expect(Object.keys(STAFF_SEARCH_INVOICE_SELECT.versions.select).sort()).toEqual(["amountDueCents", "groupTitle", "number"]);
    expect(Object.keys(STAFF_SEARCH_INVOICE_SELECT.payments.select).sort()).toEqual(["amountCents", "id", "kind", "reversesPaymentId"]);
    expect(Object.keys(STAFF_SEARCH_PAYMENT_SELECT).sort()).toEqual(["amount", "createdAt", "event", "id", "refunds", "registration"]);
    expect(Object.keys(STAFF_SEARCH_PAYMENT_SELECT.registration.select).sort()).toEqual(["accountHolderPerson", "confirmationCode", "id"]);
    expect(Object.keys(STAFF_SEARCH_PAYMENT_SELECT.refunds.select)).toEqual(["amount"]);
    for (const name of STAFF_SEARCH_MONEY_FIELDS) expect(name).not.toMatch(/card|brand|last4|expir|token|idempotency|attempt|snapshot|external|reference|email|phone/i);
  });

  it("shows the live version's number and the revision form", async () => {
    database.invoices = [invoice("i_rev", "SC27-0004-R1", evOpen, { versions: [
      { status: "SUPERSEDED", revision: 0, number: "SC27-0004", amountDueCents: 10000, organizationName: "Synth Valley Church", groupTitle: "x" },
      { status: "FINALIZED", revision: 1, number: "SC27-0004-R1", amountDueCents: 12000, organizationName: "Synth Valley Church", groupTitle: "x" },
    ] })];
    const found = (await searchStaffRecords(sysadmin, "SC27-0004", now)).money.items;
    expect(found.map((item) => [item.number, item.amountCents])).toEqual([["SC27-0004-R1", 12000]]);
    expect((await searchStaffRecords(sysadmin, "sc27-0004-r1", now)).money.items).toHaveLength(1);
  });

  it("a draft with no number is never found", async () => {
    database.invoices = [{ ...invoice("i_draft", "SC27-0009", evOpen), baseNumber: null, versions: [{ status: "DRAFT", revision: 0, number: null, amountDueCents: 1, organizationName: "Synth Valley Church", groupTitle: "Synth Valley Church" }] }];
    expect((await searchStaffRecords(sysadmin, "synth", now)).money.items).toEqual([]);
  });
});

describe("state words", () => {
  it("invoices: unpaid, partly paid, paid, overpaid, and a voided payment counts as unpaid", async () => {
    const pay = (id: string, kind: "PAYMENT" | "REVERSAL", amountCents: number, reversesPaymentId: string | null = null) => ({ id, kind, amountCents, reversesPaymentId });
    database.invoices = [
      invoice("i_unpaid", "SC27-0010", evOpen),
      invoice("i_partly", "SC27-0011", evOpen, { payments: [pay("a", "PAYMENT", 20000)] }),
      invoice("i_paid", "SC27-0012", evOpen, { payments: [pay("b", "PAYMENT", 30000), pay("c", "PAYMENT", 20000)] }),
      invoice("i_over", "SC27-0013", evOpen, { payments: [pay("d", "PAYMENT", 60000)] }),
      invoice("i_void", "SC27-0014", evOpen, { payments: [pay("e", "PAYMENT", 50000), pay("f", "REVERSAL", 50000, "e")] }),
    ];
    const states = Object.fromEntries((await searchStaffRecords(sysadmin, "SC27-00", now)).money.items.map((item) => [item.id, item.state]));
    expect(states).toEqual({ i_unpaid: "Unpaid", i_partly: "Partly paid", i_paid: "Paid", i_over: "Overpaid", i_void: "Unpaid" });
  });

  it("payments: paid, partly refunded, refunded; a failed or pending payment is not listed", async () => {
    database.payments = [
      payment("p_paid", "REG-AAAA0001", "Wanda", "Waitly", evOpen),
      payment("p_part", "REG-AAAA0002", "Wanda", "Partly", evOpen, { refunds: ["40.00"] }),
      payment("p_full", "REG-AAAA0003", "Wanda", "Fully", evOpen, { refunds: ["100.00", "50.00"] }),
      payment("p_failed", "REG-AAAA0004", "Wanda", "Failedly", evOpen, { status: "FAILED" }),
      payment("p_pending", "REG-AAAA0005", "Wanda", "Pendingly", evOpen, { status: "PENDING" }),
    ];
    const states = Object.fromEntries((await searchStaffRecords(sysadmin, "wanda", now)).money.items.map((item) => [item.id, item.state]));
    expect(states).toEqual({ p_paid: "Paid", p_part: "Partly refunded", p_full: "Refunded" });
    expect([staffSearchPaymentState(100, 0), staffSearchPaymentState(100, 1), staffSearchPaymentState(100, 100)]).toEqual(["Paid", "Partly refunded", "Refunded"]);
  });

  it("a cancelled registration's payment is still listed; a draft's is not; an anonymised holder is never found", async () => {
    database.payments = [
      payment("p_cancelled", "REG-BBBB0001", "Cleo", "Cancelled", evOpen, { regStatus: "CANCELLED" }),
      payment("p_draft", "REG-BBBB0002", "Cleo", "Drafty", evOpen, { regStatus: "DRAFT" }),
      payment("p_anon", "REG-BBBB0003", "Cleo", "Erased", evOpen, { anonymizedAt: new Date("2027-01-02T00:00:00Z") }),
    ];
    expect(ids((await searchStaffRecords(sysadmin, "cleo", now)).money)).toEqual(["p_cancelled"]);
  });
});

describe("numbers match the start only, with a minimum length", () => {
  it("an invoice number matches exactly or by prefix (4 or more characters), never the middle", async () => {
    for (const query of ["SC27-0001", "sc27-000", "SC27"]) expect(await moneyFor(sysadmin, query)).toContain("i_open");
    for (const query of ["27-0001", "0001", "C27-0001"]) expect(await moneyFor(sysadmin, query)).not.toContain("i_open");
  });

  it("fewer than 4 characters matches nothing and reads nothing", async () => {
    for (const query of ["SC", "SC2", "27", "000"]) expect((await searchStaffRecords(sysadmin, query, now)).money.items).toEqual([]);
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
    expect(prisma.payment.findMany).not.toHaveBeenCalled();
    expect(database.membershipCalls).toBe(0);
  });

  it("a short number word does not become a name match, and does not match inside names", async () => {
    database.invoices = [invoice("i_x", "SC27-0001", evOpen, { org: "Sc Community Church" })];
    expect((await searchStaffRecords(sysadmin, "sc", now)).money.items).toEqual([]);
  });

  it("a payment's registration code matches by prefix from 6 characters, never the middle or a shorter start", async () => {
    expect(await moneyFor(sysadmin, "REG-QUI")).toContain("p_open");
    expect(await moneyFor(sysadmin, "reg-quillby1")).toContain("p_open");
    expect(await moneyFor(sysadmin, "QUILLBY1")).not.toContain("p_open");
    expect(await moneyFor(sysadmin, "REG-")).toEqual([]);
    expect(await moneyFor(sysadmin, "REG-Q")).toEqual([]);
  });

  it("never matches a processor reference, a check number or a card detail", async () => {
    expect(await moneyFor(sysadmin, "sq_sealed_token")).toEqual([]);
    expect(await moneyFor(sysadmin, "4242")).toEqual([]);
    expect(JSON.stringify(database.calls.map((call) => call.where))).not.toMatch(/externalReference|checkNumber|idempotency|last4/);
  });

  it("passes % _ and backslash escaped, so they are only literal text", async () => {
    await searchStaffRecords(sysadmin, "SC27_%00", now);
    const where = JSON.stringify(database.calls.map((call) => call.where));
    expect(where).toContain("SC27\\\\_\\\\%00");
    expect(where).not.toMatch(/SC27_%00/);
    expect(await moneyFor(sysadmin, "SC27_0001")).toEqual([]);
    expect(await moneyFor(sysadmin, "%%%%")).toEqual([]);
  });
});

describe("payer names", () => {
  it("an invoice matches the billed party's name; a payment the account holder's name; each needs a 3-letter word", async () => {
    expect(await moneyFor(sysadmin, "valley")).toEqual(["i_open"]);
    expect(await moneyFor(sysadmin, "Synth Pathfinder")).toEqual(["i_club"]);
    expect(await moneyFor(sysadmin, "quillby")).toEqual(["p_open"]);
    expect(await moneyFor(sysadmin, "mara quillby")).toEqual(["p_open"]);
    expect(await moneyFor(sysadmin, "ma qu")).toEqual([]);
  });

  it("an invoice shows its group title as the payer, so a match on a club billed to its church reads right", async () => {
    database.payments = [];
    database.invoices = [invoice("i_grouped", "SC27-0007", evOpen, { org: "Synth Valley Church", title: "Synth Valley Rangers" })];
    database.ignoreTake = true;
    const result = await searchStaffRecords(sysadmin, "rangers", now);
    expect(result.money.items.map((item) => item.payer)).toEqual(["Synth Valley Rangers"]);
  });

  it("every word must match: a name word with a number prefix narrows", async () => {
    expect(await moneyFor(sysadmin, "SC27-0001 valley")).toEqual(["i_open"]);
    expect(await moneyFor(sysadmin, "SC27-0001 hilltop")).toEqual([]);
    expect(await moneyFor(sysadmin, "mara fennick")).toEqual([]);
  });

  it("an invoice does not match a person on the registration, and a name is never matched inside the middle of a word's wildcards", async () => {
    expect(await moneyFor(sysadmin, "m_r")).toEqual([]);
  });
});

describe("limits and the dropdown group", () => {
  it("asks for one more than the limit, shows the limit, and says there is more", async () => {
    database.payments = [];
    database.invoices = Array.from({ length: STAFF_SEARCH_GROUP_LIMIT + 3 }, (_, index) => invoice(`i_${index}`, `SC27-01${String(index).padStart(2, "0")}`, evOpen));
    const result = await searchStaffRecords(sysadmin, "SC27", now);
    expect(database.calls.every((call) => call.take === STAFF_SEARCH_GROUP_LIMIT + 1)).toBe(true);
    expect(result.money.items).toHaveLength(STAFF_SEARCH_GROUP_LIMIT);
    expect(result.money.more).toBe(true);
    expect(result.money.seeAllHref).toBe("/search?q=SC27&type=money");
  });
});

describe("the dropdown row", () => {
  it("shows the number (never translated), then payer, amount, state and event, with an Invoice or Payment badge", async () => {
    const { staffRecordSearch } = await import("@/components/destination-search-model");
    const result = await searchStaffRecords(sysadmin, "SC27-0001", now);
    const payments = await searchStaffRecords(sysadmin, "quillby", now);
    const group = staffRecordSearch.groups({ ...result, money: { ...result.money, items: [...result.money.items, ...payments.money.items] } }).find((entry) => entry.key === "money")!;
    expect(group.heading).toBe("Money");
    expect(group.entries.map((entry) => [entry.label, entry.badge, entry.description, entry.labelIsCode, entry.href])).toEqual([
      ["SC27-0001", "Invoice", "Synth Valley Church · $500.00 · Unpaid · Synth Camp Meeting 2027", true, "/finance/invoices/i_open?event=ev_open"],
      ["REG-QUILLBY1", "Payment", "Mara Quillby · $150.00 · Paid · Synth Camp Meeting 2027", true, "/finance?event=ev_open&registration=reg_p_open"],
    ]);
  });
});
