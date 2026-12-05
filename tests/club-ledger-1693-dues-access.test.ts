import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Who can use club dues, receipts and the year-end summary (#1693, piece 2): director, deputy, registrar, reporter,
 * another club's director, an Area Coordinator and staff (with and without an act-as), and a club with the ledger off,
 * through the real club access check and the real repository. Also what a payment writes (one ledger line linked to the
 * member, audited with ids, kind and amount only), the double-submit rule, and what the pages show. Only sign-in,
 * directory and database lookups are mocked. Synthetic data only.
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
    clubRosterMember: { findMany: vi.fn(), findFirst: vi.fn() },
    clubDuesSetting: { findUnique: vi.fn(), upsert: vi.fn() },
    clubDuesMemberAmount: { upsert: vi.fn(), deleteMany: vi.fn() },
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

import ClubDuesPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/ledger/dues/page";
import ClubLedgerReceiptPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/ledger/receipts/[entryId]/page";
import ClubLedgerSummaryPage from "@/app/(public)/account/(portal)/clubs/[organizationId]/ledger/summary/page";
import { GET as GET_DUES, PUT as PUT_DUES } from "@/app/api/attendee/clubs/[organizationId]/ledger/dues/route";
import { PUT as PUT_MEMBER } from "@/app/api/attendee/clubs/[organizationId]/ledger/dues/members/[memberId]/route";
import { POST as POST_PAYMENT } from "@/app/api/attendee/clubs/[organizationId]/ledger/dues/members/[memberId]/payments/route";
import { PATCH } from "@/app/api/attendee/clubs/[organizationId]/ledger/[entryId]/route";
import { POST as VOID } from "@/app/api/attendee/clubs/[organizationId]/ledger/[entryId]/void/route";

type Role = "DIRECTOR" | "DEPUTY" | "REGISTRAR" | "REPORTER";
const pageParams = { params: Promise.resolve({ organizationId: "club-1" }), searchParams: Promise.resolve({} as { clubYear?: string; filter?: string; year?: string }) };
const receiptParams = { params: Promise.resolve({ organizationId: "club-1", entryId: "line-1" }) };
const orgParams = { params: Promise.resolve({ organizationId: "club-1" }) };
const memberParams = { params: Promise.resolve({ organizationId: "club-1", memberId: "member-1" }) };
const entryParams = { params: Promise.resolve({ organizationId: "club-1", entryId: "line-1" }) };
const url = "https://events.imsda.test/api/attendee/clubs/club-1/ledger";
const json = (method: string, body: unknown, path = "") => new Request(`${url}${path}`, {
  method,
  headers: { origin: "https://events.imsda.test", "content-type": "application/json" },
  body: JSON.stringify(body),
});
const get = (query = "") => new Request(`${url}/dues${query}`, { method: "GET" });
const goodPayment = { amountCents: 1500, occurredOn: "2026-11-18", method: "CHECK", checkNumber: "1042", idempotencyKey: "pay-0123456789" };
const goodSetting = { clubYear: "2026-27", defaultAmountCents: 2500, typeAmountsCents: { STAFF: 1000 } };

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

const render = async (page: (arg: typeof pageParams) => Promise<unknown>, arg = pageParams) => renderToStaticMarkup((await page(arg)) as ReactElement);
const nothingWritten = () => {
  expect(mocks.prisma.clubLedgerEntry.create).not.toHaveBeenCalled();
  expect(mocks.prisma.clubLedgerEntry.updateMany).not.toHaveBeenCalled();
  expect(mocks.prisma.clubDuesSetting.upsert).not.toHaveBeenCalled();
  expect(mocks.prisma.clubDuesMemberAmount.upsert).not.toHaveBeenCalled();
  expect(mocks.prisma.clubDuesMemberAmount.deleteMany).not.toHaveBeenCalled();
  expect(mocks.writeAuditLog).not.toHaveBeenCalled();
};
const nothingRead = () => {
  expect(mocks.prisma.clubRosterMember.findMany).not.toHaveBeenCalled();
  expect(mocks.prisma.clubLedgerEntry.findMany).not.toHaveBeenCalled();
  expect(mocks.prisma.clubDuesSetting.findUnique).not.toHaveBeenCalled();
};

const created = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
const memberRow = (id: string, firstName: string, lastName: string, patch: Record<string, unknown> = {}) => ({
  id, attendeeType: "YOUTH", status: "ACTIVE", person: { firstName, lastName }, duesAmount: null, ...patch,
});
const ledgerRow = { category: "Dues", counterparty: null, voidedAt: null, voidReason: null, description: "Dues for 2026-27", createdAt: created(1), duesRosterMemberId: null };

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-12T18:00:00.000Z"));
  mocks.rateLimit.mockResolvedValue({ allowed: true, decisions: [] });
  mocks.prisma.$transaction.mockImplementation(async (work: (tx: typeof mocks.prisma) => unknown) => work(mocks.prisma));
  mocks.prisma.organization.findUnique.mockResolvedValue({ type: "CLUB", isActive: true, name: "Test Pathfinders" });
  mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
  mocks.prisma.clubDuesSetting.findUnique.mockResolvedValue({ id: "setting-1", defaultAmountCents: 2500, youthAmountCents: null, staffAmountCents: 1000, adultAmountCents: null, underageAmountCents: null });
  mocks.prisma.clubDuesSetting.upsert.mockResolvedValue({ id: "setting-1" });
  mocks.prisma.clubRosterMember.findMany.mockResolvedValue([
    memberRow("member-1", "Sam", "Rivers"),
    memberRow("member-2", "Ana", "Lopez", { attendeeType: "STAFF" }),
    memberRow("member-3", "Kim", "Adams", { duesAmount: { amountCents: 0 } }),
  ]);
  mocks.prisma.clubRosterMember.findFirst.mockResolvedValue({ id: "member-1", clubYear: "2026-27", person: { firstName: "Sam", lastName: "Rivers" } });
  mocks.prisma.clubLedgerEntry.findMany.mockImplementation(async (args: { where: { occurredOn?: { lt?: string; gte?: string }; duesRosterMemberId?: unknown } }) => {
    if (args.where.duesRosterMemberId) {
      return [
        { id: "line-1", duesRosterMemberId: "member-1", amountCents: 1000, occurredOn: "2026-10-01", paymentMethod: "CASH", checkNumber: null, voidedAt: null, createdAt: created(1) },
        { id: "line-2", duesRosterMemberId: "member-1", amountCents: 500, occurredOn: "2026-10-08", paymentMethod: "CHECK", checkNumber: "1042", voidedAt: new Date("2026-10-09T00:00:00Z"), createdAt: created(2) },
        { id: "line-3", duesRosterMemberId: "member-2", amountCents: 1000, occurredOn: "2026-10-08", paymentMethod: "CASH", checkNumber: null, voidedAt: null, createdAt: created(3) },
      ];
    }
    if (args.where.occurredOn?.gte) return [];
    return [
      { ...ledgerRow, id: "line-1", kind: "INCOME", amountCents: 1000, occurredOn: "2026-10-01" },
      { ...ledgerRow, id: "line-3", kind: "INCOME", amountCents: 1000, occurredOn: "2026-10-08", createdAt: created(3) },
      { ...ledgerRow, id: "line-4", kind: "EXPENSE", amountCents: 600, occurredOn: "2026-10-10", category: "Supplies", description: "Craft supplies", createdAt: created(4) },
      { ...ledgerRow, id: "line-5", kind: "INCOME", amountCents: 9_900, occurredOn: "2025-12-01", category: "Donation", description: "Gift", createdAt: created(5) },
    ];
  });
  mocks.prisma.clubLedgerEntry.create.mockResolvedValue({ id: "line-9" });
  mocks.prisma.clubLedgerEntry.updateMany.mockResolvedValue({ count: 1 });
  mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async (args: { where: { idempotencyKey?: string } }) => args.where.idempotencyKey ? null : {
    id: "line-1", kind: "INCOME", amountCents: 1000, voidedAt: null, duesRosterMemberId: "member-1", counterparty: "Walk-in", amount: 1000,
    occurredOn: "2026-10-01", category: "Dues", description: "Dues for 2026-27", paymentMethod: "CHECK", checkNumber: "1042", voidReason: null,
    duesMember: { person: { firstName: "Sam", lastName: "Rivers" } },
  });
});

describe("the dues page", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("shows a club %s each member's due, paid and owed, the totals and the forms", async (role) => {
    signedInAs(role);
    const page = await render(ClubDuesPage);
    expect(page).toContain("Club dues");
    expect(page).toContain("Sam Rivers");
    expect(page).toContain("Ana Lopez");
    expect(page).toContain("Kim Adams");
    expect(page).toContain("Partly paid"); // Sam: $25.00 due, $10.00 paid (the voided $5.00 does not count)
    expect(page).toContain("Paid in full"); // Ana, staff dues $10.00, paid $10.00
    expect(page).toContain("No dues"); // Kim, waived
    expect(page).toContain("Dues due");
    expect(page).toContain(`<span translate="no">$35.00</span>`); // due: 25 + 10 + 0
    expect(page).toContain(`<span translate="no">$20.00</span>`); // collected
    expect(page).toContain(`<span translate="no">$15.00</span>`); // still owed
    expect(page).toContain("Record a payment");
    expect(page).toContain("Own dues amount");
    expect(page).toContain("Change the dues for 2026-27");
    expect(page).toContain("Who still owes");
    expect(mocks.prisma.clubDuesSetting.findUnique.mock.calls[0]![0].where).toEqual({ organizationId_clubYear: { organizationId: "club-1", clubYear: "2026-27" } });
  });

  it("lists only the members who still owe with the filter, and the whole club's totals stay", async () => {
    signedInAs("DIRECTOR");
    const page = await render(ClubDuesPage, { ...pageParams, searchParams: Promise.resolve({ filter: "owing" }) });
    expect(page).toContain("Sam Rivers");
    expect(page).not.toContain("Ana Lopez");
    expect(page).not.toContain("Kim Adams");
    expect(page).toContain(`<span translate="no">$35.00</span>`);
  });

  it("asks for the dues to be set when none are, and shows the club year asked for", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubDuesSetting.findUnique.mockResolvedValue(null);
    const page = await render(ClubDuesPage, { ...pageParams, searchParams: Promise.resolve({ clubYear: "2025-26" }) });
    expect(page).toContain("Set the dues for 2025-26");
    expect(page).toContain("No dues are set for 2025-26 yet");
    expect(mocks.prisma.clubDuesSetting.findUnique.mock.calls[0]![0].where.organizationId_clubYear.clubYear).toBe("2025-26");
  });

  it("falls back to the current club year for a club year that is not one", async () => {
    signedInAs("DIRECTOR");
    await render(ClubDuesPage, { ...pageParams, searchParams: Promise.resolve({ clubYear: "nonsense" }) });
    expect(mocks.prisma.clubDuesSetting.findUnique.mock.calls[0]![0].where.organizationId_clubYear.clubYear).toBe("2026-27");
  });

  it("scopes the roster read to this club and the club year", async () => {
    signedInAs("DIRECTOR");
    await render(ClubDuesPage);
    expect(mocks.prisma.clubRosterMember.findMany.mock.calls[0]![0].where).toMatchObject({ organizationId: "club-1", clubYear: "2026-27" });
    expect(mocks.prisma.clubLedgerEntry.findMany.mock.calls[0]![0].where).toMatchObject({ organizationId: "club-1", kind: "INCOME" });
  });

  it("shows the page to staff acting as this club's director", async () => {
    actingAsDirector();
    expect(await render(ClubDuesPage)).toContain("Sam Rivers");
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("tells a club %s it is not part of their role, with no data read", async (role) => {
    signedInAs(role);
    expect(await render(ClubDuesPage)).toContain("This page isn&#x27;t part of your club role");
    nothingRead();
  });

  it("is not found for everyone while the ledger is off", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const role of ["DIRECTOR", "DEPUTY", "REGISTRAR", "REPORTER"] as const) {
      signedInAs(role);
      await expect(ClubDuesPage(pageParams)).rejects.toThrow("NEXT_NOT_FOUND");
    }
    actingAsDirector();
    await expect(ClubDuesPage(pageParams)).rejects.toThrow("NEXT_NOT_FOUND");
    nothingRead();
  });

  it("gives another club's director, an Area Coordinator and staff without an act-as no access and no data", async () => {
    signedInAs("DIRECTOR", "club-2");
    expect(await ClubDuesPage(pageParams)).toBeNull();
    signedInAs(null);
    expect(await ClubDuesPage(pageParams)).toBeNull();
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubDuesPage(pageParams)).toBeNull();
    actingAsDirector("club-2");
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubDuesPage(pageParams)).toBeNull();
    nothingRead();
  });
});

describe("the receipt page", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("shows a club %s a receipt with the club, date, amount, payer, category and a stable number", async (role) => {
    signedInAs(role);
    const page = await render(ClubLedgerReceiptPage as never, receiptParams as never);
    expect(page).toContain("Receipt number");
    expect(page).toContain("R-000LINE1"); // made from the line's id, so it is the same every time
    expect(page).toContain("Test Pathfinders");
    expect(page).toContain("Sam Rivers"); // the member who paid, not the counterparty text
    expect(page).toContain("Dues");
    expect(page).toContain("October 1, 2026");
    expect(page).toContain(`<span translate="no">$10.00</span>`);
    expect(page).toContain("Check");
    expect(page).toContain("1042");
    expect(page).not.toContain("voided and no longer counts");
    expect(mocks.prisma.clubLedgerEntry.findFirst.mock.calls[0]![0].where).toEqual({ id: "line-1", organizationId: "club-1", kind: "INCOME" });
  });

  it("says so on the receipt of a voided line", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockResolvedValue({
      id: "line-1", amountCents: 1000, occurredOn: "2026-10-01", category: "Dues", description: "Dues for 2026-27", counterparty: null, paymentMethod: "CASH", checkNumber: null,
      voidedAt: new Date("2026-10-09T00:00:00Z"), voidReason: "Entered twice", duesMember: null,
    });
    const page = await render(ClubLedgerReceiptPage as never, receiptParams as never);
    expect(page).toContain("This payment was voided and no longer counts.");
    expect(page).toContain("Entered twice");
    expect(page).toContain("Not recorded"); // no payer on the line
  });

  it("uses the name on the line for money in that is not dues", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockResolvedValue({
      id: "line-1", amountCents: 5000, occurredOn: "2026-10-01", category: "Donation", description: "Gift", counterparty: "Synthetic Donor", paymentMethod: null, checkNumber: null,
      voidedAt: null, voidReason: null, duesMember: null,
    });
    const page = await render(ClubLedgerReceiptPage as never, receiptParams as never);
    expect(page).toContain("Synthetic Donor");
    expect(page).not.toContain("Paid by");
  });

  it("is not found for a line that is not this club's or is money out, because the lookup is scoped to money in for this club", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockResolvedValue(null);
    await expect(ClubLedgerReceiptPage(receiptParams)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.prisma.clubLedgerEntry.findFirst.mock.calls[0]![0].where).toEqual({ id: "line-1", organizationId: "club-1", kind: "INCOME" });
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("tells a club %s it is not part of their role", async (role) => {
    signedInAs(role);
    expect(await render(ClubLedgerReceiptPage as never, receiptParams as never)).toContain("This page isn&#x27;t part of your club role");
    expect(mocks.prisma.clubLedgerEntry.findFirst).not.toHaveBeenCalled();
  });

  it("is not found while the ledger is off, and gives other clubs, an Area Coordinator and unacting staff nothing", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    signedInAs("DIRECTOR");
    await expect(ClubLedgerReceiptPage(receiptParams)).rejects.toThrow("NEXT_NOT_FOUND");
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
    signedInAs("DIRECTOR", "club-2");
    expect(await ClubLedgerReceiptPage(receiptParams)).toBeNull();
    signedInAs(null);
    expect(await ClubLedgerReceiptPage(receiptParams)).toBeNull();
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubLedgerReceiptPage(receiptParams)).toBeNull();
    expect(mocks.prisma.clubLedgerEntry.findFirst).not.toHaveBeenCalled();
  });
});

describe("the year-end summary page", () => {
  it.each(["DIRECTOR", "DEPUTY"] as const)("shows a club %s carried in, money in and out by category, the ending balance and the dues", async (role) => {
    signedInAs(role);
    const page = await render(ClubLedgerSummaryPage);
    expect(page).toContain("Year-end summary, 2026");
    expect(page).toContain("Carried in from earlier years");
    expect(page).toContain(`<span translate="no">$99.00</span>`); // carried in from 2025
    expect(page).toContain("Money in, by category");
    expect(page).toContain("Money out, by category");
    expect(page).toContain("Supplies");
    expect(page).toContain("Balance at end of 2026");
    expect(page).toContain(`<span translate="no">$113.00</span>`); // 99 + 20 - 6
    expect(page).toContain("Dues for club year 2026-27");
    expect(page).toContain("Dues collected");
    expect(page).toContain("Dues still owed");
    expect(page).toContain("Sam Rivers");
    expect(page).toContain("Print summary");
  });

  it("holds no birth date, contact, address or health detail: the roster read selects only a name, type, status and dues amount", async () => {
    signedInAs("DIRECTOR");
    const page = await render(ClubLedgerSummaryPage);
    expect(page).not.toMatch(/birth|email|phone|address|allerg|medical|guardian|parent/i);
    const select = mocks.prisma.clubRosterMember.findMany.mock.calls[0]![0].select as Record<string, unknown>;
    expect(Object.keys(select).sort()).toEqual(["attendeeType", "duesAmount", "id", "person", "status"]);
    expect(select.person).toEqual({ select: { firstName: true, lastName: true } });
  });

  it("takes the ledger year and the club year from the address", async () => {
    signedInAs("DIRECTOR");
    await render(ClubLedgerSummaryPage, { ...pageParams, searchParams: Promise.resolve({ year: "2025", clubYear: "2025-26" }) });
    expect(mocks.prisma.clubLedgerEntry.findMany.mock.calls.find(([args]) => args.where.occurredOn?.lt)![0].where.occurredOn).toEqual({ lt: "2026-01-01" });
    expect(mocks.prisma.clubDuesSetting.findUnique.mock.calls[0]![0].where.organizationId_clubYear.clubYear).toBe("2025-26");
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("tells a club %s it is not part of their role, with no data read", async (role) => {
    signedInAs(role);
    expect(await render(ClubLedgerSummaryPage)).toContain("This page isn&#x27;t part of your club role");
    nothingRead();
  });

  it("is not found while off, and gives other clubs, an Area Coordinator and unacting staff nothing", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    signedInAs("DIRECTOR");
    await expect(ClubLedgerSummaryPage(pageParams)).rejects.toThrow("NEXT_NOT_FOUND");
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue({ id: "feature-1" });
    signedInAs("DIRECTOR", "club-2");
    expect(await ClubLedgerSummaryPage(pageParams)).toBeNull();
    signedInAs(null);
    expect(await ClubLedgerSummaryPage(pageParams)).toBeNull();
    actingAsDirector("club-2");
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect(await ClubLedgerSummaryPage(pageParams)).toBeNull();
    nothingRead();
  });
});

describe("dues routes are checked on the server", () => {
  const attempts: Array<[string, () => Promise<Response>]> = [
    ["read", () => GET_DUES(get(), orgParams)],
    ["set dues", () => PUT_DUES(json("PUT", goodSetting, "/dues"), orgParams)],
    ["set a member's amount", () => PUT_MEMBER(json("PUT", { amountCents: 500 }, "/dues/members/member-1"), memberParams)],
    ["record a payment", () => POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams)],
  ];

  it.each(["DIRECTOR", "DEPUTY"] as const)("lets a club %s read, set dues, set a member's amount and record a payment, attributed to their own account", async (role) => {
    signedInAs(role);
    const statuses = await Promise.all(attempts.map(async ([, attempt]) => (await attempt()).status));
    expect(statuses).toEqual([200, 200, 200, 201]);
    expect(mocks.prisma.clubDuesSetting.upsert.mock.calls[0]![0]).toMatchObject({
      where: { organizationId_clubYear: { organizationId: "club-1", clubYear: "2026-27" } },
      update: { defaultAmountCents: 2500, staffAmountCents: 1000, youthAmountCents: null, updatedByAccountId: "account-1", updatedByUserId: null },
    });
    expect(mocks.prisma.clubDuesMemberAmount.upsert.mock.calls[0]![0]).toMatchObject({ where: { rosterMemberId: "member-1" }, create: { organizationId: "club-1", rosterMemberId: "member-1", amountCents: 500 } });
    expect(mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action).sort()).toEqual(["CLUB_DUES_MEMBER_AMOUNT_SET", "CLUB_DUES_PAYMENT_RECORDED", "CLUB_DUES_SET"]);
  });

  it("records a payment as one money-in line under Dues linked to the member, with the method and check number", async () => {
    signedInAs("DIRECTOR");
    const response = await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams);
    expect(await response.json()).toEqual({ entry: { id: "line-9" }, duplicate: false });
    expect(mocks.prisma.clubLedgerEntry.create.mock.calls[0]![0].data).toMatchObject({
      organizationId: "club-1",
      kind: "INCOME",
      amountCents: 1500,
      occurredOn: "2026-11-18",
      category: "Dues",
      description: "Dues for 2026-27",
      counterparty: "Sam Rivers",
      duesRosterMemberId: "member-1",
      paymentMethod: "CHECK",
      checkNumber: "1042",
      idempotencyKey: "pay-0123456789",
      createdByAccountId: "account-1",
      createdByUserId: null,
    });
    expect(mocks.prisma.clubRosterMember.findFirst.mock.calls[0]![0].where).toEqual({ id: "member-1", organizationId: "club-1", status: "ACTIVE", personId: { not: null } });
  });

  it("drops a check number that is not for a check", async () => {
    signedInAs("DIRECTOR");
    await POST_PAYMENT(json("POST", { ...goodPayment, method: "CASH", checkNumber: undefined }, "/dues/members/member-1/payments"), memberParams);
    expect(mocks.prisma.clubLedgerEntry.create.mock.calls[0]![0].data).toMatchObject({ paymentMethod: "CASH", checkNumber: null });
  });

  it("adds one line for a double submit: the second send with the same key gets the first line back and writes nothing", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async (args: { where: { idempotencyKey?: string } }) => args.where.idempotencyKey ? { id: "line-9", duesRosterMemberId: "member-1", amountCents: 1500, occurredOn: "2026-11-18" } : null);
    const response = await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entry: { id: "line-9" }, duplicate: true });
    nothingWritten();
  });

  it("gives the first line back when two sends race on the unique key", async () => {
    signedInAs("DIRECTOR");
    let lookups = 0;
    mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async (args: { where: { idempotencyKey?: string } }) => {
      if (!args.where.idempotencyKey) return null;
      lookups += 1;
      return lookups === 1 ? null : { id: "line-9", duesRosterMemberId: "member-1", amountCents: 1500, occurredOn: "2026-11-18" };
    });
    mocks.prisma.clubLedgerEntry.create.mockRejectedValue(Object.assign(new Error("Unique constraint failed"), { code: "P2002" }));
    const response = await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entry: { id: "line-9" }, duplicate: true });
    expect(mocks.writeAuditLog).not.toHaveBeenCalled();
  });

  it("answers 409 when the same key was used for a different member", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async (args: { where: { idempotencyKey?: string } }) => args.where.idempotencyKey ? { id: "line-9", duesRosterMemberId: "member-2", amountCents: 1500, occurredOn: "2026-11-18" } : null);
    expect((await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams)).status).toBe(409);
    nothingWritten();
  });

  it("answers 409 when the same key comes back with a different amount or date", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async (args: { where: { idempotencyKey?: string } }) => args.where.idempotencyKey ? { id: "line-9", duesRosterMemberId: "member-1", amountCents: 1500, occurredOn: "2026-11-18" } : null);
    expect((await POST_PAYMENT(json("POST", { ...goodPayment, amountCents: 2500 }, "/dues/members/member-1/payments"), memberParams)).status).toBe(409);
    expect((await POST_PAYMENT(json("POST", { ...goodPayment, occurredOn: "2026-11-19" }, "/dues/members/member-1/payments"), memberParams)).status).toBe(409);
    nothingWritten();
  });

  it("gives the first line back for a retry sent after the member left the active roster", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubLedgerEntry.findFirst.mockImplementation(async (args: { where: { idempotencyKey?: string } }) => args.where.idempotencyKey ? { id: "line-9", duesRosterMemberId: "member-1", amountCents: 1500, occurredOn: "2026-11-18" } : null);
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(null);
    const response = await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ entry: { id: "line-9" }, duplicate: true });
    nothingWritten();
  });

  it("audits ids, kind and amount only, never a name, a check number or a method", async () => {
    signedInAs("DIRECTOR");
    await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams);
    const [entry] = mocks.writeAuditLog.mock.calls.map(([audit]) => audit);
    expect(entry.metadata).toEqual({ organizationId: "club-1", entryId: "line-9", rosterMemberId: "member-1", kind: "INCOME", amountCents: 1500, actorAttendeeAccountId: "account-1" });
    expect(JSON.stringify(entry)).not.toMatch(/Sam|Rivers|1042|CHECK/);
  });

  it("clears a member's own amount with null", async () => {
    signedInAs("DIRECTOR");
    expect((await PUT_MEMBER(json("PUT", { amountCents: null }, "/dues/members/member-1"), memberParams)).status).toBe(200);
    expect(mocks.prisma.clubDuesMemberAmount.deleteMany.mock.calls[0]![0].where).toEqual({ rosterMemberId: "member-1", organizationId: "club-1" });
    expect(mocks.prisma.clubDuesMemberAmount.upsert).not.toHaveBeenCalled();
    expect(mocks.writeAuditLog.mock.calls[0]![0].metadata).toMatchObject({ rosterMemberId: "member-1", amountCents: null });
  });

  it("answers 404 for a member who is not on this club's active roster, and writes nothing", async () => {
    signedInAs("DIRECTOR");
    mocks.prisma.clubRosterMember.findFirst.mockResolvedValue(null);
    expect((await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams)).status).toBe(404);
    expect((await PUT_MEMBER(json("PUT", { amountCents: 500 }, "/dues/members/member-1"), memberParams)).status).toBe(404);
    nothingWritten();
  });

  it.each(["REGISTRAR", "REPORTER"] as const)("refuses a club %s with 403 on every call and touches nothing", async (role) => {
    signedInAs(role);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(403);
    nothingWritten();
    nothingRead();
  });

  it("answers 404 to another club's director and to an Area Coordinator with no role here", async () => {
    signedInAs("DIRECTOR", "club-2");
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    signedInAs(null);
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    nothingWritten();
    nothingRead();
  });

  it("answers 401 to staff with no act-as, and to staff acting as another club's director", async () => {
    mocks.currentStaffActingContext.mockResolvedValue(null);
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    mocks.currentStaffActingContext.mockResolvedValue({ role: "CLUB_DIRECTOR", organizationId: "club-2", userId: "staff-1", staffSessionId: "s", actAsId: "act-1" });
    for (const [, attempt] of attempts) expect((await attempt()).status).toBe(401);
    nothingWritten();
    nothingRead();
  });

  it("records staff acting as this club's director by user and act-as", async () => {
    actingAsDirector();
    mocks.getCurrentAttendee.mockResolvedValue({ account: null, via: null, sessionId: null });
    expect((await POST_PAYMENT(json("POST", goodPayment, "/dues/members/member-1/payments"), memberParams)).status).toBe(201);
    expect(mocks.prisma.clubLedgerEntry.create.mock.calls[0]![0].data).toMatchObject({ createdByUserId: "staff-1", createdByAccountId: null });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({ actorUserId: "staff-1", metadata: { actAsId: "act-1" } });
  });

  it("answers 404 and touches nothing while the ledger is off, even for a director, and the same for a registrar", async () => {
    mocks.prisma.clubOptionalFeature.findUnique.mockResolvedValue(null);
    for (const role of ["DIRECTOR", "REGISTRAR"] as const) {
      signedInAs(role);
      for (const [, attempt] of attempts) expect((await attempt()).status).toBe(404);
    }
    nothingWritten();
    nothingRead();
  });

  it("answers 429 when rate limited, before writing", async () => {
    signedInAs("DIRECTOR");
    mocks.rateLimit.mockResolvedValue({ allowed: false, decisions: [] });
    for (const [name, attempt] of attempts.slice(1)) expect([name, (await attempt()).status]).toEqual([name, 429]);
    nothingWritten();
  });

  it.each([
    ["a zero payment", { ...goodPayment, amountCents: 0 }],
    ["a negative payment", { ...goodPayment, amountCents: -5 }],
    ["an impossible date", { ...goodPayment, occurredOn: "2026-02-30" }],
    ["an unknown method", { ...goodPayment, method: "CARD" }],
    ["no key", { ...goodPayment, idempotencyKey: undefined }],
    ["a member id in the body", { ...goodPayment, rosterMemberId: "member-2" }],
  ])("answers 400 for %s and writes nothing", async (_name, body) => {
    signedInAs("DIRECTOR");
    expect((await POST_PAYMENT(json("POST", body, "/dues/members/member-1/payments"), memberParams)).status).toBe(400);
    nothingWritten();
  });

  it("answers 400 for dues with a bad club year or amount and writes nothing", async () => {
    signedInAs("DIRECTOR");
    expect((await PUT_DUES(json("PUT", { ...goodSetting, clubYear: "2026-30" }, "/dues"), orgParams)).status).toBe(400);
    expect((await PUT_DUES(json("PUT", { ...goodSetting, defaultAmountCents: -1 }, "/dues"), orgParams)).status).toBe(400);
    nothingWritten();
  });

  it("returns the dues for the club year asked for", async () => {
    signedInAs("DIRECTOR");
    const body = await (await GET_DUES(get("?clubYear=2026-27"), orgParams)).json() as { dues: { clubYear: string; totals: { owedCents: number } } };
    expect(body.dues.clubYear).toBe("2026-27");
    expect(body.dues.totals.owedCents).toBe(1500);
  });
});

describe("voiding a dues payment un-pays it, and a dues payment stays a dues payment", () => {
  it("voids the member's payment through the ledger's own void, audited as a void", async () => {
    signedInAs("DIRECTOR");
    expect((await VOID(json("POST", { reason: "Bounced" }, "/line-1/void"), entryParams)).status).toBe(200);
    expect(mocks.prisma.clubLedgerEntry.updateMany.mock.calls[0]![0]).toMatchObject({ where: { id: "line-1", organizationId: "club-1", voidedAt: null }, data: { voidReason: "Bounced" } });
    expect(mocks.writeAuditLog.mock.calls[0]![0].action).toBe("CLUB_LEDGER_ENTRY_VOIDED");
  });

  const line = { kind: "INCOME", amountCents: 1500, occurredOn: "2026-11-18", category: "Dues", description: "Dues for 2026-27" };

  it("lets a dues payment's amount, date and description change", async () => {
    signedInAs("DIRECTOR");
    expect((await PATCH(json("PATCH", line, "/line-1"), entryParams)).status).toBe(200);
  });

  it("refuses to turn a dues payment into money out or another category, so the member's paid amount and the ledger can't disagree", async () => {
    signedInAs("DIRECTOR");
    expect((await PATCH(json("PATCH", { ...line, kind: "EXPENSE" }, "/line-1"), entryParams)).status).toBe(409);
    expect((await PATCH(json("PATCH", { ...line, category: "Donation" }, "/line-1"), entryParams)).status).toBe(409);
    expect(mocks.prisma.clubLedgerEntry.updateMany).not.toHaveBeenCalled();
  });
});
