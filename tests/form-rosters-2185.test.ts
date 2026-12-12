import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  findActiveMembership: vi.fn(),
  findEvent: vi.fn(),
  findPeople: vi.fn(),
  prisma: {} as Record<string, unknown>,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/request-context", () => ({ withRequestContext: (handler: unknown) => handler }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/system-admin/people-directory", () => ({ findPeople: mocks.findPeople }));
vi.mock("@/modules/organizations/access", () => ({
  requireSystemAdministrator: async () => {
    const session = await mocks.getCurrentSession();
    if (session.user?.globalRole !== "SYSTEM_ADMIN") { const { AccessDeniedError } = await import("@/modules/access/authorization"); throw new AccessDeniedError("System administrator access is required.", 403, "PERMISSION_DENIED"); }
    return session.user;
  },
}));

import { parseRosterPerson, parseRosterText } from "@/modules/form-rosters/domain";
import { GET as ADMIN_LIST, POST as ADMIN_CREATE } from "@/app/api/admin/form-rosters/route";
import { GET as ADMIN_PEOPLE } from "@/app/api/admin/form-rosters/people/route";
import { POST as ADMIN_ADD } from "@/app/api/admin/form-rosters/[rosterId]/entries/route";
import { GET as EVENT_LIST } from "@/app/api/events/[eventId]/form-rosters/route";
import { POST as EVENT_ADD } from "@/app/api/events/[eventId]/form-rosters/[rosterId]/entries/route";
import { GET as EVENT_PEOPLE } from "@/app/api/events/[eventId]/form-rosters/people/route";

const admin = { user: { id: "admin-1", email: "admin@example.test", displayName: "Admin", globalRole: "SYSTEM_ADMIN" } };
const staff = { user: { id: "staff-1", email: "staff@example.test", displayName: "Staff", globalRole: null } };
const request = (method = "GET", body?: unknown) => new Request("https://events.example.test/api", { method, ...(body ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}) });
const adminParams = (extra: Record<string, string> = {}) => ({ params: Promise.resolve({ rosterId: "roster-1", ...extra }) });
const eventParams = { params: Promise.resolve({ eventId: "event-1", rosterId: "roster-1" }) };

describe("reading pasted or CSV people (#2185)", () => {
  it("reads lines in the common shapes, lower-cases and de-duplicates", () => {
    const result = parseRosterText("Pat Sample <PAT@example.test>\nsam@example.test, Sam Example\nExample, Lee, lee@example.test\npat@example.test\n");
    expect(result.people).toEqual([
      { email: "pat@example.test", name: "Pat Sample" },
      { email: "sam@example.test", name: "Sam Example" },
      { email: "lee@example.test", name: "Example Lee" },
    ]);
    expect(result.duplicateCount).toBe(1);
    expect(result.skipped).toEqual([]);
  });

  it("reads a CSV with a header, including first and last name columns and a spreadsheet's tabs", () => {
    expect(parseRosterText("First Name,Last Name,Email\nPat,Sample,pat@example.test\n").people).toEqual([{ email: "pat@example.test", name: "Pat Sample" }]);
    expect(parseRosterText("Email\tName\nsam@example.test\tSam Example").people).toEqual([{ email: "sam@example.test", name: "Sam Example" }]);
  });

  it("skips a bad line by number without repeating its text", () => {
    const result = parseRosterText("pat@example.test\nnot an address\nbroken@@example.test\n\nlee@example.test");
    expect(result.people.map((person) => person.email)).toEqual(["pat@example.test", "lee@example.test"]);
    expect(result.skipped.map((item) => item.line)).toEqual([2, 3]);
    expect(JSON.stringify(result.skipped)).not.toContain("broken");
  });

  it("checks one typed person", () => {
    expect(parseRosterPerson({ email: " Pat@Example.test ", name: "  Pat   Sample " })).toEqual({ ok: true, person: { email: "pat@example.test", name: "Pat Sample" } });
    expect(parseRosterPerson({ email: "nope" }).ok).toBe(false);
  });
});

describe("people list routes keep the list access-controlled (#2185)", () => {
  const audit = vi.fn();
  const tx = {
    $queryRaw: vi.fn(),
    formRosterEntry: { findMany: vi.fn(), createMany: vi.fn(), count: vi.fn() },
    formRoster: { update: vi.fn(), create: vi.fn() },
    auditLog: { create: audit },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findEvent.mockResolvedValue({ id: "event-1" });
    mocks.findActiveMembership.mockResolvedValue(null);
    tx.$queryRaw.mockResolvedValue([{ id: "roster-1", name: "Voters" }]);
    tx.formRosterEntry.findMany.mockResolvedValue([{ email: "old@example.test" }]);
    tx.formRosterEntry.createMany.mockResolvedValue({ count: 1 });
    tx.formRoster.update.mockResolvedValue({});
    tx.formRoster.create.mockResolvedValue({ id: "roster-1", name: "Voters", updatedAt: new Date("2026-12-12T00:00:00Z") });
    mocks.prisma = {
      event: { findUnique: mocks.findEvent },
      $transaction: vi.fn(async (operation: (client: typeof tx) => unknown) => operation(tx)),
      formRoster: {
        count: vi.fn().mockResolvedValue(0),
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue({ id: "roster-1", name: "Voters", updatedAt: new Date(), entries: [] }),
      },
    };
  });

  it("refuses a signed-out visitor and a non-administrator on the general routes, reading and writing", async () => {
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await ADMIN_LIST(request())).status).toBeGreaterThanOrEqual(401);
    mocks.getCurrentSession.mockResolvedValue(staff);
    expect((await ADMIN_LIST(request())).status).toBe(403);
    expect((await ADMIN_CREATE(request("POST", { name: "Voters" }))).status).toBe(403);
    expect((await ADMIN_ADD(request("POST", { text: "a@example.test" }), adminParams())).status).toBe(403);
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled();
  });

  it("refuses event staff without MANAGE_FORMS on the event routes", async () => {
    mocks.getCurrentSession.mockResolvedValue(staff);
    const denied = await EVENT_LIST(request(), eventParams);
    expect(denied.status).toBeGreaterThanOrEqual(401);
    expect((await EVENT_ADD(request("POST", { text: "a@example.test" }), eventParams)).status).toBeGreaterThanOrEqual(401);
    expect(tx.formRosterEntry.createMany).not.toHaveBeenCalled();
  });

  it("answers no-store, and a system administrator can create a list with an audit row of counts only", async () => {
    mocks.getCurrentSession.mockResolvedValue(admin);
    const listed = await ADMIN_LIST(request());
    expect(listed.status).toBe(200);
    expect(listed.headers.get("Cache-Control")).toContain("no-store");
    expect((await ADMIN_CREATE(request("POST", { name: "Voters" }))).status).toBe(201);
    expect(audit.mock.calls[0]![0].data).toMatchObject({ action: "FORM_ROSTER_CREATED", entityType: "FormRoster" });
  });

  it("adds pasted people once, audits counts only, and never writes an address to the audit log", async () => {
    mocks.getCurrentSession.mockResolvedValue(admin);
    const response = await ADMIN_ADD(request("POST", { text: "New Person <new@example.test>\nold@example.test\nbad line" }), adminParams());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ added: 1, alreadyOnList: 1, skipped: [{ line: 3 }] });
    expect(tx.formRosterEntry.createMany).toHaveBeenCalledWith({ data: [{ rosterId: "roster-1", email: "new@example.test", name: "New Person", source: "PASTED" }], skipDuplicates: true });
    const written = JSON.stringify(audit.mock.calls[0]![0]);
    expect(written).toContain("FORM_ROSTER_PEOPLE_ADDED");
    expect(written).not.toContain("example.test");
    expect(written).not.toContain("New Person");
  });

  it("finds a list only inside its own scope (the lock query is keyed by the scope)", async () => {
    mocks.getCurrentSession.mockResolvedValue(admin);
    tx.$queryRaw.mockResolvedValue([]);
    const response = await ADMIN_ADD(request("POST", { email: "x@example.test" }), adminParams());
    expect(response.status).toBe(404);
    expect(tx.formRosterEntry.createMany).not.toHaveBeenCalled();
  });

  it("refuses a list over its size limit", async () => {
    mocks.getCurrentSession.mockResolvedValue(admin);
    tx.formRosterEntry.findMany.mockResolvedValue(Array.from({ length: 2000 }, (_, index) => ({ email: `p${index}@example.test` })));
    const response = await ADMIN_ADD(request("POST", { email: "extra@example.test" }), adminParams());
    expect(response.status).toBe(409);
  });

  it("lets only a system administrator search or pick from the people directory", async () => {
    mocks.findPeople.mockResolvedValue([{ key: "a", staffId: null, accountId: "acct-1", name: "Pat Sample", email: "pat@example.test" }]);
    mocks.getCurrentSession.mockResolvedValue(admin);
    const searched = await ADMIN_PEOPLE(request("GET"));
    expect(searched.status).toBe(200);
    expect((await searched.json()).people).toEqual([{ kind: "account", id: "acct-1", name: "Pat Sample", email: "pat@example.test" }]);
    // Event staff with MANAGE_FORMS are not enough for the directory.
    mocks.getCurrentSession.mockResolvedValue(staff);
    mocks.findActiveMembership.mockResolvedValue({ eventId: "event-1", userId: "staff-1", role: "EVENT_ADMIN", status: "ACTIVE", permissions: ["MANAGE_FORMS"] });
    const denied = await EVENT_PEOPLE(request("GET"), eventParams);
    expect(denied.status).toBe(403);
    const picked = await EVENT_ADD(request("POST", { people: [{ kind: "account", id: "acct-1" }] }), eventParams);
    expect(picked.status).toBe(403);
  });

  it("maps a duplicate list name to a plain conflict", async () => {
    mocks.getCurrentSession.mockResolvedValue(admin);
    tx.formRoster.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }));
    expect((await ADMIN_CREATE(request("POST", { name: "Voters" }))).status).toBe(409);
  });
});
