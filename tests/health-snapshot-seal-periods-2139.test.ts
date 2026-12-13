import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  const periods = { current: { minorKeepUntilAge: 26, adultYearsAfterEvent: 5, graceDays: 90, campStaffYearsAfterLeaving: 7, incidentMinorKeepUntilAge: 31, settledClaimYearsAfterSettlement: 7 } };
  const tx = {
    healthRecordSnapshot: { findUnique: vi.fn(async () => null), create: vi.fn(async () => ({})) },
    registrationAttendee: {
      findFirst: vi.fn(async () => ({
        registration: { clubRegistration: { organizationId: "org-1" } },
        event: { startsAt: new Date("2027-03-12T15:00:00.000Z"), endsAt: new Date("2027-03-14T17:00:00.000Z"), timezone: "America/Chicago" },
      })),
    },
    healthRecord: { findFirst: vi.fn(async () => ({ id: "record-1", fields: [{ fieldKey: "allergies", sealedValue: "sealed" }] })) },
    clubRosterMember: { findMany: vi.fn(async () => [{ clubYear: "2026-27", sealedBirthDate: null, reportedAge: 40, attendeeType: "STAFF" }]) },
  };
  return { periods, tx, audit: vi.fn(), load: vi.fn(async () => ({ ...periods.current })) };
});

vi.mock("server-only", () => ({}));
vi.mock("@/lib/prisma", () => ({ getPrisma: () => ({ $transaction: async (fn: (t: typeof state.tx) => unknown) => fn(state.tx) }) }));
vi.mock("@/lib/secret-box", () => ({ isDataEncryptionAvailable: () => true, isDataKeyUnavailable: () => false }));
vi.mock("@/modules/audit/audit-service", () => ({ writeAuditLog: state.audit }));
vi.mock("@/modules/club-rosters/birth-dates", () => ({ openBirthDateOrLocked: vi.fn() }));
vi.mock("@/modules/health-records/crypto", () => ({ openHealthField: () => "value", sealSnapshotField: () => "sealed-copy" }));
vi.mock("@/modules/health-records/domain", () => ({ isHealthFieldKey: () => true }));
vi.mock("@/modules/health-records/flag", () => ({ healthRecordsEnabled: () => true }));
vi.mock("@/modules/health-records/retention-settings", () => ({ loadHealthRetentionPeriods: state.load }));

import { sealHealthSnapshot } from "@/modules/health-records/snapshot-repository";

/** Sealing reads the stored retention periods (#2139): a changed row gives a different expiry. Synthetic data only. */

const takenExpiry = () => {
  const calls = state.tx.healthRecordSnapshot.create.mock.calls as unknown as Array<[{ data: { expiresAt: Date } }]>;
  return calls[calls.length - 1]![0].data.expiresAt;
};

beforeEach(() => {
  vi.clearAllMocks();
  state.periods.current = { minorKeepUntilAge: 26, adultYearsAfterEvent: 5, graceDays: 90, campStaffYearsAfterLeaving: 7, incidentMinorKeepUntilAge: 31, settledClaimYearsAfterSettlement: 7 };
});

describe("sealHealthSnapshot uses the stored periods", () => {
  it("gives a different expiry when the adult period and the extra days change", async () => {
    const input = { eventId: "event-1", personId: "person-1", trigger: "CHECK_IN" as const, now: new Date("2027-03-12T16:00:00.000Z") };
    await expect(sealHealthSnapshot(input)).resolves.toMatchObject({ outcome: "TAKEN" });
    const defaults = takenExpiry();
    expect(state.load).toHaveBeenCalledTimes(1);

    state.periods.current = { ...state.periods.current, adultYearsAfterEvent: 7, graceDays: 30 };
    await expect(sealHealthSnapshot(input)).resolves.toMatchObject({ outcome: "TAKEN" });
    const changed = takenExpiry();

    expect(changed.getTime()).not.toBe(defaults.getTime());
    // Event ends 2027-03-14: 5 years then 90 days versus 7 years then 30 days, from the start of the next Central day.
    expect(defaults.toISOString()).toBe("2032-06-13T05:00:00.000Z");
    expect(changed.toISOString()).toBe("2034-04-14T05:00:00.000Z");
  });
});
