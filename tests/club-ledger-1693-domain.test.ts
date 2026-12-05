import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLUB_LEDGER_AMOUNT_MAX_CENTS,
  buildClubLedgerYear,
  canUseClubLedger,
  centsToDollarsText,
  conferenceYear,
  dollarsToCents,
  isClubLedgerDate,
  parseLedgerYear,
  summarizeLedger,
  type LedgerRow,
} from "@/modules/club-ledger/domain";
import { clubLedgerEntrySchema, clubLedgerVoidSchema } from "@/modules/club-ledger/schemas";
import { CLUB_OPTIONAL_FEATURE_KEYS, clubOptionalFeatureDefinitions } from "@/modules/club-features/domain";

/** The club ledger's pure rules (#1693): balance math, voided lines, running balance, the year filter and validation. Synthetic data only. */

let n = 0;
function row(overrides: Partial<LedgerRow> & Pick<LedgerRow, "kind" | "amountCents" | "occurredOn">): LedgerRow {
  n += 1;
  return { id: `line-${String(n).padStart(3, "0")}`, category: "Other", description: "Synthetic line", counterparty: null, voidedAt: null, voidReason: null, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n)), ...overrides };
}

beforeEach(() => { n = 0; });

describe("the feature switch", () => {
  it("is an optional club feature with a plain description, so it is off until a club turns it on", () => {
    expect(CLUB_OPTIONAL_FEATURE_KEYS).toContain("club-ledger");
    const { title, description } = clubOptionalFeatureDefinitions["club-ledger"];
    expect(title).toBe("Club ledger");
    expect(description).toMatch(/record-keeping only/i);
    expect(description).toMatch(/no payments/i);
    expect(description).toMatch(/only your director and deputy/i);
    expect(description).toMatch(/staff acting as your director/i);
  });

  it("is for the director and deputy capability only", () => {
    expect(canUseClubLedger({ editProfile: true })).toBe(true);
    expect(canUseClubLedger({ editProfile: false })).toBe(false);
  });
});

describe("balance math", () => {
  it("adds money in, subtracts money out and leaves voided lines out", () => {
    const summary = summarizeLedger([
      row({ kind: "INCOME", amountCents: 10_000, occurredOn: "2026-02-01" }),
      row({ kind: "INCOME", amountCents: 2_550, occurredOn: "2026-02-02" }),
      row({ kind: "EXPENSE", amountCents: 4_025, occurredOn: "2026-02-03" }),
      row({ kind: "EXPENSE", amountCents: 99_999, occurredOn: "2026-02-04", voidedAt: new Date("2026-03-01T00:00:00Z"), voidReason: "Entered twice" }),
      row({ kind: "INCOME", amountCents: 50_000, occurredOn: "2026-02-05", voidedAt: new Date("2026-03-01T00:00:00Z"), voidReason: "Wrong club" }),
    ]);
    expect(summary).toEqual({ incomeCents: 12_550, expenseCents: 4_025, balanceCents: 8_525 });
  });

  it("is zero for an empty ledger and can go negative", () => {
    expect(summarizeLedger([])).toEqual({ incomeCents: 0, expenseCents: 0, balanceCents: 0 });
    expect(summarizeLedger([row({ kind: "EXPENSE", amountCents: 500, occurredOn: "2026-01-01" })]).balanceCents).toBe(-500);
  });
});

describe("the year view", () => {
  const rows = () => [
    row({ kind: "INCOME", amountCents: 20_000, occurredOn: "2025-11-01" }),
    row({ kind: "EXPENSE", amountCents: 5_000, occurredOn: "2025-12-15" }),
    row({ kind: "EXPENSE", amountCents: 7_000, occurredOn: "2025-12-20", voidedAt: new Date("2026-01-02T00:00:00Z"), voidReason: "Duplicate" }),
    row({ kind: "INCOME", amountCents: 3_000, occurredOn: "2026-01-10" }),
    row({ kind: "EXPENSE", amountCents: 1_200, occurredOn: "2026-01-20" }),
    row({ kind: "INCOME", amountCents: 800, occurredOn: "2026-01-20" }),
    row({ kind: "EXPENSE", amountCents: 400, occurredOn: "2026-03-05", voidedAt: new Date("2026-03-06T00:00:00Z"), voidReason: "Wrong amount" }),
    row({ kind: "INCOME", amountCents: 9_900, occurredOn: "2027-01-01" }),
  ];

  it("carries the earlier years' balance in, and totals only the chosen year", () => {
    const view = buildClubLedgerYear(rows(), 2026, 2026);
    expect(view.openingBalanceCents).toBe(15_000);
    expect(view.summary).toEqual({ incomeCents: 3_800, expenseCents: 1_200, balanceCents: 2_600 });
    expect(view.closingBalanceCents).toBe(17_600);
  });

  it("lists the year's lines newest first with the running balance figured oldest first", () => {
    const view = buildClubLedgerYear(rows(), 2026, 2026);
    expect(view.entries.map((entry) => entry.occurredOn)).toEqual(["2026-03-05", "2026-01-20", "2026-01-20", "2026-01-10"]);
    // 15,000 +3,000 = 18,000; then (same date, added in order) -1,200 = 16,800; +800 = 17,600; the voided March line counts for nothing.
    expect(view.entries.map((entry) => entry.runningBalanceCents)).toEqual([null, 17_600, 16_800, 18_000]);
    expect(view.entries.map((entry) => entry.signedCents)).toEqual([0, 800, -1_200, 3_000]);
    expect(view.entries[0]!.isVoided).toBe(true);
    expect(view.entries[0]!.voidReason).toBe("Wrong amount");
  });

  it("filters by year and ends the final running balance at the closing balance", () => {
    const view2025 = buildClubLedgerYear(rows(), 2025, 2026);
    expect(view2025.openingBalanceCents).toBe(0);
    expect(view2025.summary.balanceCents).toBe(15_000);
    expect(view2025.entries.length).toBe(3);
    expect(view2025.entries.find((entry) => !entry.isVoided)!.runningBalanceCents).toBe(15_000);
    const view2026 = buildClubLedgerYear(rows(), 2026, 2026);
    expect(view2026.entries.find((entry) => entry.runningBalanceCents !== null)!.runningBalanceCents).toBe(view2026.closingBalanceCents);
  });

  it("offers every year that has a line, plus the current year, newest first", () => {
    expect(buildClubLedgerYear(rows(), 2026, 2026).years).toEqual([2027, 2026, 2025]);
    expect(buildClubLedgerYear([], 2026, 2026).years).toEqual([2026]);
    expect(buildClubLedgerYear([], 2024, 2026).years).toEqual([2026, 2024]);
  });

  it("shows an empty year with the carried-in balance unchanged", () => {
    const view = buildClubLedgerYear(rows(), 2030, 2026);
    expect(view.entries).toEqual([]);
    expect(view.openingBalanceCents).toBe(summarizeLedger(rows().filter((r) => r.occurredOn < "2030-01-01")).balanceCents);
    expect(view.closingBalanceCents).toBe(view.openingBalanceCents);
  });
});

describe("the year and today", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  it("uses the conference time zone for the current year, not UTC", () => {
    vi.setSystemTime(new Date("2027-01-01T03:00:00.000Z")); // still New Year's Eve in Central time
    expect(conferenceYear(new Date())).toBe(2026);
    vi.setSystemTime(new Date("2027-01-01T07:00:00.000Z"));
    expect(conferenceYear(new Date())).toBe(2027);
  });

  it.each([
    ["2026", 2026],
    [["2025", "2026"], 2025],
    ["26", undefined],
    ["abcd", undefined],
    ["1999", undefined],
    ["2101", undefined],
    [undefined, undefined],
  ])("reads the year query %j as %s", (value, expected) => {
    expect(parseLedgerYear(value as string | string[] | undefined)).toBe(expected);
  });
});

describe("amounts typed as dollars", () => {
  it.each([
    ["25", 2500],
    ["25.5", 2550],
    ["25.05", 2505],
    ["$1,234.50", 123_450],
    [" 0.99 ", 99],
    ["0", 0],
  ])("turns %j into %i cents", (text, cents) => {
    expect(dollarsToCents(text)).toBe(cents);
  });

  it.each(["", "abc", "-5", "1.234", "1,2,3.456", "$", "5.", ".5", "1e3", "12345678901"])("rejects %j", (text) => {
    expect(dollarsToCents(text)).toBeNull();
  });

  it("writes cents back as a plain dollar amount for editing", () => {
    expect(centsToDollarsText(2505)).toBe("25.05");
    expect(centsToDollarsText(100)).toBe("1.00");
  });
});

describe("validation", () => {
  const good = { kind: "INCOME", amountCents: 2500, occurredOn: "2026-11-18", category: "Dues", description: "Fall dues", counterparty: "Synthetic Family" };

  it("accepts a good line and drops an empty payer or payee", () => {
    expect(clubLedgerEntrySchema.parse(good)).toEqual(good);
    expect(clubLedgerEntrySchema.parse({ ...good, counterparty: "  " }).counterparty).toBeUndefined();
    expect(clubLedgerEntrySchema.parse({ ...good, counterparty: undefined }).counterparty).toBeUndefined();
  });

  it.each([
    ["a zero amount", { amountCents: 0 }],
    ["a negative amount", { amountCents: -100 }],
    ["a fractional amount", { amountCents: 10.5 }],
    ["an amount over the cap", { amountCents: CLUB_LEDGER_AMOUNT_MAX_CENTS + 1 }],
    ["a text amount", { amountCents: "25" }],
    ["an unknown kind", { kind: "TRANSFER" }],
    ["an impossible date", { occurredOn: "2026-02-30" }],
    ["a date out of range", { occurredOn: "1999-12-31" }],
    ["an unknown category", { category: "Pizza" }],
    ["no description", { description: "   " }],
    ["a long description", { description: "x".repeat(201) }],
    ["a line break in the description", { description: "a\nb" }],
    ["a long payer or payee", { counterparty: "y".repeat(121) }],
    ["an extra field", { organizationId: "club-2" }],
  ])("rejects %s", (_name, change) => {
    expect(clubLedgerEntrySchema.safeParse({ ...good, ...change }).success).toBe(false);
  });

  it("accepts the largest allowed amount and the longest allowed texts", () => {
    expect(clubLedgerEntrySchema.safeParse({ ...good, amountCents: CLUB_LEDGER_AMOUNT_MAX_CENTS, description: "x".repeat(200), counterparty: "y".repeat(120) }).success).toBe(true);
  });

  it("needs a reason to void, within the limit", () => {
    expect(clubLedgerVoidSchema.safeParse({ reason: "Entered twice" }).success).toBe(true);
    expect(clubLedgerVoidSchema.safeParse({ reason: "  " }).success).toBe(false);
    expect(clubLedgerVoidSchema.safeParse({ reason: "z".repeat(201) }).success).toBe(false);
    expect(clubLedgerVoidSchema.safeParse({ reason: "ok", extra: 1 }).success).toBe(false);
  });

  it("checks dates", () => {
    expect(isClubLedgerDate("2026-12-31")).toBe(true);
    expect(isClubLedgerDate("2026-13-01")).toBe(false);
    expect(isClubLedgerDate("")).toBe(false);
  });
});
