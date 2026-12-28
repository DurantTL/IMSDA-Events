import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  registrationFindFirst: vi.fn(),
  registrationUpdate: vi.fn(),
  adjustmentAggregate: vi.fn(),
  adjustmentFindFirst: vi.fn(),
  adjustmentFindMany: vi.fn(),
  adjustmentCreate: vi.fn(),
  promoUpdateMany: vi.fn(),
  promoFindMany: vi.fn(),
  userFindUnique: vi.fn(),
  writeAuditLog: vi.fn(),
  claimPromoCode: vi.fn(),
  getRegistrationById: vi.fn(),
}));

const tx = {
  registration: { findFirst: mocks.registrationFindFirst, update: mocks.registrationUpdate },
  registrationAdjustment: { aggregate: mocks.adjustmentAggregate, findFirst: mocks.adjustmentFindFirst, findMany: mocks.adjustmentFindMany, create: mocks.adjustmentCreate },
  promoCode: { updateMany: mocks.promoUpdateMany, findMany: mocks.promoFindMany },
  user: { findUnique: mocks.userFindUnique },
  registrationLedgerEntry: { createMany: vi.fn(async () => ({ count: 1 })) },
};

vi.mock("server-only", () => ({}));
vi.mock("@/modules/event-sessions/fees", () => ({ reconcileSessionFees: vi.fn(async () => 0) }));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: async (work: (client: typeof tx) => unknown) => work(tx) }) }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: mocks.writeAuditLog }));
vi.mock("@/modules/registrations/repository", () => ({ getRegistrationById: mocks.getRegistrationById }));
vi.mock("@/modules/promo-codes/repository", () => {
  class PublicPromoCodeError extends Error {
    constructor(public readonly reason: string, message: string) {
      super(message);
    }
  }
  class PromoCodeOperationError extends Error {}
  return { claimPromoCode: mocks.claimPromoCode, PublicPromoCodeError, PromoCodeOperationError };
});

import {
  createAdjustmentSchema,
  createRegistrationAdjustment,
  postMealAdjustment,
  reverseRegistrationAdjustment,
} from "@/modules/registrations/adjustments";
import { PublicPromoCodeError } from "@/modules/promo-codes/repository";

function registration(overrides: Record<string, unknown> = {}) {
  return {
    id: "reg-1",
    confirmationCode: "REG-1",
    status: "SUBMITTED",
    totalAmount: 145,
    submittedAt: new Date("2026-06-01T15:00:00Z"),
    createdAt: new Date("2026-06-01T15:00:00Z"),
    promoCodeRedemption: null,
    attendees: [
      { id: "att-1", profileSnapshot: { firstName: "Ann", lastName: "Lee" }, person: { firstName: "Ann", lastName: "Lee" } },
      { id: "att-2", profileSnapshot: { firstName: "Sara", lastName: "Lee" }, person: { firstName: "Sara", lastName: "Lee" } },
    ],
    publicFormSubmission: { pricingSnapshot: { lineItems: [
      { key: "fee-0", amountCents: 14500, attendeeIndex: 0 },
      { key: "fee-1", amountCents: 12500, attendeeIndex: 1 },
    ] } },
    operations: [],
    payments: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.registrationFindFirst.mockResolvedValue(registration());
  mocks.adjustmentAggregate.mockResolvedValue({ _sum: { amountCents: null } });
  mocks.adjustmentFindFirst.mockResolvedValue(null);
  mocks.adjustmentFindMany.mockResolvedValue([]);
  mocks.adjustmentCreate.mockResolvedValue({ id: "adj-1" });
  mocks.userFindUnique.mockResolvedValue({ displayName: "Finance Staff" });
  mocks.getRegistrationById.mockResolvedValue({ id: "reg-1" });
});

describe("posting a meal line (#210)", () => {
  const paid = (amount: number) => [{ amount, refunds: [] }];

  it("refuses a meal credit that takes the stored total below what was paid, for any other caller", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 100, payments: paid(100) }));
    await expect(postMealAdjustment(tx as never, { eventId: "event-1", registrationId: "reg-1", actorUserId: "user-1", amountCents: -800, reason: "Meal order change", attendeeId: null }))
      .rejects.toMatchObject({ code: "TOTAL_BELOW_PAID" });
    expect(mocks.adjustmentCreate).not.toHaveBeenCalled();
  });

  it("an amendment's credit skips only that comparison: a paid $100 registration that adds a $30 item and removes an $8 meal posts the credit", async () => {
    // The amendment checked the combined total ($100 + $30 - $8 = $122) against the $100 paid before it posts anything.
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 100, payments: paid(100) }));
    await postMealAdjustment(tx as never, { eventId: "event-1", registrationId: "reg-1", actorUserId: "user-1", amountCents: -800, reason: "The attendee was removed", attendeeId: null, skipBelowPaidCheck: true });
    expect(mocks.adjustmentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: "MEAL", amountCents: -800 }) });
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 92 } });
  });

  it("still refuses a credit below $0 and a registration that is not submitted or confirmed, even when skipping", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 5, payments: [] }));
    await expect(postMealAdjustment(tx as never, { eventId: "event-1", registrationId: "reg-1", actorUserId: null, amountCents: -800, reason: "x y z", attendeeId: null, skipBelowPaidCheck: true }))
      .rejects.toMatchObject({ code: "TOTAL_BELOW_ZERO" });
    mocks.registrationFindFirst.mockResolvedValue(registration({ status: "CANCELLED" }));
    await expect(postMealAdjustment(tx as never, { eventId: "event-1", registrationId: "reg-1", actorUserId: null, amountCents: -800, reason: "x y z", attendeeId: null, skipBelowPaidCheck: true }))
      .rejects.toMatchObject({ code: "REGISTRATION_NOT_ADJUSTABLE" });
  });
});

describe("registration adjustments (#396)", () => {
  it("a scholarship lowers the total and is audited without names", async () => {
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", createAdjustmentSchema.parse({
      kind: "SCHOLARSHIP", amountCents: 5000, reason: "Committee scholarship",
    }));
    expect(mocks.adjustmentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: "SCHOLARSHIP", amountCents: -5000, createdByNameSnapshot: "Finance Staff" }) });
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 95 } });
    expect(mocks.writeAuditLog.mock.calls[0]![0]).toMatchObject({
      action: "REGISTRATION_ADJUSTMENT_ADDED",
      metadata: expect.objectContaining({ totalBeforeCents: 14500, totalAfterCents: 9500 }),
    });
  });

  it("a charge is not refused because more than the new total was already paid (#2428)", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ payments: [{ amount: 300, refunds: [] }] }));
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", createAdjustmentSchema.parse({ kind: "CORRECTION", amountCents: 1000, reason: "Late charge" }));
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 155 } });
  });

  it("a correction can raise the amount owed", async () => {
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", createAdjustmentSchema.parse({
      kind: "CORRECTION", amountCents: 1000, reason: "Missed a meal charge",
    }));
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 155 } });
  });

  it("refuses to go below zero or below what was paid", async () => {
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", {
      kind: "DISCOUNT", amountCents: 20000, reason: "Too much",
    })).rejects.toMatchObject({ code: "TOTAL_BELOW_ZERO" });

    mocks.registrationFindFirst.mockResolvedValue(registration({ payments: [{ amount: 100, refunds: [] }] }));
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", {
      kind: "SCHOLARSHIP", amountCents: 5000, reason: "After payment",
    })).rejects.toMatchObject({ code: "TOTAL_BELOW_PAID" });
    expect(mocks.adjustmentCreate).not.toHaveBeenCalled();
  });

  it("applies a promo code against the priced total on the registration date", async () => {
    mocks.adjustmentAggregate.mockResolvedValue({ _sum: { amountCents: -1000 } });
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 135 }));
    mocks.claimPromoCode.mockResolvedValue({ promoCode: { id: "promo-1", code: "EARLY" }, evaluation: { discountAmountCents: 1450 } });
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "early", reason: "Registered in early window" });
    expect(mocks.claimPromoCode).toHaveBeenCalledWith(tx, expect.objectContaining({ eligibleSubtotalCents: 14500, pricingDate: "2026-06-01" }));
    expect(mocks.adjustmentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: -1450, promoCodeSnapshot: "EARLY" }) });
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 120.5 } });
  });

  it("explains an invalid code, and allows only one code per registration", async () => {
    mocks.claimPromoCode.mockRejectedValue(new PublicPromoCodeError("ENDED", "That promo code ended on 2026-05-01."));
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "OLD", reason: "Try it" }))
      .rejects.toMatchObject({ code: "PROMO_INVALID", message: "That promo code ended on 2026-05-01." });

    mocks.registrationFindFirst.mockResolvedValue(registration({ promoCodeRedemption: { id: "red-1" } }));
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "Second code" }))
      .rejects.toMatchObject({ code: "PROMO_ALREADY_APPLIED" });
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "On top", attendeeId: "att-1" }))
      .rejects.toMatchObject({ code: "PROMO_ALREADY_APPLIED" });
  });

  it("refuses a second code beside a church-sponsored code, but allows two ordinary codes (#961)", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 270 }));
    mocks.adjustmentFindMany.mockResolvedValue([{ registrationAttendeeId: "att-1", promoCodeId: "promo-held" }]);
    const claim = (normalizedCode: string, sponsoringOrganizationId: string | null) => mocks.claimPromoCode.mockResolvedValue({
      promoCode: { id: `promo-${normalizedCode}`, code: normalizedCode, sponsoringOrganizationId },
      evaluation: { discountAmountCents: 1250, normalizedCode },
    });
    const apply = (code: string) => createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code, reason: "Second person", attendeeId: "att-2" });

    // A church code is already on Ann; a different code for Sara is refused.
    mocks.promoFindMany.mockResolvedValue([{ normalizedCode: "CHURCH", sponsoringOrganizationId: "church-1" }]);
    claim("EARLY", null);
    await expect(apply("EARLY")).rejects.toMatchObject({ code: "PROMO_ALREADY_APPLIED" });
    // A different church code beside an ordinary one is refused too.
    mocks.promoFindMany.mockResolvedValue([{ normalizedCode: "EARLY", sponsoringOrganizationId: null }]);
    claim("CHURCH", "church-1");
    await expect(apply("CHURCH")).rejects.toMatchObject({ code: "PROMO_ALREADY_APPLIED" });
    expect(mocks.adjustmentCreate).not.toHaveBeenCalled();
    // The same church code for another person, and two different ordinary codes, are fine.
    mocks.promoFindMany.mockResolvedValue([{ normalizedCode: "CHURCH", sponsoringOrganizationId: "church-1" }]);
    claim("CHURCH", "church-1");
    await apply("CHURCH");
    mocks.promoFindMany.mockResolvedValue([{ normalizedCode: "EARLY", sponsoringOrganizationId: null }]);
    claim("LATE", null);
    await apply("LATE");
    expect(mocks.adjustmentCreate).toHaveBeenCalledTimes(2);
  });

  it("reverses with an opposite line and gives a promo use back", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 130.5 }));
    mocks.adjustmentFindFirst.mockResolvedValue({ id: "adj-1", kind: "PROMO_CODE", amountCents: -1450, promoCodeId: "promo-1", promoCodeSnapshot: "EARLY", reversesAdjustmentId: null, reversedBy: null });
    await reverseRegistrationAdjustment("event-1", "reg-1", "adj-1", "user-1", "Applied by mistake");
    expect(mocks.adjustmentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: 1450, reversesAdjustmentId: "adj-1" }) });
    expect(mocks.promoUpdateMany).toHaveBeenCalledWith({ where: { id: "promo-1", redeemedCount: { gt: 0 } }, data: { redeemedCount: { decrement: 1 } } });
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 145 } });

    mocks.adjustmentFindFirst.mockResolvedValue({ id: "adj-1", kind: "DISCOUNT", amountCents: -100, promoCodeId: null, promoCodeSnapshot: null, reversesAdjustmentId: null, reversedBy: { id: "adj-2" } });
    await expect(reverseRegistrationAdjustment("event-1", "reg-1", "adj-1", "user-1", "Again"))
      .rejects.toMatchObject({ code: "ADJUSTMENT_ALREADY_REVERSED" });
  });

  it("only adjusts active registrations", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ status: "CANCELLED" }));
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "DISCOUNT", amountCents: 100, reason: "Nope" }))
      .rejects.toMatchObject({ code: "REGISTRATION_NOT_ADJUSTABLE" });
  });

  it("refuses a scholarship fund award on a registration billed to its church, on the server (#398)", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ event: { billingMode: "DEFERRED_ORGANIZATION_INVOICE" } }));
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", createAdjustmentSchema.parse({
      kind: "SCHOLARSHIP", amountCents: 5000, reason: "Committee scholarship", fundAward: { pledged: false },
    }))).rejects.toMatchObject({ code: "FUND_AWARD_NOT_ALLOWED" });
    expect(mocks.adjustmentCreate).not.toHaveBeenCalled();
    expect(mocks.registrationUpdate).not.toHaveBeenCalled();
    // A plain scholarship on the same registration is still fine.
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", createAdjustmentSchema.parse({
      kind: "SCHOLARSHIP", amountCents: 5000, reason: "Committee scholarship",
    }));
    expect(mocks.adjustmentCreate).toHaveBeenCalledTimes(1);
  });

  it("on a cancelled registration only a fund-linked scholarship can be reversed, to release its money (#398)", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ status: "CANCELLED", totalAmount: 95 }));
    const line = (overrides: Record<string, unknown>) => ({
      id: "adj-1", kind: "SCHOLARSHIP", amountCents: -5000, promoCodeId: null, promoCodeSnapshot: null, registrationAttendeeId: null,
      reversesAdjustmentId: null, reversedBy: null, scholarshipAward: { id: "award-1" }, ...overrides,
    });
    mocks.adjustmentFindFirst.mockResolvedValue(line({}));
    await reverseRegistrationAdjustment("event-1", "reg-1", "adj-1", "user-1", "Registration cancelled");
    expect(mocks.adjustmentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: "SCHOLARSHIP", amountCents: 5000, reversesAdjustmentId: "adj-1" }) });
    expect(mocks.registrationUpdate).toHaveBeenCalledWith({ where: { id: "reg-1" }, data: { totalAmount: 145 } });

    vi.clearAllMocks();
    mocks.registrationFindFirst.mockResolvedValue(registration({ status: "CANCELLED", totalAmount: 95 }));
    mocks.userFindUnique.mockResolvedValue({ displayName: "Finance Staff" });
    for (const other of [
      line({ scholarshipAward: null }),
      line({ kind: "DISCOUNT", scholarshipAward: null }),
      line({ kind: "CORRECTION", scholarshipAward: null }),
      line({ kind: "PROMO_CODE", scholarshipAward: null }),
    ]) {
      mocks.adjustmentFindFirst.mockResolvedValue(other);
      await expect(reverseRegistrationAdjustment("event-1", "reg-1", "adj-1", "user-1", "Nope"))
        .rejects.toMatchObject({ code: "REGISTRATION_NOT_ADJUSTABLE" });
    }
    // Every other status stays closed, fund-linked or not.
    mocks.adjustmentFindFirst.mockResolvedValue(line({}));
    for (const status of ["WAITLISTED", "DRAFT"]) {
      mocks.registrationFindFirst.mockResolvedValue(registration({ status }));
      await expect(reverseRegistrationAdjustment("event-1", "reg-1", "adj-1", "user-1", "Nope"))
        .rejects.toMatchObject({ code: "REGISTRATION_NOT_ADJUSTABLE" });
    }
    expect(mocks.adjustmentCreate).not.toHaveBeenCalled();
  });

  it("prices a per-person code on that person's share, one code each (#397)", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ totalAmount: 270 }));
    mocks.claimPromoCode.mockResolvedValue({ promoCode: { id: "promo-1", code: "EARLY" }, evaluation: { discountAmountCents: 1250 } });
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "Early bird", attendeeId: "att-2" });
    expect(mocks.claimPromoCode).toHaveBeenCalledWith(tx, expect.objectContaining({ eligibleSubtotalCents: 12500 }));
    expect(mocks.adjustmentCreate).toHaveBeenCalledWith({ data: expect.objectContaining({ amountCents: -1250, registrationAttendeeId: "att-2" }) });

    mocks.adjustmentFindMany.mockResolvedValue([{ registrationAttendeeId: "att-2" }]);
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "Again", attendeeId: "att-2" }))
      .rejects.toMatchObject({ code: "PROMO_ALREADY_APPLIED", message: expect.stringContaining("Sara Lee already has a promo code") });
    // A whole-registration code can't be added on top of per-person codes.
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "Whole" }))
      .rejects.toMatchObject({ code: "PROMO_ALREADY_APPLIED" });
    // The other person can still have their own.
    await createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "Early bird", attendeeId: "att-1" });
    expect(mocks.claimPromoCode).toHaveBeenLastCalledWith(tx, expect.objectContaining({ eligibleSubtotalCents: 14500 }));
  });

  it("refuses a per-person code when there's no per-person price, or an unknown person", async () => {
    mocks.registrationFindFirst.mockResolvedValue(registration({ publicFormSubmission: null }));
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "PROMO_CODE", code: "EARLY", reason: "x y", attendeeId: "att-1" }))
      .rejects.toMatchObject({ code: "ATTENDEE_PRICE_UNKNOWN" });
    await expect(createRegistrationAdjustment("event-1", "reg-1", "user-1", { kind: "SCHOLARSHIP", amountCents: 100, reason: "x y", attendeeId: "nobody" }))
      .rejects.toMatchObject({ code: "ATTENDEE_NOT_FOUND" });
  });
});
