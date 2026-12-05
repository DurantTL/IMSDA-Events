import { describe, expect, it } from "vitest";
import {
  buildClubDuesView,
  buildYearEndSummary,
  clubYearStartingIn,
  defaultSummaryClubYear,
  duesAmountFor,
  filterDuesRows,
  isClubYear,
  parseClubYear,
  parseDuesFilter,
  receiptNumber,
  type ClubDuesRates,
  type DuesMemberInput,
  type DuesPaymentInput,
} from "@/modules/club-ledger/dues-domain";
import type { LedgerRow } from "@/modules/club-ledger/domain";
import { clubDuesMemberAmountSchema, clubDuesPaymentSchema, clubDuesSettingSchema } from "@/modules/club-ledger/schemas";

/**
 * Dues math for the club ledger (#1693, piece 2): who owes what, part payments, a voided payment un-paying, club year
 * and calendar year boundaries, the receipt number, the year-end summary, and what the routes accept. Pure; synthetic data only.
 */

const rates: ClubDuesRates = { defaultAmountCents: 2500, byType: { STAFF: 1000 } };
const member = (id: string, patch: Partial<DuesMemberInput> = {}): DuesMemberInput => ({ id, firstName: "Sam", lastName: id, attendeeType: "YOUTH", overrideCents: null, active: true, ...patch });
const payment = (entryId: string, rosterMemberId: string, amountCents: number, patch: Partial<DuesPaymentInput> = {}): DuesPaymentInput => ({
  entryId, rosterMemberId, amountCents, occurredOn: "2026-10-01", method: "CASH", checkNumber: null, voidedAt: null, createdAt: new Date("2026-10-01T12:00:00Z"), ...patch,
});

describe("club years", () => {
  it("accepts a club year written the way the roster writes it and nothing else", () => {
    expect(["2026-27", "2099-00", "2000-01"].every(isClubYear)).toBe(true);
    expect(["2026-28", "2026", "26-27", "2026-2027", "1999-00", "2100-01", "", null, 2026].some(isClubYear)).toBe(false);
  });

  it("names the club year that starts in a calendar year, across the century", () => {
    expect(clubYearStartingIn(2026)).toBe("2026-27");
    expect(clubYearStartingIn(2099)).toBe("2099-00");
    expect(parseClubYear("2026-27")).toBe("2026-27");
    expect(parseClubYear(["2026-27", "x"])).toBe("2026-27");
    expect(parseClubYear("nonsense")).toBeUndefined();
  });

  it("shows dues for the current club year in the current year, and for the club year that starts then in any other year", () => {
    expect(defaultSummaryClubYear(2027, 2027, "2026-27")).toBe("2026-27");
    expect(defaultSummaryClubYear(2025, 2027, "2026-27")).toBe("2025-26");
  });

  it("reads the filter, defaulting to everyone", () => {
    expect(parseDuesFilter("owing")).toBe("owing");
    expect(parseDuesFilter(["owing"])).toBe("owing");
    expect(parseDuesFilter("other")).toBe("all");
    expect(parseDuesFilter(undefined)).toBe("all");
  });
});

describe("what a member owes", () => {
  it("uses the member's own amount first, then the amount for their type, then the club's", () => {
    expect(duesAmountFor(rates, member("a"))).toBe(2500);
    expect(duesAmountFor(rates, member("a", { attendeeType: "STAFF" }))).toBe(1000);
    expect(duesAmountFor(rates, member("a", { attendeeType: "STAFF", overrideCents: 500 }))).toBe(500);
    expect(duesAmountFor(rates, member("a", { overrideCents: 4000 }))).toBe(4000);
  });

  it("lets zero waive the dues, for a member and for a type", () => {
    expect(duesAmountFor(rates, member("a", { overrideCents: 0 }))).toBe(0);
    expect(duesAmountFor({ defaultAmountCents: 2500, byType: { ADULT: 0 } }, member("a", { attendeeType: "ADULT" }))).toBe(0);
  });

  it("owes nothing when no dues are set, unless the member has their own amount, and nothing when not on the active roster", () => {
    expect(duesAmountFor(null, member("a"))).toBe(0);
    expect(duesAmountFor(null, member("a", { overrideCents: 700 }))).toBe(700);
    expect(duesAmountFor(rates, member("a", { active: false }))).toBe(0);
  });
});

describe("paid and still owed", () => {
  it("counts a part payment and what is left", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A")], [payment("p1", "A", 1000)]);
    expect(view.rows[0]).toMatchObject({ dueCents: 2500, paidCents: 1000, owedCents: 1500, status: "PARTIAL", creditCents: 0 });
    expect(view.totals).toEqual({ members: 1, membersOwing: 1, dueCents: 2500, paidCents: 1000, owedCents: 1500 });
  });

  it("adds several payments up to paid in full", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A")], [payment("p1", "A", 1000), payment("p2", "A", 1500)]);
    expect(view.rows[0]).toMatchObject({ paidCents: 2500, owedCents: 0, status: "PAID" });
    expect(view.totals.membersOwing).toBe(0);
  });

  it("puts the amount back on what is owed when a payment is voided (voiding un-pays)", () => {
    const voided = payment("p2", "A", 1500, { voidedAt: new Date("2026-10-05T00:00:00Z") });
    const view = buildClubDuesView("2026-27", rates, [member("A")], [payment("p1", "A", 1000), voided]);
    expect(view.rows[0]).toMatchObject({ paidCents: 1000, owedCents: 1500, status: "PARTIAL" });
    // The voided payment stays in the history, marked.
    expect(view.rows[0]!.payments.map((entry) => [entry.entryId, entry.isVoided])).toEqual([["p2", true], ["p1", false]]); // same day and time: the later id first
  });

  it("owes the whole amount when nothing, or only a voided payment, was paid", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A"), member("B")], [payment("p1", "B", 2500, { voidedAt: new Date() })]);
    expect(view.rows.map((row) => [row.memberId, row.owedCents, row.status])).toEqual([["A", 2500, "OWES"], ["B", 2500, "OWES"]]);
  });

  it("shows a payment beyond what is due as a credit and never as a negative amount owed", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A")], [payment("p1", "A", 3000)]);
    expect(view.rows[0]).toMatchObject({ owedCents: 0, creditCents: 500, status: "PAID" });
    expect(view.totals.owedCents).toBe(0);
  });

  it("says No dues for a waived member with no payments", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A", { overrideCents: 0 })], []);
    expect(view.rows[0]).toMatchObject({ dueCents: 0, owedCents: 0, status: "NO_DUES", hasOwnAmount: true });
  });

  it("lists nobody as owing, and says dues are not set, when the club has not set dues", () => {
    const view = buildClubDuesView("2026-27", null, [member("A")], []);
    expect(view.isSet).toBe(false);
    expect(view.totals).toMatchObject({ dueCents: 0, owedCents: 0, membersOwing: 0 });
  });

  it("keeps a member who is no longer active only while a payment of theirs counts, owing nothing", () => {
    const left = member("Z", { active: false });
    const without = buildClubDuesView("2026-27", rates, [member("A"), left], []);
    expect(without.rows.map((row) => row.memberId)).toEqual(["A"]);
    const withPaid = buildClubDuesView("2026-27", rates, [member("A"), left], [payment("p1", "Z", 2500)]);
    expect(withPaid.rows.map((row) => [row.memberId, row.dueCents, row.paidCents, row.owedCents])).toEqual([["A", 2500, 0, 2500], ["Z", 0, 2500, 0]]);
    expect(withPaid.totals).toMatchObject({ dueCents: 2500, paidCents: 2500, owedCents: 2500 });
    const onlyVoided = buildClubDuesView("2026-27", rates, [left], [payment("p1", "Z", 2500, { voidedAt: new Date() })]);
    expect(onlyVoided.rows).toEqual([]);
  });

  it("sorts by last name, then first name, ignoring case", () => {
    const view = buildClubDuesView("2026-27", rates, [
      member("3", { firstName: "Zed", lastName: "adams" }),
      member("1", { firstName: "Amy", lastName: "Young" }),
      member("2", { firstName: "Bo", lastName: "Adams" }),
    ], []);
    expect(view.rows.map((row) => row.memberId)).toEqual(["2", "3", "1"]);
  });

  it("filters to who still owes without changing the club's totals", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A"), member("B")], [payment("p1", "A", 2500)]);
    expect(filterDuesRows(view.rows, "owing").map((row) => row.memberId)).toEqual(["B"]);
    expect(filterDuesRows(view.rows, "all")).toHaveLength(2);
    expect(view.totals.owedCents).toBe(2500);
  });

  it("keeps a payment on the club year of the roster row it belongs to, whatever its calendar year (a club year crosses New Year)", () => {
    const view = buildClubDuesView("2026-27", rates, [member("A")], [payment("p1", "A", 1000, { occurredOn: "2026-12-31" }), payment("p2", "A", 1500, { occurredOn: "2027-01-01" })]);
    expect(view.rows[0]).toMatchObject({ paidCents: 2500, status: "PAID" });
    expect(view.rows[0]!.payments.map((entry) => entry.occurredOn)).toEqual(["2027-01-01", "2026-12-31"]);
  });
});

describe("the receipt number", () => {
  it("is the same every time for a line and different between lines", () => {
    expect(receiptNumber("clx0abc12345def67890")).toBe(receiptNumber("clx0abc12345def67890"));
    expect(receiptNumber("clx0abc12345def67890")).toBe("R-DEF67890");
    expect(receiptNumber("clx0abc12345def67890")).not.toBe(receiptNumber("clx0abc12345def67891"));
  });

  it("is padded for a short id and ignores punctuation", () => {
    expect(receiptNumber("ab")).toBe("R-000000AB");
    expect(receiptNumber("a-b_c")).toBe("R-00000ABC");
  });
});

describe("the year-end summary", () => {
  const row = (id: string, kind: "INCOME" | "EXPENSE", amountCents: number, occurredOn: string, category: string, voided = false): LedgerRow => ({
    id, kind, amountCents, occurredOn, category, description: id, counterparty: null, voidedAt: voided ? new Date("2027-02-01T00:00:00Z") : null, voidReason: voided ? "Duplicate" : null, createdAt: new Date("2026-01-01T00:00:00Z"),
  });
  const rows = [
    row("a", "INCOME", 10_000, "2025-12-31", "Donation"),
    row("b", "INCOME", 5_000, "2026-01-01", "Dues"),
    row("c", "INCOME", 2_000, "2026-06-01", "Fundraising"),
    row("d", "INCOME", 700, "2026-07-01", "Dues"),
    row("e", "EXPENSE", 3_000, "2026-12-31", "Supplies"),
    row("f", "EXPENSE", 900, "2026-03-01", "Zoo trip"),
    row("g", "INCOME", 9_999, "2027-01-01", "Dues"),
    row("h", "EXPENSE", 400, "2026-04-01", "Food", true),
  ];

  it("carries in earlier years and counts only the year's own lines, with 31 December in and 1 January out", () => {
    const summary = buildYearEndSummary(rows, 2026);
    expect(summary).toMatchObject({ openingBalanceCents: 10_000, incomeCents: 7_700, expenseCents: 3_900, closingBalanceCents: 13_800 });
  });

  it("groups money in and out by category in the usual order, other categories last", () => {
    const summary = buildYearEndSummary(rows, 2026);
    expect(summary.incomeByCategory).toEqual([{ category: "Dues", cents: 5_700 }, { category: "Fundraising", cents: 2_000 }]);
    expect(summary.expenseByCategory).toEqual([{ category: "Supplies", cents: 3_000 }, { category: "Zoo trip", cents: 900 }]);
  });

  it("leaves voided lines out of every total and counts them apart", () => {
    const summary = buildYearEndSummary(rows, 2026);
    expect(summary.expenseByCategory.some((entry) => entry.category === "Food")).toBe(false);
    expect(summary.voidedCount).toBe(1);
    expect(summary.lineCount).toBe(5);
  });

  it("shows an empty year as zero money moved, with the earlier balance still carried in", () => {
    expect(buildYearEndSummary(rows, 2030)).toMatchObject({ openingBalanceCents: 10_000 + 7_700 - 3_900 + 9_999, incomeCents: 0, expenseCents: 0, incomeByCategory: [], expenseByCategory: [], lineCount: 0 });
  });
});

describe("what the routes accept", () => {
  const goodPayment = { amountCents: 1500, occurredOn: "2026-11-18", method: "CHECK", checkNumber: "1042", idempotencyKey: "pay-0123456789" };

  it("takes a payment with a check number for a check", () => {
    expect(clubDuesPaymentSchema.safeParse(goodPayment).success).toBe(true);
    expect(clubDuesPaymentSchema.safeParse({ ...goodPayment, method: "CASH", checkNumber: "" }).success).toBe(true);
  });

  it.each([
    ["a zero amount", { amountCents: 0 }],
    ["a fractional amount", { amountCents: 12.5 }],
    ["an amount over the cap", { amountCents: 10_000_001 }],
    ["an impossible date", { occurredOn: "2026-02-30" }],
    ["an unknown method", { method: "CARD" }],
    ["a check number on cash", { method: "CASH" }],
    ["a check number with a line break", { checkNumber: "10\n42" }],
    ["a key that is too short", { idempotencyKey: "abc" }],
    ["a key with odd characters", { idempotencyKey: "pay 0123456789!" }],
    ["a member id in the body", { rosterMemberId: "m1" }],
  ])("refuses %s", (_name, patch) => {
    expect(clubDuesPaymentSchema.safeParse({ ...goodPayment, ...patch }).success).toBe(false);
  });

  it("takes dues of zero or more, per type or for everyone", () => {
    expect(clubDuesSettingSchema.safeParse({ clubYear: "2026-27", defaultAmountCents: 0 }).success).toBe(true);
    expect(clubDuesSettingSchema.safeParse({ clubYear: "2026-27", defaultAmountCents: 2500, typeAmountsCents: { STAFF: 1000, ADULT: null } }).success).toBe(true);
    expect(clubDuesSettingSchema.safeParse({ clubYear: "2026-28", defaultAmountCents: 2500 }).success).toBe(false);
    expect(clubDuesSettingSchema.safeParse({ clubYear: "2026-27", defaultAmountCents: -1 }).success).toBe(false);
    expect(clubDuesSettingSchema.safeParse({ clubYear: "2026-27", defaultAmountCents: 2500, typeAmountsCents: { PARENT: 100 } }).success).toBe(false);
    expect(clubDuesSettingSchema.safeParse({ clubYear: "2026-27", defaultAmountCents: 2500, organizationId: "club-2" }).success).toBe(false);
  });

  it("takes a member's own amount, zero to waive and null to clear", () => {
    expect([0, 1500, null].every((amountCents) => clubDuesMemberAmountSchema.safeParse({ amountCents }).success)).toBe(true);
    expect(clubDuesMemberAmountSchema.safeParse({ amountCents: -5 }).success).toBe(false);
    expect(clubDuesMemberAmountSchema.safeParse({}).success).toBe(false);
  });
});
