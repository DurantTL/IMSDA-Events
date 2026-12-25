import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCurrentSession: vi.fn(),
  listEventsForUser: vi.fn(),
  findActiveMembership: vi.fn(),
  loadEventMoneyReport: vi.fn(),
  writeAuditLog: vi.fn(),
  syncSquarePayouts: vi.fn(),
  prisma: {
    payment: { findMany: vi.fn() },
    invoicePayment: { findMany: vi.fn() },
    dayPassOrder: { findMany: vi.fn() },
    merchandiseOrder: { findMany: vi.fn() },
    scholarshipContribution: { findMany: vi.fn() },
    assetLedgerEntry: { findMany: vi.fn() },
    paymentDispute: { findMany: vi.fn() },
    splitPayment: { findMany: vi.fn(async () => []) },
    squarePayoutEntry: { findMany: vi.fn() },
    squarePayoutSync: { findUnique: vi.fn(async () => null) },
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => mocks.prisma }));
vi.mock("@/modules/access/current-session", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/modules/events/repository", () => ({ listEventsForUser: mocks.listEventsForUser, findActiveMembership: mocks.findActiveMembership }));
vi.mock("@/modules/payments/event-money-report-repository", () => ({ loadEventMoneyReport: mocks.loadEventMoneyReport }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/payments/square-payouts-sync", () => ({ syncSquarePayouts: mocks.syncSquarePayouts }));

import { GET } from "@/app/api/admin/money-report/export/route";
import { POST as readSquare } from "@/app/api/admin/money-report/square-sync/route";
import { parseDateRange, safeReference, summaryCsvRows, transactionCsvRows } from "@/modules/payments/money-across-events-domain";
import { loadMoneyAcrossEvents } from "@/modules/payments/money-across-events-repository";

const user = { id: "user_one", email: "staff@example.test", displayName: "Staff", globalRole: null };
const at = (value: string) => new Date(value);
const report = (net: number, invoiced = 0, ok = true) => ({
  report: {
    charges: { netDueCents: 10_000 },
    outstandingCents: 2_500,
    paid: { totalCents: net },
    refundsCents: 0,
    unallocatedShared: { count: 0, cents: 0 },
    uncountedPayments: { PENDING: { count: 1, cents: 300 } },
    churchBilled: { invoices: { stillOwedCents: 700, receivedCents: invoiced } },
    check: { ok },
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getCurrentSession.mockResolvedValue({ user });
  mocks.listEventsForUser.mockResolvedValue([
    { id: "event_a", name: "Retreat", archivedAt: null },
    { id: "event_b", name: "Camporee", archivedAt: null },
    { id: "event_c", name: "Check-in only", archivedAt: null },
  ]);
  mocks.findActiveMembership.mockImplementation(async (_user: string, eventId: string) => ({
    role: eventId === "event_c" ? "CHECK_IN_STAFF" : "FINANCE_MANAGER", status: "ACTIVE", permissions: [],
  }));
  for (const model of Object.values(mocks.prisma)) if ("findMany" in model) model.findMany.mockResolvedValue([]);
  // event_a: $100.10 by card on March 1, $20.10 of it refunded on April 2. A late-evening Central time.
  mocks.prisma.payment.findMany.mockResolvedValue([{
    eventId: "event_a", amount: "100.10", method: "CARD_REFERENCE", externalReference: "sq-1",
    receivedAt: at("2027-03-02T05:30:00Z"), createdAt: at("2027-03-02T05:30:00Z"),
    registration: { confirmationCode: "REG-A" },
    refunds: [{ amount: "20.10", externalReference: "sq-r1", createdAt: at("2027-04-02T18:00:00Z") }],
  }]);
  mocks.prisma.invoicePayment.findMany.mockResolvedValue([
    { eventId: "event_b", kind: "PAYMENT", amountCents: 5_000, checkNumber: "101", receivedOn: at("2027-03-10T00:00:00Z"), invoice: { baseNumber: "INV-1" } },
    { eventId: "event_b", kind: "REVERSAL", amountCents: 5_000, checkNumber: null, receivedOn: at("2027-03-11T00:00:00Z"), invoice: { baseNumber: "INV-1" } },
  ]);
  mocks.prisma.dayPassOrder.findMany.mockResolvedValue([{ eventId: "event_b", totalCents: 1_500, paymentMethod: "CASH", paymentReference: null, paidAt: at("2027-03-12T18:00:00Z"), createdAt: at("2027-03-12T18:00:00Z"), confirmationCode: "DAY-1" }]);
  mocks.loadEventMoneyReport.mockImplementation(async (eventId: string) => (eventId === "event_a" ? report(8_000) : report(0)));
});

describe("money across events", () => {
  it("only ever includes events where the viewer may see money, whatever ids are asked for", async () => {
    const { choices, data } = await loadMoneyAcrossEvents(user, ["event_a", "event_c", "event_zzz"], parseDateRange(undefined, undefined));
    expect(choices.map((choice) => choice.id)).toEqual(["event_a", "event_b"]);
    expect(data.events.map((line) => line.eventId)).toEqual(["event_a"]);
    expect(mocks.prisma.payment.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { eventId: { in: ["event_a"] }, status: "SUCCEEDED" } }));
  });

  it("adds every total from the same rows the transactions download lists", async () => {
    const { data } = await loadMoneyAcrossEvents(user, null, parseDateRange(undefined, undefined));
    expect(data.events.flatMap((line) => line.problems)).toEqual([]);
    expect(data.combined.totals).toMatchObject({ receivedCents: 10_010 + 5_000 + 1_500, returnedCents: 2_010 + 5_000, netCents: 9_500 });
    const rows = transactionCsvRows(data).slice(4);
    expect(rows.reduce((sum, row) => sum + Math.round(Number(row[7]) * 100), 0)).toBe(data.combined.totals.netCents);
    expect(data.events.reduce((sum, line) => sum + line.totals.netCents, 0)).toBe(data.combined.totals.netCents);
    expect(data.combined.balances).toEqual({ netDueCents: 20_000, outstandingCents: 5_000, churchStillOwedCents: 1_400 });
  });

  it("limits money to the dates chosen, by Central date, and still checks every date", async () => {
    // 05:30 UTC on March 2 is March 1 in Central time.
    const { data } = await loadMoneyAcrossEvents(user, ["event_a"], parseDateRange("2027-03-01", "2027-03-01"));
    expect(data.entries.map((entry) => entry.cents)).toEqual([10_010]);
    expect(data.events[0].problems).toEqual([]);
  });

  it("says so when the rows and the event's own report differ", async () => {
    mocks.loadEventMoneyReport.mockResolvedValue(report(9_999, 0, false));
    const { data } = await loadMoneyAcrossEvents(user, ["event_a"], parseDateRange(undefined, undefined));
    expect(data.events[0].problems).toHaveLength(2);
    expect(summaryCsvRows(data).at(-1)).toContain("DOES NOT ADD UP: see the events above");
  });

  it("adds merchandise, scholarship gifts and deposits with their signs, and lists what is not counted", async () => {
    mocks.prisma.merchandiseOrder.findMany.mockResolvedValue([{ eventId: "event_a", totalCents: 1_200, paymentMethod: "CASH", paymentReference: null, paidAt: at("2027-03-05T18:00:00Z"), createdAt: at("2027-03-05T18:00:00Z"), receiptNumber: "M-0001" }]);
    mocks.prisma.scholarshipContribution.findMany.mockResolvedValue([
      { eventId: "event_a", amountCents: 4_000, method: "CHECK", receivedOn: at("2027-03-06T00:00:00Z") },
      { eventId: "event_a", amountCents: -4_000, method: "CHECK", receivedOn: at("2027-03-07T00:00:00Z") },
    ]);
    mocks.prisma.assetLedgerEntry.findMany.mockResolvedValue([
      { eventId: "event_a", kind: "DEPOSIT_RECEIVED", amountCents: 1_000, createdAt: at("2027-03-08T18:00:00Z"), registration: null },
      { eventId: "event_a", kind: "DEPOSIT_RETURNED", amountCents: 500, createdAt: at("2027-03-09T18:00:00Z"), registration: null },
    ]);
    mocks.prisma.paymentDispute.findMany.mockResolvedValue([
      { eventId: "event_a", amountCents: 900, state: "EVIDENCE_REQUIRED" },
      { eventId: "event_a", amountCents: 3_000, state: "LOST" },
      { eventId: "event_a", amountCents: 100, state: "ACCEPTED" },
    ]);
    const { data } = await loadMoneyAcrossEvents(user, ["event_a"], parseDateRange(undefined, undefined));
    expect(data.combined.totals.bySource).toMatchObject({ MERCHANDISE: 1_200, SCHOLARSHIP: 0, CASH_DEPOSIT: 500 });
    expect(data.combined.notCounted).toEqual({ pendingCents: 300, openDisputeCents: 900, lostDisputeCents: 3_100 });
  });

  it("never puts a staff note in a file", () => {
    expect(safeReference("1042", "CHECK")).toBe("1042");
    expect(safeReference("R2sTNvq8kLmP4xYz7aBcD9eF3gHiJ", "CARD_REFERENCE")).toBe("R2sTNvq8kLmP4xYz7aBcD9eF3gHiJ");
    expect(safeReference("Sample-Person", "CARD_REFERENCE")).toBe("Note on file");
    expect(safeReference("JohnSmith-5155550100", "CARD_REFERENCE")).toBe("Note on file");
    expect(safeReference("5155550100", "CHECK")).toBe("Note on file");
    expect(safeReference("Cash from Sample Person, call 515-555-0100", "CASH")).toBe("Note on file");
    expect(safeReference("515-555-0100", "CARD_REFERENCE")).toBe("Note on file");
    expect(safeReference("Sample Person", "CHECK")).toBe("Note on file");
    expect(safeReference(null, "CHECK")).toBe("");
  });

  it("reads a reversed date pair in order and ignores a bad date", () => {
    expect(parseDateRange("2027-05-01", "2027-01-01")).toEqual({ from: "2027-01-01", to: "2027-05-01" });
    expect(parseDateRange("soon", "2027-13-99")).toEqual({ from: null, to: null });
  });

  it("downloads for a signed-in finance user, audited per event, and refuses others", async () => {
    const get = () => GET(new Request("https://events.imsda.test/api/admin/money-report/export?kind=transactions&chosen=event_a"));
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("events-money-transactions-");
    expect(await response.text()).toContain("REG-A");
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(1);

    const status = async (query: string) => (await GET(new Request(`https://events.imsda.test/api/admin/money-report/export?${query}`))).status;
    expect(await status("kind=summary")).toBe(400);
    expect(await status("chosen=event_a&chosen=event_c")).toBe(403);
    expect(await status("all=1")).toBe(200);
    mocks.findActiveMembership.mockResolvedValue({ role: "REGISTRATION_MANAGER", status: "ACTIVE", permissions: [] });
    expect((await get()).status).toBe(403);
    mocks.findActiveMembership.mockResolvedValue({ role: "FINANCE_MANAGER", status: "INACTIVE", permissions: [] });
    expect((await get()).status).toBe(403);
    mocks.getCurrentSession.mockResolvedValue({ user: null });
    expect((await get()).status).toBe(401);
  });
});

describe("reading Square on request", () => {
  const press = (origin = "https://events.imsda.test") => readSquare(new Request("https://events.imsda.test/api/admin/money-report/square-sync", { method: "POST", headers: { origin, host: "events.imsda.test" } }));

  it("is for signed-in finance users on this site only", async () => {
    mocks.syncSquarePayouts.mockResolvedValue({ status: "SUCCEEDED", payouts: 1, pending: 0 });
    expect((await press("https://elsewhere.test")).status).toBe(403);
    mocks.getCurrentSession.mockResolvedValueOnce({ user: null });
    expect((await press()).status).toBe(401);
    mocks.listEventsForUser.mockResolvedValueOnce([{ id: "event_c", name: "Check-in only", archivedAt: null }]);
    expect((await press()).status).toBe(403);
    expect(mocks.syncSquarePayouts).not.toHaveBeenCalled();
    const response = await press();
    expect(response.status).toBe(200);
    expect(mocks.syncSquarePayouts).toHaveBeenCalledWith({ manual: true });
  });
});
