import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can see and change the club ledger (#1693): director, deputy, registrar, reporter, another club's director, an Area
 * Coordinator and staff (with and without an act-as), and a club with the feature off, through the real club access check
 * and the real repository. Only sign-in, directory and database lookups are mocked. Synthetic data only.
 */

const mocks = vi.hoisted(() => ({
  currentStaffActingContext: vi.fn(),
  getCurrentAttendee: vi.fn(),
  listDirectedClubs: vi.fn(),
  accountNeedsSecondStep: vi.fn(),
  rateLimit: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    organization: { findUnique: vi.fn() },
    clubOptionalFeature: { findUnique: vi.fn() },
    clubLedgerEntry: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
  },
  writeAuditLog: vi.fn(),
  redirect: vi.fn((to: string) => { throw new Error(`REDIRECT ${to}`); }),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("next/navigation", () => ({
  redirect: mocks.redirect,
  notFound: mocks.notFound,
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/modules/organizations/staff-act-as", () => ({ currentStaffActingContext: mocks.currentStaffActingContext }));
vi.mock("@/modules/attendee-accounts/current-attendee", () => ({ getCurrentAttendee: mocks.getCurrentAttendee }));
vi.mock("@/modules/organizations/director-access", () => ({ listDirectedClubs: mocks.listDirectedClubs }));
vi.mock("@/modules/attendee-accounts/sign-in-gate", () => ({ accountNeedsSecondStep: mocks.accountNeedsSecondStep }));
vi.mock("@/modules/attendee-accounts/return-redirect", () => ({ twoStepRedirectPath: vi.fn(async () => "/account/two-step") }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/access/request-security", () => ({ rejectCrossOriginRequest: () => null }));
vi.mock("@/modules/rate-limit/service", () => ({ checkClubLedgerRateLimit: mocks.rateLimit }));

import ClubLedgerPage, { metadata } from "@/app/(public)/account/(portal)/clubs/[organizationId]/ledger/page";
import { GET, POST } from "@/app/api/attendee/clubs/[organizationId]/ledger/route";
import { PATCH } from "@/app/api/attendee/clubs/[organizationId]/ledger/[entryId]/route";
import { POST as VOID } from "@/app/api/attendee/clubs/[organizationId]/ledger/[entryId]/void/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const params = { params: Promise.resolve({ organizationId: "club-1" }), searchParams: Promise.resolve({} as { year?: string }) };
const entryParams = { params: Promise.resolve({ organizationId: "club-1", entryId: "line-1" }) };
const orgParams = { params: Promise.resolve({ organizationId: "club-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/ledger";
const json = (method: string, body: unknown, path = "") => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: JSON.stringify(body),
});
const get = (query = "") => new Request(`${url}${query}`, { method: "GET" });
const goodLine = { kind: "EXPENSE", amountCents: 4025, occurredOn: "2026-11-18", category: "Supplies", description: "Craft supplies", counterparty: "Synthetic Store" };

function signedInAs(role: Role | null, clubId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue(null);
  mocks.getCurrentAttendee.mockResolvedValue({ account: { id: "account-1" }, via: "attendee", sessionId: "session-1" });
  mocks.listDirectedClubs.mockResolvedValue(role ? [{ organizationId: clubId, name: "Test Pathfinders", role, sponsoringChurch: null }] : []);
  mocks.accountNeedsSecondStep.mockResolvedValue("OK");
}

function actingAsDirector(organizationId = "club-1") {
  mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId, userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders", parentOrganization: null });
}

const html = async (arg = params) => renderToStaticMarkup((await ClubLedgerPage(arg)) as ReactElement);
const nothingWritten = () => {
  expect(mocks.prisma.clubLedgerEntry.create).not.toHaveBeenCalled();
  expect(mocks.prisma.clubLedgerEntry.updateMany).not.toHaveBeenCalled();
  expect(mocks.writeAuditLog).not.toHaveBeenCalled();
};

const created = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
const baseRow = { category: "Dues", counterparty: null, voidedAt: null, voidReason: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T18:00:00.000Z"));
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubLedgerEntry.findMany.mockImplementation(async (args: { where: { occurredOn: { lt?: string; gte?: string } } }) => {
    if (args.where.occurredOn.gte) return [];
    return [
      { ...baseRow, id: "line-1", kind: "INCOME", amountCents: 10_000, occurredOn: "2026-10-01", description: "Fall dues", createdAt: created(1) },
      { ...baseRow, id: "line-2", kind: "EXPENSE", amountCents: 2_500, occurredOn: "2026-10-05", description: "Craft supplies", category: "Supplies", createdAt: created(2), counterparty: "Synthetic Store" },
      { ...baseRow, id: "line-3", kind: "EXPENSE", amountCents: 900, occurredOn: "2026-10-06", description: "Entered twice", createdAt: created(3), voidedAt: new Date("2026-10-07T00:00:00Z"), voidReason: "Duplicate" },
    ];
  });
  mocks.prisma.clubLedgerEntry.create.mockResolvedValue({ id: "line-9" });
  mocks.prisma.clubLedgerEntry.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubLedgerEntry.findFirst.mockResolvedValue({ id: "line-1", kind: "INCOME", amountCents: 10_000, voidedAt: null });
});

describe("the ledger page", () => {
  it("is named Club ledger", () => {
    expect(metadata.title).toBe("Club ledger");
  });

  it.each(["DIRECTOR", "DEPUTY"] as const)("shows a club %s the summary, the lines with a running balance, and the add form", async (role) => {
    signedInAs(role);
    const page = await html();
    expect(page).toContain("Club ledger");
    expect(page).toContain("$100.00"); // money in
    expect(page).toContain("$25.00"); // money out; the voided $9.00 is not counted
    expect(page).toContain("$75.00"); // balance
    expect(page).toContain(`Balance after this line: <span translate="no">$75.00</span>`);
    expect(page).toContain("Voided, was money out");
    expect(page).toContain("Reason: Duplicate");
    expect(page).toContain("Add money in or money out");
    expect(page).toContain("Show year");
    expect(page).toContain('value="2026-11-12"'); // the add form starts on today in conference time
    expect(page).toContain('role="status"'); // the polite live region for "Line voided."
    expect(page).toContain("Record the club&#x27;s money in and out");
    expect(mocks.prisma.clubLedgerEntry.findMany.mock.calls[0]![0].where).toEqual({ organizationId: "club-1", occurredOn: { lt: "2027-01-01" } });
  });

  it("lists the lines newest first, the voided one without a void button", async () => {
    signedInAs("DIRECTOR");
    const page = await html();
    expect(page.indexOf("Entered twice")).toBeLessThan(page.indexOf("Craft supplies"));
    expect(page.indexOf("Craft supplies")).toBeLessThan(page.indexOf("Fall dues"));
    expect(page.match(/Void<span/g)?.length).toBe(2); // one Void button per live line, none on the voided one
  });

  it("defaults to the current conference year and honours ?year", async () => {
    signedInAs("DIRECTOR");
    await html({ ...params, searchParams: Promise.resolve({ year: "2025" }) });
    expect(mocks.prisma.clubLedgerEntry.findMany.mock.calls[0]![0].where.occurredOn).toEqual({ lt: "2026-01-01" });
    await html({ ...params, searchParams: Promise.resolve({ year: "nonsense" }) });
    expect(mocks.prisma.clubLedgerEntry.findMany.mock.calls[2]![0].where.occurredOn).toEqual({ lt: "2027-01-01" });
  });

  it("shows the page to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await html()).toContain("Add money in or money out");
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("tells a club %s it is not part of their role, with no data read", async (role) => {
    signedInAs(role);
    const page = await html();
    expect(page).toContain("This page isn&#x27;t part of your club role");
    expect(page).not.toContain("Fall dues");
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("is not found for everyone while the club has not switched it on", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const role of ["DIRECTOR", "DEPUTY", "REGISTRAR", "REPORTER"] as const) {
      signedInAs(role);
      await expect(ClubLedgerPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    }
    actingAsDirector();
    await expect(ClubLedgerPage(params)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("gives another club's director, an Area Coordinator and staff without an act-as no access and no data", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect(await ClubLedgerPage(params)).toBeNull();
    signedInAs(null); // an Area Coordinator has no director role here
    expect(await ClubLedgerPage(params)).toBeNull();
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubLedgerPage(params)).toBeNull();
    actingAsDirector("club-2");
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubLedgerPage(params)).toBeNull();
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });
});

describe("reading and writing are checked on the server", () => {
  const attempts: Array<[string, () => Promise<Response>]> = [
    ["read", () => GET(get(), orgParams)],
    ["add", () => POST(json("POST", goodLine), orgParams)],
    ["change", () => PATCH(json("PATCH", goodLine, "/line-1"), entryParams)],
    ["void", () => VOID(json("POST", { reason: "Entered twice" }, "/line-1/void"), entryParams)],
  ];

  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s read, add, change and void, attributed to their own account", async (role) => {
    signedInAs(role);
    for (const [, attempt] of attempts) expect([200, 201]).toContain((await attempt()).status);
    expect(mocks.prisma.clubLedgerEntry.create.mock.calls[0]![0].data).toMatchObject({ organizationId: "club-1", kind: "EXPENSE", amountCents: 4025, createdByAccountId: "account-1", createdByUserId: null });
    expect(mocks.prisma.clubLedgerEntry.updateMany.mock.calls[0]![0].where).toEqual({ id: "line-1", organizationId: "club-1", voidedAt: null });
    expect(mocks.prisma.clubLedgerEntry.updateMany.mock.calls[1]![0]).toMatchObject({
      where: { id: "line-1", organizationId: "club-1", voidedAt: null },
      data: { voidReason: "Entered twice", voidedByAccountId: "account-1", voidedByUserId: null },
    });
    expect(mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action)).toEqual(["CLUB_LEDGER_ENTRY_ADDED", "CLUB_LEDGER_ENTRY_UPDATED", "CLUB_LEDGER_ENTRY_VOIDED"]);
  });

  it("returns the ledger for the year asked for", async () => {
    signedInAs("DIRECTOR");
    const body = await (await GET(get("?year=2026"), orgParams)).json() as { ledger: { year: number; summary: { balanceCents: number } } };
    expect(body.ledger.year).toBe(2026);
    expect(body.ledger.summary.balanceCents).toBe(7500);
  });

  it("audits ids, kind and amount only, never the description, name or reason", async () => {
    signedInAs("DIRECTOR");
    await POST(json("POST", goodLine), orgParams);
    await VOID(json("POST", { reason: "Secret reason" }, "/line-1/void"), entryParams);
    const [added, voided] = mocks.writeAuditLog.mock.calls.map(([entry]) => entry);
    expect(added.metadata).toEqual({ organizationId: "club-1", entryId: "line-9", kind: "EXPENSE", amountCents: 4025, actorAttendeeAccountId: "account-1" });
    expect(voided.metadata).toEqual({ organizationId: "club-1", entryId: "line-1", kind: "INCOME", amountCents: 10_000, actorAttendeeAccountId: "account-1" });
    expect(JSON.stringify([added, voided])).not.toMatch(/Craft|Synthetic Store|Secret reason/);
  });

  it("audits a change with the earlier kind and amount, still no text", async () => {
    signedInAs("DIRECTOR");
    await PATCH(json("PATCH", goodLine, "/line-1"), entryParams);
    const entry = mocks.writeAuditLog.mock.calls[0]![0];
    expect(entry.metadata).toMatchObject({ kind: "EXPENSE", amountCents: 4025, previousKind: "INCOME", previousAmountCents: 10_000 });
    expect(JSON.stringify(entry)).not.toMatch(/Craft|Synthetic Store/);
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 on every call and touches nothing", async (role) => {
    signedInAs(role);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(403);
    nothingWritten();
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("answers 404 to another club's director and to an Area Coordinator with no role here", async () => {
    signedInAs("DIRECTOR", "club-2");
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    signedInAs(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingWritten();
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("answers 401 to staff with no act-as, and to staff acting as another club's director", async () => {
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-2", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    nothingWritten();
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("records staff acting as this club's director by user and act-as", async () => {
    actingAsDirector();
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await POST(json("POST", goodLine), orgParams)).status).toBe(201);
    expect(mocks.prisma.clubLedgerEntry.create.mock.calls[0]![0].data).toMatchObject({ createdByUserId: "staff-1", createdByAccountId: null });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1" } });
  });

  it("answers 404 and touches nothing while the feature is off, even for a director", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingWritten();
    expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  });

  it("answers a registrar and a reporter the same 404 as everyone while the feature is off", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const role of ["REGISTRAR", "REPORTER"] as const) {
      signedInAs(role);
      for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    }
    nothingWritten();
  });

  it("refuses a line that is not this club's: the lookup and the write are both scoped by club", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockResolvedValue(null);
    expect((await PATCH(json("PATCH", goodLine, "/other"), entryParams)).status).toBe(404);
    expect((await VOID(json("POST", { reason: "x" }, "/other/void"), entryParams)).status).toBe(404);
    expect(mocks.prisma.clubLedgerEntry.findFirst.mock.calls[0]![0].where).toEqual({ id: "line-1", organizationId: "club-1" });
    nothingWritten();
  });

  it("answers 409 for changing or voiding a line that is already voided, and writes nothing", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockResolvedValue({ id: "line-1", kind: "INCOME", amountCents: 10_000, voidedAt: new Date("2026-10-07T00:00:00Z") });
    expect((await PATCH(json("PATCH", goodLine, "/line-1"), entryParams)).status).toBe(409);
    expect((await VOID(json("POST", { reason: "again" }, "/line-1/void"), entryParams)).status).toBe(409);
    nothingWritten();
  });

  it("answers 409 when the line is voided between the lookup and the write", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.updateMany.mockResolvedValue({ count: 0 });
    expect((await VOID(json("POST", { reason: "race" }, "/line-1/void"), entryParams)).status).toBe(409);
    expect((await PATCH(json("PATCH", goodLine, "/line-1"), entryParams)).status).toBe(409);
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("has no way to delete a line", async () => {
    const entryRoute = await import("@/app/api/attendee/clubs/[organizationId]/ledger/[entryId]/route");
    expect(Object.keys(entryRoute).filter((name) => ["DELETE", "PUT"].includes(name))).toEqual([]);
  });

  it.each([
    ["a zero amount", { ...goodLine, amountCents: 0 }],
    ["a negative amount", { ...goodLine, amountCents: -5 }],
    ["an amount over the cap", { ...goodLine, amountCents: 10_000_001 }],
    ["an impossible date", { ...goodLine, occurredOn: "2026-02-30" }],
    ["an unknown category", { ...goodLine, category: "Pizza" }],
    ["no description", { ...goodLine, description: "" }],
    ["a club id in the body", { ...goodLine, organizationId: "club-2" }],
    ["no body", {}],
  ])("answers 400 for %s and writes nothing", async (_name, body) => {
    signedInAs("DIRECTOR");
    expect((await POST(json("POST", body), orgParams)).status).toBe(400);
    nothingWritten();
  });

  it("answers 400 for a void with no reason", async () => {
    signedInAs("DIRECTOR");
    expect((await VOID(json("POST", { reason: " " }, "/line-1/void"), entryParams)).status).toBe(400);
    nothingWritten();
  });

  it("answers 429 when rate limited, before writing", async () => {
    signedInAs("DIRECTOR");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    expect((await POST(json("POST", goodLine), orgParams)).status).toBe(429);
    nothingWritten();
  });
});
