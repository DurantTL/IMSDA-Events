/**
 * The regression this guards: re-running a WR26 import after staff corrected
 * a payment's status (or method/received date) in the app must not clobber
 * that correction back to whatever the sheet still says. Once a payment
 * exists for a registration, the importer may create new payments but must
 * never update an existing one's financial fields.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/modules/event-sessions/fees", () => ({
  holdRegistration: vi.fn(async () => {}),
  reconcileSessionFees: vi.fn(async () => 0),
  holdBackSessionCredit: vi.fn(async () => 0),
  plannedSessionFeeCredit: vi.fn(async () => 0),
  dropSessionSignupsForAttendees: vi.fn(async () => {}),
}));
vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  importRunFindFirst: vi.fn(),
  importRunUpdateMany: vi.fn(),
  importRunUpdate: vi.fn(),
  registrationFindFirst: vi.fn(),
  registrationFindUnique: vi.fn(),
  registrationUpdate: vi.fn(),
  registrationAttendeeUpdate: vi.fn(),
  personUpdate: vi.fn(),
  personFindUnique: vi.fn(),
  reservationUpdateMany: vi.fn(),
  paymentFindFirst: vi.fn(),
  paymentUpdate: vi.fn(),
  paymentCreate: vi.fn(),
  importRecordUpdate: vi.fn(),
  registrationAggregate: vi.fn(),
  sessionFeeSum: vi.fn(),
  attendeeCount: vi.fn(),
  auditLogCreate: vi.fn(),
  registrationCreate: vi.fn(),
  personCreate: vi.fn(),
  executeRaw: vi.fn(),
}));

const existingRegistrationId = "reg_1";
const existingAttendeeId = "att_1";
const existingPersonId = "per_1";
const existingPaymentId = "pay_existing";

const normalizedData = {
  sourceId: "wr26:reg-1",
  confirmationCode: "WR26-1",
  firstName: "Caleb",
  lastName: "Durant",
  email: "cdurant@imsda.org",
  phone: "",
  attendeeType: "ATTENDEE" as const,
  status: "CONFIRMED" as const,
  totalAmountCents: 25000,
  submittedAt: "2026-06-04T14:53:07.000Z",
  payment: {
    sourceId: "wr26:pay-1",
    amountCents: 25000,
    status: "PENDING" as const,
    method: "MANUAL" as const,
    externalReference: "wr26:pay-1",
    receivedAt: null,
  },
};

const importRun = {
  id: "imp_1",
  eventId: "evt_1",
  sourceSystem: "WR26_GOOGLE_SHEETS_BUNDLE",
  sourceRunKey: "run_1",
  fileName: "wr26-bundle.csv",
  sourceChecksum: "checksum",
  status: "PENDING",
  recordsCreated: 0,
  recordsUpdated: 0,
  recordsSkipped: 0,
  warnings: 0,
  errors: 0,
  summary: {},
  startedAt: new Date(),
  completedAt: null,
  startedBy: { displayName: "Caleb Durant" },
  records: [
    {
      id: "rec_1",
      sourceRow: 1,
      sourceRecordKey: normalizedData.sourceId,
      confirmationCode: normalizedData.confirmationCode,
      status: "READY",
      proposedAction: "UPDATE",
      matchedPersonId: existingPersonId,
      matchedRegistrationId: existingRegistrationId,
      committedEntityId: null,
      rawSnapshot: {},
      normalizedData,
      differences: [],
      warnings: [],
      errors: [],
    },
  ],
};

vi.mock("@/lib/prisma", () => ({
  getPrisma: () => ({
    importRun: {
      findFirst: mocks.importRunFindFirst,
    },
    $transaction: async (callback: (tx: unknown) => Promise<void>) => {
      const tx = {
        importRun: { updateMany: mocks.importRunUpdateMany, update: mocks.importRunUpdate },
        user: { findUnique: vi.fn().mockResolvedValue({ displayName: "Staff Sample" }) },
        registrationLedgerEntry: { create: vi.fn().mockResolvedValue({ id: "ledger-1" }), createMany: vi.fn().mockResolvedValue({ count: 1 }) },
        registration: {
          findFirst: mocks.registrationFindFirst,
          findUnique: mocks.registrationFindUnique,
          update: mocks.registrationUpdate,
          aggregate: mocks.registrationAggregate,
          create: mocks.registrationCreate,
          findMany: vi.fn().mockResolvedValue([{ accountHolderPersonId: existingPersonId, attendees: [{ personId: existingPersonId }] }]),
        },
        registrationAdjustment: { aggregate: mocks.sessionFeeSum },
        registrationAttendee: { update: mocks.registrationAttendeeUpdate, count: mocks.attendeeCount, findMany: vi.fn().mockResolvedValue([]) },
        person: { update: mocks.personUpdate, findUnique: mocks.personFindUnique, create: mocks.personCreate, findMany: vi.fn().mockResolvedValue([{ id: existingPersonId, firstName: "Casey", lastName: "Sample", normalizedEmail: normalizedData.email, phone: null }]) },
        // Read to see whether anything else uses the Person before renaming them.
        backgroundCheckRejectedPairing: { findMany: vi.fn().mockResolvedValue([]) },
        backgroundCheckRememberedMatch: { findMany: vi.fn().mockResolvedValue([]) },
        networkingReport: { findMany: vi.fn().mockResolvedValue([]) },
        registrationCapacityReservation: { updateMany: mocks.reservationUpdateMany },
        honorEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
        payment: { findFirst: mocks.paymentFindFirst, update: mocks.paymentUpdate, create: mocks.paymentCreate },
        importRecord: { update: mocks.importRecordUpdate, findMany: vi.fn().mockResolvedValue([]) },
        auditLog: { create: mocks.auditLogCreate },
        // The event's stored state, read before a payment or refund row is written.
        $queryRaw: vi.fn().mockResolvedValue([{ lifecycleState: "FINANCIAL_RECONCILIATION" }]),
        $executeRaw: mocks.executeRaw,
      };
      return callback(tx);
    },
  }),
}));

import { commitImportRun } from "@/modules/imports/repository";

/** A Person's use counts: nothing uses them unless a count says so. */
function usedPerson(counts: Record<string, number> = {}) {
  return {
    _count: {
      householdMembers: 0, heldRegistrations: 0, groupBillingRegistrations: 0, groupContactOperations: 0, registrationEvents: 0,
      ...counts,
    },
    backgroundCheckMatch: null,
    driverVerification: null,
    pendingMemberTransfer: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.importRunFindFirst.mockResolvedValue(importRun);
  mocks.importRunUpdateMany.mockResolvedValue({ count: 1 });
  mocks.registrationFindFirst.mockResolvedValue({
    id: existingRegistrationId,
    accountHolderPersonId: existingPersonId,
    totalAmount: 100,
    contactSnapshot: {},
    accountHolderPerson: { id: existingPersonId, firstName: "Casey", lastName: "Sample", normalizedEmail: normalizedData.email, phone: null },
    attendees: [{ id: existingAttendeeId }],
  });
  mocks.registrationFindUnique.mockResolvedValue({
    id: existingRegistrationId,
    accountHolderPersonId: existingPersonId,
    contactSnapshot: {},
    accountHolderPerson: { id: existingPersonId, firstName: "Caleb", lastName: "Durant", normalizedEmail: normalizedData.email, phone: null },
    attendees: [{ id: existingAttendeeId, personId: existingPersonId, profileSnapshot: { sourceId: normalizedData.sourceId } }],
    publicFormSubmission: null,
  });
  mocks.registrationUpdate.mockResolvedValue({});
  mocks.registrationAttendeeUpdate.mockResolvedValue({ id: existingAttendeeId, sourceId: normalizedData.sourceId });
  mocks.personUpdate.mockResolvedValue({});
  mocks.personFindUnique.mockResolvedValue(usedPerson());
  mocks.reservationUpdateMany.mockResolvedValue({ count: 0 });
  mocks.paymentFindFirst.mockResolvedValue({
    id: existingPaymentId,
    status: "SUCCEEDED",
    method: "CARD_REFERENCE",
    amount: "250.00",
    receivedAt: new Date("2026-06-05T00:00:00.000Z"),
  });
  mocks.registrationAggregate.mockResolvedValue({ _count: 1, _sum: { totalAmount: "250.00" } });
  mocks.attendeeCount.mockResolvedValue(1);
  mocks.sessionFeeSum.mockResolvedValue({ _sum: { amountCents: null } });
  mocks.importRecordUpdate.mockResolvedValue({});
  mocks.importRunUpdate.mockResolvedValue({});
  mocks.auditLogCreate.mockResolvedValue({});
});

describe("commitImportRun payment preservation", () => {
  it("never updates a payment that already exists, even though the sheet's status differs", async () => {
    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(mocks.paymentFindFirst).toHaveBeenCalled();
    expect(mocks.paymentUpdate).not.toHaveBeenCalled();
    expect(mocks.paymentCreate).not.toHaveBeenCalled();
  });

  it("still creates a payment for a registration that has none yet", async () => {
    mocks.paymentFindFirst.mockResolvedValue(null);
    mocks.paymentCreate.mockResolvedValue({ id: "pay_new" });

    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(mocks.paymentCreate).toHaveBeenCalledTimes(1);
    expect(mocks.paymentUpdate).not.toHaveBeenCalled();
  });
});

describe("commitImportRun updates to an existing registration", () => {
  const contactSaved = () => mocks.registrationUpdate.mock.calls.map(([call]) => call.data.contactSnapshot).find(Boolean);
  const rowWarnings = () => mocks.importRecordUpdate.mock.calls.at(-1)?.[0].data.warnings;

  it("leaves a Person that other records use as they are", async () => {
    mocks.personFindUnique.mockResolvedValue(usedPerson({ householdMembers: 1 }));

    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(mocks.personUpdate).not.toHaveBeenCalled();
  });

  it("saves new contact details on the registration when the Person is used elsewhere", async () => {
    mocks.personFindUnique.mockResolvedValue(usedPerson({ householdMembers: 1 }));

    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(contactSaved()).toMatchObject({ firstName: "Caleb", lastName: "Durant", email: normalizedData.email });
    expect(contactSaved()).not.toHaveProperty("phone");
    expect(rowWarnings()).toEqual(["Contact details saved on this registration only: the person record is used elsewhere."]);
  });

  it("saves the row's contact on a new registration that matches an existing Person with another name", async () => {
    mocks.importRunFindFirst.mockResolvedValue({
      ...importRun,
      records: [{ ...importRun.records[0], proposedAction: "CREATE", matchedRegistrationId: null }],
    });
    mocks.registrationCreate.mockResolvedValue({ id: existingRegistrationId });
    mocks.personFindUnique.mockResolvedValue(null);
    mocks.personCreate.mockResolvedValue({ id: "per_new" });

    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(mocks.personUpdate).not.toHaveBeenCalled();
    expect(contactSaved()).toMatchObject({ firstName: "Caleb", lastName: "Durant" });
    expect(rowWarnings()).toHaveLength(1);
  });

  it("does not clear a stored phone number from a blank cell", async () => {
    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(mocks.personUpdate).toHaveBeenCalled();
    for (const [call] of mocks.personUpdate.mock.calls) expect(call.data).not.toHaveProperty("phone");
  });

  it("keeps session fees on top of the sheet's total (#2428)", async () => {
    mocks.sessionFeeSum.mockResolvedValue({ _sum: { amountCents: 1500 } });
    await commitImportRun("evt_1", "imp_1", "usr_1");
    expect(mocks.registrationUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ totalAmount: 265 }) }));
  });

  it("releases option seats when the sheet cancels the registration", async () => {
    mocks.importRunFindFirst.mockResolvedValue({
      ...importRun,
      records: [{ ...importRun.records[0], normalizedData: { ...normalizedData, status: "CANCELLED" } }],
    });

    await commitImportRun("evt_1", "imp_1", "usr_1");

    expect(mocks.reservationUpdateMany).toHaveBeenCalledWith({
      where: { registrationId: existingRegistrationId, releasedAt: null },
      data: { releasedAt: expect.any(Date) },
    });
  });
});

/** Session sign-ups (#207) follow the human in the row, not the name the sheet puts back on it. */
describe("commitImportRun renaming an attendee row", () => {
  const rowHolding = (profileSnapshot: Record<string, string>) => mocks.registrationFindUnique.mockResolvedValue({
    id: existingRegistrationId,
    accountHolderPersonId: existingPersonId,
    contactSnapshot: {},
    accountHolderPerson: { id: existingPersonId, firstName: "Caleb", lastName: "Durant", normalizedEmail: normalizedData.email, phone: null },
    attendees: [{ id: existingAttendeeId, personId: existingPersonId, person: { firstName: "Other", lastName: "Sample", phone: null }, profileSnapshot: { sourceId: normalizedData.sourceId, ...profileSnapshot } }],
    publicFormSubmission: null,
  });
  const statements = () => mocks.executeRaw.mock.calls.map(([strings]) => (strings as TemplateStringsArray).join("?"));

  it("drops a staff substitute's sign-ups", async () => {
    rowHolding({ identityUpdatedBy: "STAFF_ATTENDEE_SUBSTITUTION" });
    await commitImportRun("evt_1", "imp_1", "usr_1");
    expect(statements().some((sql) => sql.includes("event_session_signup_drop"))).toBe(true);
  });

  it("leaves them for a corrected name", async () => {
    rowHolding({});
    await commitImportRun("evt_1", "imp_1", "usr_1");
    expect(statements().some((sql) => sql.includes("event_session_signup_drop"))).toBe(false);
  });
});
