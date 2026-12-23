import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ payouts: [] as Row[], lines: [] as Row[], sync: null as Row | null }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/logger", () => ({ logError: vi.fn() }));
vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    squarePayoutSync: {
      createMany: async () => { db.sync ??= { environment: "sandbox", lastAttemptAt: null, lastSucceededAt: null, lastError: null, pendingPayouts: 0 }; },
      findUnique: async () => (db.sync ? { ...db.sync } : null),
      updateMany: async ({ data, where }: { data: Row; where: { OR: [unknown, { lastAttemptAt: { lte: Date } }] } }) => {
        const last = db.sync?.lastAttemptAt as Date | null;
        if (last && last > where.OR[1].lastAttemptAt.lte) return { count: 0 };
        Object.assign(db.sync!, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: Row }) => Object.assign(db.sync!, data),
    },
    squarePayout: {
      findFirst: async () => db.payouts[0] ?? null,
      findMany: async () => db.payouts.map((row) => ({ ...row })),
      upsert: async ({ where, create, update }: { where: { environment_providerPayoutId: { providerPayoutId: string } }; create: Row; update: Row }) => {
        const found = db.payouts.find((row) => row.providerPayoutId === where.environment_providerPayoutId.providerPayoutId);
        if (found) Object.assign(found, update);
        else db.payouts.push({ id: `row_${db.payouts.length}`, entriesVersion: null, ...create });
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => Object.assign(db.payouts.find((row) => row.id === where.id)!, data),
    },
    squarePayoutEntry: {
      deleteMany: async ({ where }: { where: { payoutId: string } }) => { db.lines = db.lines.filter((line) => line.payoutId !== where.payoutId); },
      createMany: async ({ data }: { data: Row[] }) => { db.lines.push(...data); },
    },
    $transaction: async (steps: Promise<unknown>[]) => Promise.all(steps),
  }),
}));

import { getSquareConfiguration } from "@/modules/payments/square-config-domain";
import { squareFigures, totalSquare, squareAmount, type SquareLine } from "@/modules/payments/square-money-domain";
import { syncSquarePayouts } from "@/modules/payments/square-payouts-sync";
import { buildMoneyAcrossEvents, transactionCsvRows, summaryCsvRows } from "@/modules/payments/money-across-events-domain";

const paymentId = "bP9mAsEMYPUGjjGNaNO5ZDVyLhSZY";
const refundId = `${paymentId}_KSsdbsCqdFnC4wS2YIPeZBHKD`;
const line = (over: Partial<SquareLine> = {}): SquareLine => ({
  type: "CHARGE", grossCents: 10_000, feeCents: 320, netCents: 9_680, providerPaymentId: paymentId, providerRefundId: null,
  payoutStatus: "PAID", arrivalDate: "2027-03-05", ...over,
});
const card = (cents: number, id: string | null, kind: "payment" | "refund" = "payment") => ({ cents, card: true, key: id ? { kind, id } : null });

describe("what Square kept and what reached the bank", () => {
  it("shows the fee and deposit for a reported payment and its refund", () => {
    const figures = squareFigures(
      [card(10_000, paymentId), card(-2_000, refundId, "refund")],
      [line(), line({ type: "REFUND", grossCents: -2_000, feeCents: -64, netCents: -1_936, providerRefundId: refundId, arrivalDate: "2027-04-02" })],
    );
    expect(figures[0]).toEqual({ status: "Deposited", feeCents: 320, depositedCents: 9_680, onTheWayCents: 0, depositDate: "2027-03-05", amountDiffers: false, refundNotHere: false });
    expect(figures[1]).toMatchObject({ feeCents: -64, depositedCents: -1_936, depositDate: "2027-04-02" });
  });

  it("never shows zero for money Square has not reported, and never for cash", () => {
    const figures = squareFigures(
      [card(5_000, paymentId), card(700, "receipt 4471"), card(800, null), { cents: 900, card: false, key: null }],
      [],
    );
    expect(figures.map((figure) => figure?.status ?? null)).toEqual(["Not reported by Square yet", "Card payment not matched to Square", "Card payment not matched to Square", null]);
    expect(figures[0]).toMatchObject({ feeCents: null, depositedCents: null });
    const totals = totalSquare([{ cents: 5_000, square: figures[0] }]);
    expect(totals).toMatchObject({ notReportedCents: 5_000, notReportedRows: 1, reportedRows: 0 });
    expect(squareAmount(totals, totals.feeCents)).toBe("Not reported yet");
    expect(squareAmount(totalSquare([]), 0)).toBeNull();
  });

  it("keeps money on the way apart, drops a failed deposit, takes a dispute off the deposit and flags another amount", () => {
    const sent = squareFigures([card(10_000, paymentId)], [line({ payoutStatus: "SENT" })])[0]!;
    expect(sent).toMatchObject({ status: "On the way to the bank", depositedCents: 0, onTheWayCents: 9_680, depositDate: null });
    expect(squareFigures([card(10_000, paymentId)], [line({ payoutStatus: "FAILED" })])[0]).toMatchObject({ status: "Deposit failed", feeCents: null });
    const disputed = squareFigures([card(10_000, paymentId)], [line(), line({ type: "DISPUTE", grossCents: -10_000, feeCents: 0, netCents: -10_000 })])[0]!;
    expect(disputed).toMatchObject({ depositedCents: -320, feeCents: 320, amountDiffers: false });
    expect(squareFigures([card(9_000, paymentId)], [line()])[0]!.amountDiffers).toBe(true);
  });

  it("never reads a dispute or fee line alone as a payment with no fee", () => {
    const dispute = line({ type: "OPEN_DISPUTE", grossCents: -10_000, feeCents: 0, netCents: -10_000 });
    expect(squareFigures([card(10_000, paymentId)], [dispute])[0]).toMatchObject({ status: "Not reported by Square yet", feeCents: null, depositedCents: null });
    expect(squareFigures([card(10_000, paymentId)], [line({ payoutStatus: "FAILED" }), dispute])[0]).toMatchObject({ status: "Deposit failed", feeCents: null });
  });

  it("counts a fee Square sends on its own line", () => {
    const figure = squareFigures([card(10_000, paymentId)], [
      line({ feeCents: 0, netCents: 10_000 }),
      line({ type: "PROCESSING_FEE", grossCents: -320, feeCents: 0, netCents: -320 }),
    ])[0]!;
    expect(figure).toMatchObject({ feeCents: 320, depositedCents: 9_680 });
  });

  it("says why there is no amount instead of saying there was no card money", () => {
    const words = (lines: SquareLine[], id: string) => {
      const totals = totalSquare([{ cents: 700, square: squareFigures([card(700, id)], lines)[0] }]);
      return squareAmount(totals, totals.feeCents);
    };
    expect(words([], "receipt 12")).toBe("Not matched to Square");
    expect(words([line({ payoutStatus: "FAILED" })], paymentId)).toBe("Deposit failed");
  });

  it("warns in a download when Square's figures are behind", () => {
    const data = buildMoneyAcrossEvents([], [], { from: null, to: null });
    const state = { configured: true, lastReadAt: "2027-03-10T12:00:00.000Z", problem: "Square could not be read.", pendingPayouts: 3 };
    for (const rows of [summaryCsvRows(data, state), transactionCsvRows(data, state)]) {
      expect(rows).toContainEqual(["Square figures are NOT COMPLETE", "Bank deposits still to be read: 3"]);
      expect(rows).toContainEqual(["Square problem", "Square could not be read."]);
    }
  });

  it("flags a refund made in Square that is not recorded here", () => {
    const refund = line({ type: "REFUND", grossCents: -2_000, feeCents: -64, netCents: -1_936, providerRefundId: refundId });
    expect(squareFigures([card(10_000, paymentId)], [line(), refund])[0]).toMatchObject({ depositedCents: 9_680, refundNotHere: true });
    expect(squareFigures([card(10_000, paymentId), card(-2_000, refundId, "refund")], [line(), refund])[0]).toMatchObject({ refundNotHere: false });
  });

  it("counts one Square payment once when two rows carry its reference", () => {
    const figures = squareFigures([card(10_000, paymentId), card(10_000, paymentId)], [line()]);
    expect(figures[1]).toMatchObject({ status: "Same Square payment as another row", feeCents: null });
  });

  it("reaches the downloads without the recorded reference travelling with the row", () => {
    const data = buildMoneyAcrossEvents(
      [{ eventId: "a", eventName: "Retreat", balances: { netDueCents: 0, outstandingCents: 0, churchStillOwedCents: 0 }, notCounted: { pendingCents: 0, openDisputeCents: 0, lostDisputeCents: 0 }, reportAddsUp: true, registrationNetPaidCents: 10_000, churchReceivedCents: 0 }],
      [{ eventId: "a", date: "2027-03-01", source: "REGISTRATION", type: "Payment", method: "Card", cents: 10_000, reference: "REG-1", externalReference: "Note on file", card: true, squareKey: { kind: "payment", id: paymentId } }],
      { from: null, to: null },
      [line()],
    );
    expect(JSON.stringify(data.entries)).not.toContain(paymentId);
    expect(transactionCsvRows(data).at(-1)!.slice(-6)).toEqual([100, 3.2, 96.8, 0, "2027-03-05", "Deposited"]);
    const total = summaryCsvRows(data).at(-1)!;
    expect(total.slice(-9)).toEqual([100, 3.2, 96.8, 0, 0, 0, 0, 0, 0]);
  });
});

const configuration = getSquareConfiguration({
  SQUARE_ENVIRONMENT: "sandbox", SQUARE_APPLICATION_ID: "sandbox-test", SQUARE_LOCATION_ID: "LOC", SQUARE_ACCESS_TOKEN: "synthetic-token",
  SQUARE_WEBHOOK_SIGNATURE_KEY: "synthetic-key", APP_BASE_URL: "https://events.imsda.test",
});

/** A pretend Square: two pages of payouts, and lines per payout. It records every request it gets. */
function fakeSquare(options: { fail?: { path: string; status: number; code: string } } = {}) {
  const calls: Array<{ url: URL; method: string }> = [];
  const payout = (id: string, version = 1) => ({ id, status: "PAID", location_id: "LOC", amount_money: { amount: 9_680 }, created_at: "2027-03-03T12:00:00Z", arrival_date: "2027-03-05", version });
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, method: init?.method ?? "GET" });
    if (options.fail && url.pathname === options.fail.path) return Response.json({ errors: [{ code: options.fail.code, detail: "No." }] }, { status: options.fail.status });
    if (url.pathname === "/v2/payouts") {
      return Response.json(url.searchParams.get("cursor") ? { payouts: [payout("po_2")] } : { payouts: [payout("po_1")], cursor: "next" });
    }
    const id = url.pathname.split("/")[3];
    return Response.json({ payout_entries: [{ id: `e_${id}`, type: "CHARGE", gross_amount_money: { amount: 10_000 }, fee_amount_money: { amount: 320 }, net_amount_money: { amount: 9_680 }, type_charge_details: { payment_id: paymentId } }] });
  }) as typeof fetch;
  return { fetcher, calls };
}

describe("reading Square payouts", () => {
  beforeEach(() => { db.payouts = []; db.lines = []; db.sync = null; });
  const now = new Date("2027-03-10T12:00:00Z");

  it("stores every page and its lines using only GET requests", async () => {
    const square = fakeSquare();
    const result = await syncSquarePayouts({ now, configuration, fetcher: square.fetcher });
    expect(result).toMatchObject({ status: "SUCCEEDED", pending: 0 });
    expect(db.payouts.map((row) => row.providerPayoutId)).toEqual(["po_1", "po_2"]);
    expect(db.lines).toHaveLength(2);
    expect(db.lines[0]).toMatchObject({ providerPaymentId: paymentId, providerRefundId: null, feeCents: 320, netCents: 9_680 });
    expect(square.calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("waits between reads and does not read unchanged payouts again", async () => {
    await syncSquarePayouts({ now, configuration, fetcher: fakeSquare().fetcher });
    expect(await syncSquarePayouts({ now: new Date(now.getTime() + 5 * 60_000), configuration, fetcher: fakeSquare().fetcher })).toEqual({ status: "TOO_SOON" });
    const later = fakeSquare();
    await syncSquarePayouts({ now: new Date(now.getTime() + 2 * 60 * 60_000), configuration, fetcher: later.fetcher });
    expect(later.calls.some((call) => call.url.pathname.endsWith("payout-entries"))).toBe(false);
    expect(db.lines).toHaveLength(2);
  });

  it("says which permission is missing and keeps the last good read", async () => {
    const result = await syncSquarePayouts({ now, configuration, fetcher: fakeSquare({ fail: { path: "/v2/payouts", status: 403, code: "INSUFFICIENT_SCOPES" } }).fetcher });
    expect(result).toMatchObject({ status: "FAILED", message: expect.stringContaining("PAYOUTS_READ") });
    expect(db.sync).toMatchObject({ lastSucceededAt: null, lastError: expect.stringContaining("PAYOUTS_READ") });
  });

  it("still reads the other payouts when one is refused, and leaves that one to try again", async () => {
    const result = await syncSquarePayouts({ now, configuration, fetcher: fakeSquare({ fail: { path: "/v2/payouts/po_1/payout-entries", status: 404, code: "NOT_FOUND" } }).fetcher });
    expect(result.status).toBe("FAILED");
    expect(db.lines).toHaveLength(1);
    expect(db.sync).toMatchObject({ pendingPayouts: 1, lastSucceededAt: now });
    // A refused payout waits the hour like any other read, instead of being asked for on every sweep.
    expect(await syncSquarePayouts({ now: new Date(now.getTime() + 5 * 60_000), configuration, fetcher: fakeSquare().fetcher })).toEqual({ status: "TOO_SOON" });
  });

  it("does nothing when Square is not set up", async () => {
    expect(await syncSquarePayouts({ now, configuration: getSquareConfiguration({}) })).toEqual({ status: "NOT_CONFIGURED" });
    expect(db.sync).toBeNull();
  });
});
