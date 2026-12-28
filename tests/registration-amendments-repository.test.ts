import { beforeEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  getPrisma: vi.fn(),
  getRegistrationByIdWithClient: vi.fn(),
  enqueueRegistrationUpdatedMessage: vi.fn(),
}));

vi.mock("@/modules/event-sessions/fees", () => ({
  reconcileSessionFees: vi.fn(async () => 0),
  holdBackSessionCredit: vi.fn(async () => 0),
  plannedSessionFeeCredit: vi.fn(async () => 0),
  dropSessionSignupsForAttendees: vi.fn(async () => {}),
}));
vi.mock("server-only", () => ({}));
// The registration PDF (#1082) is made after the commit and has its own tests. This fake database has no PDF tables.
vi.mock("@/modules/registration-pdf/after-commit", () => ({ attachRegistrationPdfAfterCommit: vi.fn(), finishRegistrationChange: vi.fn() }));
vi.mock("@/lib/prisma", () => ({ getPrisma: dependencies.getPrisma }));
vi.mock("@/modules/registrations/repository", () => ({
  getRegistrationByIdWithClient: dependencies.getRegistrationByIdWithClient,
}));
vi.mock("@/modules/communications/transactional-messages", () => ({
  enqueueRegistrationUpdatedMessage: dependencies.enqueueRegistrationUpdatedMessage,
}));

import {
  amendRegistration,
  assertAmendmentAttendeeTypeSelections,
  previewRegistrationAmendment,
  resolveAmendmentAttendeeType,
} from "@/modules/registrations/amendments-repository";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import { finishRegistrationChange } from "@/modules/registration-pdf/after-commit";

const actor = { kind: "STAFF" as const, id: "user-1", displayName: "Staff User" };
const initialUpdatedAt = new Date("2026-08-04T12:00:00.000Z");
const definition = {
  title: "Amendment test form",
  description: "",
  confirmationMessage: "Registration received.",
  attendeeRoster: {
    enabled: true,
    minAttendees: 1,
    maxAttendees: 4,
    attendeeLabel: "Attendee",
    addButtonLabel: "Add attendee",
  },
  sections: [{
    id: "registration-fields",
    title: "Registration",
    description: "",
    fields: [
      {
        id: "contact-name-field",
        key: "primary_contact_name",
        label: "Contact name",
        helpText: "",
        type: "TEXT",
        scope: "REGISTRATION",
        required: true,
        options: [],
      },
      {
        id: "email-field",
        key: "email",
        label: "Email",
        helpText: "",
        type: "EMAIL",
        scope: "REGISTRATION",
        required: true,
        options: [],
      },
      {
        id: "lodging-field",
        key: "lodging",
        label: "Lodging",
        helpText: "",
        type: "RADIO",
        scope: "REGISTRATION",
        required: true,
        options: ["Cabin", "Commuting"],
      },
    ],
  }, {
    id: "attendee-fields",
    title: "Attendees",
    description: "",
    fields: [
      {
        id: "first-name-field",
        key: "first_name",
        label: "First name",
        helpText: "",
        type: "TEXT",
        scope: "ATTENDEE",
        required: true,
        options: [],
      },
      {
        id: "last-name-field",
        key: "last_name",
        label: "Last name",
        helpText: "",
        type: "TEXT",
        scope: "ATTENDEE",
        required: true,
        options: [],
      },
      {
        id: "meal-field",
        key: "meal",
        label: "Meal",
        helpText: "",
        type: "RADIO",
        scope: "ATTENDEE",
        required: true,
        options: ["Vegetarian", "Vegan"],
        availabilityMode: "CAPACITY",
        choiceLimits: { Vegetarian: 20, Vegan: 20 },
      },
      {
        id: "notes-field",
        key: "notes",
        label: "Notes",
        helpText: "",
        type: "TEXT",
        scope: "ATTENDEE",
        required: false,
        options: [],
      },
      {
        id: "seminar-field",
        key: "seminar_preferences",
        label: "Seminar preferences",
        helpText: "",
        type: "RANKED_CHOICE",
        scope: "ATTENDEE",
        required: true,
        options: ["Prayer", "Service"],
        minSelections: 2,
        maxSelections: 2,
        availabilityMode: "RANKED_INTEREST",
        choiceLimits: { Prayer: 1, Service: 1 },
      },
    ],
  }],
};

const registrationResponses = {
  primary_contact_name: "Taylor Contact",
  email: "taylor@example.test",
  lodging: "Cabin",
};
const attendeeResponses = {
  first_name: "Avery",
  last_name: "Guest",
  meal: "Vegetarian",
  notes: "Near the aisle",
  seminar_preferences: ["Prayer", "Service"],
};

function repositoryFixture() {
  const operations = new Map<string, Record<string, unknown>>();
  const registration = {
    id: "registration-1",
    eventId: "event-1",
    confirmationCode: "REG-123",
    status: "CONFIRMED",
    totalAmount: 0,
    updatedAt: initialUpdatedAt,
    event: {
      id: "event-1",
      name: "Test Event",
      timezone: "America/Chicago",
      startsAt: new Date("2026-10-09T14:00:00.000Z"),
      endsAt: new Date("2026-10-11T22:00:00.000Z"),
      capacity: 50,
    },
    accountHolderPerson: {
      id: "person-contact",
      firstName: "Taylor",
      lastName: "Contact",
      normalizedEmail: "taylor@example.test",
      phone: null,
    },
    publicFormSubmission: {
      formVersionId: "form-version-1",
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
      responses: { ...registrationResponses },
      pricingSnapshot: { totalCents: 0, pricingDate: "2026-08-01" },
      formVersion: {
        id: "form-version-1",
        versionNumber: 1,
        definition,
        form: { id: "form-1", name: "Test form", slug: "test-form" },
      },
    },
    attendees: [{
      id: "attendee-1",
      personId: "person-attendee",
      position: 0,
      attendeeType: "ATTENDEE",
      attendeeTypeDefinitionId: null,
      attendeeTypeDefinition: null,
      profileSnapshot: {
        firstName: "Avery",
        lastName: "Guest",
        email: null,
        phone: null,
      },
      formResponses: { ...attendeeResponses },
      person: {
        id: "person-attendee",
        firstName: "Avery",
        lastName: "Guest",
        normalizedEmail: null,
        phone: null,
      },
      checkIns: [],
      substitutionOperations: [],
      lodgingAssignments: [] as Array<{ id: string }>,
      lodgingPlaceholderLinks: [] as Array<{ id: string }>,
    }],
    payments: [],
    capacityReservations: [{
      id: "reservation-1",
      registrationAttendeeId: "attendee-1",
      participantKey: "attendee:0",
      fieldId: "meal-field",
      fieldKey: "meal",
      optionValue: "Vegetarian",
      rank: null,
      releasedAt: null,
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
    }, {
      id: "reservation-2",
      registrationAttendeeId: "attendee-1",
      participantKey: "attendee:0",
      fieldId: "seminar-field",
      fieldKey: "seminar_preferences",
      optionValue: "Prayer",
      rank: 0,
      releasedAt: null,
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
    }, {
      id: "reservation-3",
      registrationAttendeeId: "attendee-1",
      participantKey: "attendee:0",
      fieldId: "seminar-field",
      fieldKey: "seminar_preferences",
      optionValue: "Service",
      rank: 1,
      releasedAt: null,
      createdAt: new Date("2026-08-01T12:00:00.000Z"),
    }],
    promoCodeRedemption: null,
    operations: [] as Array<Record<string, unknown>>,
  };
  const tx = {
    $executeRaw: vi.fn(async () => 0),
    // No retention hold is active, so a removal goes ahead.
    healthSnapshotHold: { findMany: vi.fn(async () => [] as Array<{ scope: string; personId: string | null; eventId: string | null }>) },
    // Not a team registration (#809): the team-rule guard has nothing to check.
    clubEventRegistration: { findUnique: vi.fn().mockResolvedValue(null) },
    // The instructor class change log (#1098) reads a removed attendee's picks; there are none.
    honorEnrollment: { findMany: vi.fn().mockResolvedValue([]) },
    // A removed attendee's group memberships (#89) end with them.
    attendeeGroupMembership: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    attendeeGroupWaitlistEntry: { updateMany: vi.fn().mockResolvedValue({ count: 0 }), findMany: vi.fn().mockResolvedValue([]) },
    eventAttendeeType: {
      findMany: vi.fn(async () => []),
    },
    registrationLedgerEntry: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => data),
      createMany: vi.fn(async () => ({ count: 1 })),
    },
    registrationOperation: {
      findUnique: vi.fn(async ({ where }: { where: { eventId_clientRequestId: { clientRequestId: string } } }) => (
        operations.get(where.eventId_clientRequestId.clientRequestId) ?? null
      )),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        operations.set(String(data.clientRequestId), data);
        registration.operations.unshift({
          id: data.id,
          afterSnapshot: data.afterSnapshot,
          createdAt: data.createdAt,
        });
        return data;
      }),
    },
    registration: {
      findFirst: vi.fn(async () => structuredClone(registration)),
      findUnique: vi.fn(async () => ({ totalAmount: registration.totalAmount })),
      update: vi.fn(async ({ data }: { data: { totalAmount: number } }) => {
        registration.totalAmount = data.totalAmount;
        registration.updatedAt = new Date("2026-08-04T13:00:00.000Z");
        return registration;
      }),
    },
    registrationAttendee: {
      count: vi.fn(async () => 0),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      update: vi.fn(async ({ where, data }: {
        where: { id: string };
        data: { position: number; attendeeType: string; attendeeTypeDefinitionId: string | null; profileSnapshot: Record<string, unknown>; formResponses: Record<string, unknown> };
      }) => {
        const attendee = registration.attendees.find((candidate) => candidate.id === where.id)!;
        Object.assign(attendee, data);
        return attendee;
      }),
      create: vi.fn(),
    },
    registrationCapacityReservation: {
      findMany: vi.fn(async () => []),
      updateMany: vi.fn(async () => ({ count: 1 })),
      upsert: vi.fn(async ({ update }: { update: Record<string, unknown> }) => {
        Object.assign(registration.capacityReservations[0], update);
        return registration.capacityReservations[0];
      }),
    },
    promoCodeRedemption: { update: vi.fn() },
    registrationAdjustment: { aggregate: vi.fn().mockResolvedValue({ _sum: { amountCents: null } }) },
    // The removed attendees' active meal selections (#210); none unless a test supplies them.
    eventMealSelection: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    // Card fees already applied by earlier card payments (#415); none unless a test supplies them.
    payment: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    person: { findUnique: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn(async () => ({})) },
  };
  const prisma = {
    $transaction: vi.fn(async (operation: (client: typeof tx) => unknown) => operation(tx)),
  };
  dependencies.getPrisma.mockReturnValue(prisma);
  dependencies.getRegistrationByIdWithClient.mockImplementation(async () => ({
    id: registration.id,
    publicSubmission: {
      responses: registration.publicFormSubmission.responses,
      pricingSnapshot: registration.publicFormSubmission.pricingSnapshot,
    },
  }));
  return { registration, tx };
}

async function commitAmendment(
  clientRequestId: string,
  expectedUpdatedAt: string,
  responses: typeof attendeeResponses,
  now: Date,
) {
  const input = {
    clientRequestId,
    expectedUpdatedAt,
    reason: "Registrant requested the change.",
    responses: {
      lodging: registrationResponses.lodging,
      email: registrationResponses.email,
      primary_contact_name: registrationResponses.primary_contact_name,
    },
    attendees: [{
      attendeeId: "attendee-1",
      clientId: "attendee-row-1",
      responses,
    }],
    previewOnly: true,
  };
  const preview = await previewRegistrationAmendment(
    "event-1",
    "registration-1",
    input,
  );
  const committedInput = {
    ...input,
    previewOnly: false as const,
    quoteFingerprint: preview.quoteFingerprint,
  };
  const result = await amendRegistration(
    "event-1",
    "registration-1",
    committedInput,
    actor,
    now,
  );
  return { committedInput, result };
}

beforeEach(() => {
  vi.clearAllMocks();
  dependencies.enqueueRegistrationUpdatedMessage.mockResolvedValue({
    messageIds: ["message-1"],
    pendingMessageIds: ["message-1"],
    deliveryMode: "LOCAL_CAPTURE",
    skippedReason: null,
  });
});

describe("registration amendments repository", () => {
  it("resolves sourced attendee type identity and preserves a deactivated snapshot", () => {
    const sourcedDefinition = structuredClone(definition) as RegistrationFormDefinition;
    sourcedDefinition.sections[1]!.fields.push({
      id: "attendee-type-field",
      key: "attendee_type",
      label: "Attendee type",
      helpText: "",
      type: "RADIO",
      scope: "ATTENDEE",
      required: true,
      options: ["ADULT"],
      optionSource: "ATTENDEE_TYPES",
    });
    const configured = [{ id: "type-adult", code: "ADULT", label: "Adult", isActive: true }];
    expect(resolveAmendmentAttendeeType(sourcedDefinition, { attendee_type: "ADULT" }, configured, null))
      .toEqual({ attendeeType: "Adult", attendeeTypeDefinitionId: "type-adult" });
    expect(resolveAmendmentAttendeeType(sourcedDefinition, { attendee_type: "YOUTH" }, configured, {
      attendeeType: "Youth",
      attendeeTypeDefinitionId: "type-youth",
      attendeeTypeDefinition: { id: "type-youth", code: "YOUTH", label: "Youth" },
    })).toEqual({ attendeeType: "Youth", attendeeTypeDefinitionId: "type-youth" });
  });

  it("re-types from the legacy attendee_type answer on a general event, failing closed (#1403)", () => {
    const configured = [{ id: "type-adult", code: "ADULT", label: "Adult" }, { id: "type-teen", code: "TEEN", label: "Teen" }];
    const asAdult = { attendeeType: "Adult", attendeeTypeDefinitionId: "type-adult", attendeeTypeDefinition: { id: "type-adult", code: "ADULT", label: "Adult" } };
    // Amended from Adult to Teen: the attendee is no longer an adult.
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, { attendee_type: "Teen" }, configured, asAdult, "GENERAL"))
      .toEqual({ attendeeType: "Teen", attendeeTypeDefinitionId: "type-teen" });
    // No match, or a blank answer, clears the type.
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, { attendee_type: "Worker" }, configured, asAdult, "GENERAL"))
      .toEqual({ attendeeType: "WORKER", attendeeTypeDefinitionId: null });
    // The stale "Adult" label goes too, so the attendee-type backfill cannot re-link a minor as an adult.
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, { attendee_type: "Teen" }, [configured[0]!], asAdult, "GENERAL"))
      .toEqual({ attendeeType: "CHILD", attendeeTypeDefinitionId: null });
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, { attendee_type: "" }, configured, asAdult, "GENERAL"))
      .toMatchObject({ attendeeTypeDefinitionId: null });
    // An unchanged answer for a since-deactivated type keeps it.
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, { attendee_type: "Adult" }, [configured[1]!], asAdult, "GENERAL"))
      .toMatchObject({ attendeeTypeDefinitionId: "type-adult" });
    // Without the answer, or on a club event, the current type is left alone.
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, {}, configured, asAdult, "GENERAL"))
      .toMatchObject({ attendeeTypeDefinitionId: "type-adult" });
    expect(resolveAmendmentAttendeeType(definition as RegistrationFormDefinition, { attendee_type: "Teen" }, configured, asAdult, "CLUB"))
      .toMatchObject({ attendeeTypeDefinitionId: "type-adult" });
  });

  it("rejects cross-attendee and new-attendee use of a deactivated type", () => {
    const sourcedDefinition = structuredClone(definition) as RegistrationFormDefinition;
    sourcedDefinition.sections[1]!.fields.push({
      id: "attendee-type-field", key: "attendee_type", label: "Attendee type", helpText: "",
      type: "RADIO", scope: "ATTENDEE", required: true, options: [], optionSource: "ATTENDEE_TYPES",
    });
    const configured = [{ code: "ADULT", isActive: true }, { code: "YOUTH", isActive: false }];
    const current = [{ id: "attendee-1", attendeeTypeDefinition: { code: "ADULT" } }];
    expect(() => assertAmendmentAttendeeTypeSelections(
      sourcedDefinition,
      [{ attendeeId: "attendee-1", responses: { attendee_type: "YOUTH" } }],
      configured,
      current,
    )).toThrow("deactivated attendee type");
    expect(() => assertAmendmentAttendeeTypeSelections(
      sourcedDefinition,
      [{ attendeeId: null, responses: { attendee_type: "YOUTH" } }],
      configured,
      current,
    )).toThrow("deactivated attendee type");
  });

  it("preserves a deactivated type only for its existing attendee", () => {
    const sourcedDefinition = structuredClone(definition) as RegistrationFormDefinition;
    sourcedDefinition.sections[1]!.fields.push({
      id: "attendee-type-field", key: "attendee_type", label: "Attendee type", helpText: "",
      type: "RADIO", scope: "ATTENDEE", required: true, options: [], optionSource: "ATTENDEE_TYPES",
    });
    expect(() => assertAmendmentAttendeeTypeSelections(
      sourcedDefinition,
      [{ attendeeId: "attendee-1", responses: { attendee_type: "YOUTH" } }],
      [{ code: "YOUTH", isActive: false }],
      [{ id: "attendee-1", attendeeTypeDefinition: { code: "YOUTH" } }],
    )).not.toThrow();
  });

  it("keeps card fees already applied by a card deposit or a pay-later card settlement in the total (#415)", async () => {
    const baseline = repositoryFixture();
    const changed = { ...attendeeResponses, notes: "Near the front" };
    await commitAmendment(
      "2b8f0d5e-9a53-4f1c-b0a8-6a1d5e7c9001",
      initialUpdatedAt.toISOString(),
      changed,
      new Date("2026-08-04T13:00:00.000Z"),
    );
    const totalWithoutFees = baseline.registration.totalAmount;

    const withFee = repositoryFixture();
    // A $65 card deposit paid with its $2.26 fee, which joined the total when the payment succeeded.
    withFee.tx.payment.findMany.mockResolvedValue([{
      amount: 67.26,
      paymentAttempt: { surchargeCents: 226 },
      refunds: [],
    }]);
    await commitAmendment(
      "2b8f0d5e-9a53-4f1c-b0a8-6a1d5e7c9002",
      initialUpdatedAt.toISOString(),
      changed,
      new Date("2026-08-04T13:00:00.000Z"),
    );
    expect(Math.round((withFee.registration.totalAmount - totalWithoutFees) * 100)).toBe(226);

    // A fee on a payment refunded in full was given back and does not count.
    const refunded = repositoryFixture();
    refunded.tx.payment.findMany.mockResolvedValue([{
      amount: 67.26,
      paymentAttempt: { surchargeCents: 226 },
      refunds: [{ amount: 67.26 }],
    }]);
    await commitAmendment(
      "2b8f0d5e-9a53-4f1c-b0a8-6a1d5e7c9003",
      initialUpdatedAt.toISOString(),
      changed,
      new Date("2026-08-04T13:00:00.000Z"),
    );
    expect(refunded.registration.totalAmount).toBe(totalWithoutFees);
  });

  it("enqueues one update for a real amendment and does not enqueue again on replay", async () => {
    repositoryFixture();
    const clientRequestId = "1616c563-e266-44b4-8c9a-d77e88ac3923";
    const changedResponses = { ...attendeeResponses, notes: "Near the front" };

    const amended = await commitAmendment(
      clientRequestId,
      initialUpdatedAt.toISOString(),
      changedResponses,
      new Date("2026-08-04T13:00:00.000Z"),
    );
    const replayed = await amendRegistration(
      "event-1",
      "registration-1",
      amended.committedInput,
      actor,
      new Date("2026-08-04T13:05:00.000Z"),
    );

    expect(amended.result.pendingMessageIds).toEqual(["message-1"]);
    expect(replayed.pendingMessageIds).toEqual(["message-1"]);
    expect(dependencies.enqueueRegistrationUpdatedMessage).toHaveBeenCalledOnce();
    // The notice is queued held, without an attachment: the PDF is made after the commit, never inside the transaction (#1082).
    const queuedInput = dependencies.enqueueRegistrationUpdatedMessage.mock.calls[0]![1] as { holdUntil: Date; attachmentId?: string };
    expect(queuedInput.holdUntil.getTime()).toBeGreaterThan(Date.now());
    expect(queuedInput.attachmentId).toBeUndefined();
    // After the commit, once (not again on the replay), with the held notice so the PDF can be attached and the staff copy re-sent.
    expect(finishRegistrationChange).toHaveBeenCalledOnce();
    expect(finishRegistrationChange).toHaveBeenCalledWith(expect.objectContaining({
      eventId: "event-1",
      registrationId: "registration-1",
      meaningful: true,
      heldMessageIds: ["message-1"],
      changeKey: expect.stringMatching(/^amendment:/),
    }));
    expect(JSON.stringify(dependencies.enqueueRegistrationUpdatedMessage.mock.calls))
      .not.toContain("taylor@example.test");
    expect(JSON.stringify(dependencies.enqueueRegistrationUpdatedMessage.mock.calls))
      .not.toContain("Avery");
  });

  it("hands the update notice the amendment's new pricing before its operation exists (#621)", async () => {
    const { registration } = repositoryFixture();
    let operationsWhenQueued = -1;
    dependencies.enqueueRegistrationUpdatedMessage.mockImplementation(async () => {
      operationsWhenQueued = registration.operations.length;
      return { messageIds: ["message-1"], pendingMessageIds: ["message-1"], deliveryMode: "LOCAL_CAPTURE", skippedReason: null };
    });

    await commitAmendment(
      "5b0f6a3e-8a4c-4a55-9d0e-4f8a3d9a7c11",
      initialUpdatedAt.toISOString(),
      { ...attendeeResponses, notes: "Near the front" },
      new Date("2026-08-04T13:00:00.000Z"),
    );

    // The notice is queued before the AMENDMENT operation that stores the new snapshot is created,
    // so the new snapshot travels with the request instead of being read back from the database.
    expect(operationsWhenQueued).toBe(0);
    const queuedInput = dependencies.enqueueRegistrationUpdatedMessage.mock.calls[0][1];
    expect(queuedInput.pricingSnapshot).toMatchObject({ attendeeCount: 1, lineItems: [], totalCents: 0 });
    expect(queuedInput.pricingSnapshot.amendedAt).toEqual(expect.any(String));
  });

  it("lets staff amend a registration after the event's last day (#575)", async () => {
    repositoryFixture();
    const amended = await commitAmendment(
      "5b1f0c7e-7a55-4a52-a2c5-5f0d9d3b3a11",
      initialUpdatedAt.toISOString(),
      { ...attendeeResponses, notes: "Corrected after the event" },
      // Well after 2026-10-11, the event's last day in America/Chicago.
      new Date("2026-11-15T13:00:00.000Z"),
    );
    expect(amended.result.pendingMessageIds).toEqual(["message-1"]);
    expect(dependencies.enqueueRegistrationUpdatedMessage).toHaveBeenCalledOnce();
  });

  it("does not enqueue an update for an unchanged amendment", async () => {
    const { registration } = repositoryFixture();

    const { result } = await commitAmendment(
      "18bd6c4a-27cc-4ce5-a501-30325f293f88",
      registration.updatedAt.toISOString(),
      {
        notes: attendeeResponses.notes,
        meal: attendeeResponses.meal,
        last_name: attendeeResponses.last_name,
        first_name: attendeeResponses.first_name,
        seminar_preferences: attendeeResponses.seminar_preferences,
      },
      new Date("2026-08-04T13:00:00.000Z"),
    );

    expect(result.pendingMessageIds).toEqual([]);
    expect(dependencies.enqueueRegistrationUpdatedMessage).not.toHaveBeenCalled();
    // Still handed to the after-commit step, which sends only when the PDF changed and an earlier version exists (#1082).
    expect(finishRegistrationChange).toHaveBeenCalledWith(expect.objectContaining({ meaningful: false, heldMessageIds: [] }));
  });

  it("requires a reason and records a staff seminar override through the amendment path", async () => {
    const { registration, tx } = repositoryFixture();
    const input = {
      clientRequestId: "10ab0f4d-163f-4d3d-a842-e328665838ef",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{
        attendeeId: "attendee-1",
        clientId: "attendee-row-1",
        responses: {
          ...attendeeResponses,
          seminar_preferences: ["Service", "Prayer"],
        },
      }],
      previewOnly: true as const,
    };

    await expect(previewRegistrationAmendment(
      "event-1",
      "registration-1",
      input,
    )).rejects.toThrow("Enter a reason for a staff seminar preference override.");

    const { result } = await commitAmendment(
      input.clientRequestId,
      input.expectedUpdatedAt,
      input.attendees[0].responses,
      new Date("2026-08-04T13:00:00.000Z"),
    );
    expect(result.registration.publicSubmission?.responses).toBeDefined();
    expect(dependencies.enqueueRegistrationUpdatedMessage).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({ changeCategory: "SEMINAR_PREFERENCES" }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: actor.id,
        correlationId: input.clientRequestId,
        metadata: expect.objectContaining({
          reason: "Registrant requested the change.",
          seminarPreferenceOverride: true,
        }),
      }),
    });
  });

  it("lets staff clear a required seminar ranking with a reason, e.g. a Teen (WR26)", async () => {
    const { registration } = repositoryFixture();
    const input = {
      clientRequestId: "5f0f8f3a-2b5c-4f59-9d8e-0d6f3d7c1a11",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: {
        lodging: registrationResponses.lodging,
        email: registrationResponses.email,
        primary_contact_name: registrationResponses.primary_contact_name,
      },
      attendees: [{
        attendeeId: "attendee-1",
        clientId: "attendee-row-1",
        responses: { ...attendeeResponses, seminar_preferences: [] as string[] },
      }],
      previewOnly: true as const,
    };
    await expect(previewRegistrationAmendment("event-1", "registration-1", input))
      .rejects.toThrow("Enter a reason for a staff seminar preference override.");
    const preview = await previewRegistrationAmendment("event-1", "registration-1", {
      ...input,
      reason: "Teen program; no seminars.",
    });
    expect(preview.quoteFingerprint).toMatch(/^[a-f0-9]{64}$/);
  });

  it("edits an older registration without tripping on answers nobody changed (WR26)", async () => {
    const { registration, tx } = repositoryFixture();
    // Imported from the 2026 sheets: an answer this form doesn't configure, and a
    // Teen with no seminar ranks even though the question is required.
    const legacy = { ...attendeeResponses, attendee_email: "avery@example.test", seminar_preferences: [] as string[] };
    registration.attendees[0].formResponses = { ...legacy };
    const input = {
      clientRequestId: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{
        attendeeId: "attendee-1",
        clientId: "attendee-row-1",
        responses: { ...legacy, meal: "Vegan" },
      }],
      previewOnly: true as const,
    };
    const preview = await previewRegistrationAmendment("event-1", "registration-1", input);
    await amendRegistration("event-1", "registration-1", {
      ...input,
      previewOnly: false as const,
      quoteFingerprint: preview.quoteFingerprint,
    }, actor, new Date("2026-08-04T13:00:00.000Z"));
    // The unconfigured answer is kept as it was.
    expect(tx.registrationAttendee.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        formResponses: expect.objectContaining({ attendee_email: "avery@example.test", meal: "Vegan" }),
      }),
    }));
  });

  it("still checks an unconfigured answer that was added or changed", async () => {
    const { registration } = repositoryFixture();
    const legacy = { ...attendeeResponses, attendee_email: "avery@example.test" };
    registration.attendees[0].formResponses = { ...legacy };
    await expect(previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "8d2e3f4a-5b6c-4d7e-8f9a-0b1c2d3e4f5a",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{
        attendeeId: "attendee-1",
        clientId: "attendee-row-1",
        responses: { ...attendeeResponses, attendee_email: "someone-else@example.test" },
      }],
      previewOnly: true as const,
    })).rejects.toMatchObject({ code: "INVALID_AMENDMENT" });
  });

  it("still reports an issue a changed answer newly causes, like a Teen changed to an Adult (WR26)", async () => {
    const { registration } = repositoryFixture();
    // Seminar ranks are optional for "Vegan" here, standing in for a Teen.
    const conditional = structuredClone(definition);
    const seminar = conditional.sections.flatMap((section) => section.fields).find((field) => field.key === "seminar_preferences")!;
    Object.assign(seminar, { optionalWhen: { fieldKey: "meal", operator: "EQUALS", value: "Vegan" } });
    registration.publicFormSubmission.formVersion.definition = conditional;
    const teen = { ...attendeeResponses, meal: "Vegan", seminar_preferences: [] as string[] };
    registration.attendees[0].formResponses = { ...teen };
    const edit = (meal: string) => previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "0f4a5b6c-7d8e-4f9a-8b1c-2d3e4f5a6b7c",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...teen, meal, notes: "Updated" } }],
      previewOnly: true as const,
    });
    await expect(edit("Vegan")).resolves.toBeTruthy();
    await expect(edit("Vegetarian")).rejects.toMatchObject({ code: "INVALID_AMENDMENT" });
  });

  it("edits an attendee substituted before answers followed the substitution (WR26)", async () => {
    const { registration, tx } = repositoryFixture();
    // The person and snapshot are the replacement; the answers still hold the prior name.
    Object.assign(registration.attendees[0].person, { firstName: "Riley", lastName: "Guest" });
    Object.assign(registration.attendees[0].profileSnapshot, { firstName: "Riley", lastName: "Guest" });
    const input = {
      clientRequestId: "1a5b6c7d-8e9f-4a0b-9c2d-3e4f5a6b7c8d",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{
        attendeeId: "attendee-1",
        clientId: "attendee-row-1",
        responses: { ...attendeeResponses, first_name: "riley", last_name: "Guest", meal: "Vegan" },
      }],
      previewOnly: true as const,
    };
    const preview = await previewRegistrationAmendment("event-1", "registration-1", input);
    await amendRegistration("event-1", "registration-1", {
      ...input,
      previewOnly: false as const,
      quoteFingerprint: preview.quoteFingerprint,
    }, actor, new Date("2026-08-04T13:00:00.000Z"));
    expect(tx.registrationAttendee.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ formResponses: expect.objectContaining({ first_name: "riley", last_name: "Guest" }) }),
    }));
    // Someone else's name is still a substitution, not an edit.
    await expect(previewRegistrationAmendment("event-1", "registration-1", {
      ...input,
      clientRequestId: "2b6c7d8e-9f0a-4b1c-8d3e-4f5a6b7c8d9e",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      attendees: [{ ...input.attendees[0], responses: { ...input.attendees[0].responses, first_name: "Jordan" } }],
    })).rejects.toMatchObject({ code: "ATTENDEE_IDENTITY_CHANGED" });
  });

  it("refuses to remove an attendee who has room assignment history, naming the way out", async () => {
    const { registration } = repositoryFixture();
    const kept = registration.attendees[0]!;
    registration.attendees.push({
      ...structuredClone(kept),
      id: "attendee-2",
      person: { ...kept.person, id: "person-attendee-2", firstName: "Riley", lastName: "Sample" },
      lodgingAssignments: [{ id: "assignment-1" }],
    } as typeof kept);
    await expect(previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "5d1f7a2e-3b4c-4d6e-8f90-a1b2c3d4e5f6",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...attendeeResponses } }],
      previewOnly: true as const,
    })).rejects.toMatchObject({ code: "ATTENDEE_HAS_HISTORY", message: expect.stringContaining("Cancel the registration instead") });
  });

  describe("removing a person while a retention hold covers them", () => {
    function withSecondAttendee(registration: ReturnType<typeof repositoryFixture>["registration"]) {
      const kept = registration.attendees[0]!;
      registration.attendees.push({
        ...structuredClone(kept),
        id: "attendee-2",
        personId: "person-attendee-2",
        person: { ...kept.person, id: "person-attendee-2", firstName: "Riley", lastName: "Sample" },
      } as typeof kept);
      return {
        clientRequestId: "7f3b9c40-5d6e-4f80-8b12-c3d4e5f60718",
        expectedUpdatedAt: registration.updatedAt.toISOString(),
        reason: "",
        responses: { ...registrationResponses },
        attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...attendeeResponses } }],
        previewOnly: true as const,
      };
    }

    it("refuses while a hold on that person is active, with the plain message", async () => {
      const { registration, tx } = repositoryFixture();
      tx.healthSnapshotHold.findMany.mockResolvedValue([{ scope: "PERSON", personId: "person-attendee-2", eventId: null }]);
      await expect(previewRegistrationAmendment("event-1", "registration-1", withSecondAttendee(registration))).rejects.toMatchObject({
        code: "ATTENDEE_UNDER_HOLD",
        message: "This person is under a retention hold, so they cannot be removed from this registration. Ask a system administrator to lift the hold first.",
        details: { attendeeId: "attendee-2", attendeeName: "Riley Sample" },
      });
    });

    it("refuses while a hold on the whole event is active", async () => {
      const { registration, tx } = repositoryFixture();
      tx.healthSnapshotHold.findMany.mockResolvedValue([{ scope: "EVENT", personId: null, eventId: "event-1" }]);
      await expect(previewRegistrationAmendment("event-1", "registration-1", withSecondAttendee(registration))).rejects.toMatchObject({ code: "ATTENDEE_UNDER_HOLD" });
    });

    it("allows the removal when the hold is on someone else, or on another event", async () => {
      const { registration, tx } = repositoryFixture();
      tx.healthSnapshotHold.findMany.mockResolvedValue([
        { scope: "PERSON", personId: "person-attendee", eventId: null },
        { scope: "EVENT", personId: null, eventId: "event-2" },
      ]);
      await expect(previewRegistrationAmendment("event-1", "registration-1", withSecondAttendee(registration))).resolves.toBeDefined();
    });

    it("does not read holds when nobody is removed", async () => {
      const { registration, tx } = repositoryFixture();
      tx.healthSnapshotHold.findMany.mockResolvedValue([{ scope: "EVENT", personId: null, eventId: "event-1" }]);
      await previewRegistrationAmendment("event-1", "registration-1", {
        clientRequestId: "7f3b9c40-5d6e-4f80-8b12-c3d4e5f60719",
        expectedUpdatedAt: registration.updatedAt.toISOString(),
        reason: "",
        responses: { ...registrationResponses },
        attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...attendeeResponses } }],
        previewOnly: true as const,
      });
      expect(tx.healthSnapshotHold.findMany).not.toHaveBeenCalled();
    });

    it("on a real change takes the hold-table lock, deletes nothing and audits the refusal with ids only", async () => {
      const { registration, tx } = repositoryFixture();
      tx.healthSnapshotHold.findMany.mockResolvedValue([{ scope: "PERSON", personId: "person-attendee-2", eventId: null }]);
      const auditCreate = vi.fn(async () => ({}));
      Object.assign(dependencies.getPrisma(), { auditLog: { create: auditCreate } });
      const input = withSecondAttendee(registration);
      const preview = { ...input, previewOnly: false as const, quoteFingerprint: "any" };
      await expect(amendRegistration("event-1", "registration-1", preview, { kind: "STAFF", id: "user-1", displayName: "Staff" }, new Date("2026-08-02T12:00:00.000Z")))
        .rejects.toMatchObject({ code: "ATTENDEE_UNDER_HOLD" });
      expect(tx.$executeRaw).toHaveBeenCalled();
      expect(tx.registrationAttendee.deleteMany).not.toHaveBeenCalled();
      expect(auditCreate).toHaveBeenCalledTimes(1);
      const data = (auditCreate.mock.calls[0] as unknown as [{ data: { action: string; metadata: Record<string, unknown>; summary: string } }])[0].data;
      expect(data.action).toBe("REGISTRATION_REMOVAL_REFUSED_HOLD");
      expect(data.metadata).toMatchObject({ attendeeId: "attendee-2", heldCount: 1, actorKind: "STAFF" });
      expect(JSON.stringify(data)).not.toContain("Riley");
    });
  });

  describe("removing an attendee who has meal selections (#210)", () => {
    function removalInput(registration: ReturnType<typeof repositoryFixture>["registration"]) {
      const kept = registration.attendees[0]!;
      if (!registration.attendees.some((attendee) => attendee.id === "attendee-2")) {
        registration.attendees.push({ ...structuredClone(kept), id: "attendee-2", person: { ...kept.person, id: "person-attendee-2", firstName: "Riley", lastName: "Sample" } } as typeof kept);
      }
      return {
        clientRequestId: "6e2f8b3f-4c5d-4e7f-9a01-b2c3d4e5f607",
        expectedUpdatedAt: registration.updatedAt.toISOString(),
        reason: "",
        responses: { ...registrationResponses },
        attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...attendeeResponses } }],
        previewOnly: true as const,
      };
    }
    const staffMeal = [{ quantity: 1, unitPriceCents: 800, payer: "ATTENDEE", source: "STAFF" }];

    it("counts the meal credit once in the quote, so the total fits exactly", async () => {
      const { registration, tx } = repositoryFixture();
      registration.status = "CONFIRMED";
      tx.registrationAdjustment.aggregate.mockResolvedValue({ _sum: { amountCents: 13000 } });
      const baseline = await previewRegistrationAmendment("event-1", "registration-1", removalInput(registration));
      tx.eventMealSelection.findMany.mockResolvedValue(staffMeal);
      const withMeal = await previewRegistrationAmendment("event-1", "registration-1", removalInput(registration));
      expect(withMeal.totalCents).toBe(baseline.totalCents - 800);
      expect(withMeal.quoteFingerprint).not.toBe(baseline.quoteFingerprint);
    });

    it("shows the meal credit as its own line so the itemised quote adds up", async () => {
      const { registration, tx } = repositoryFixture();
      registration.status = "CONFIRMED";
      tx.eventMealSelection.findMany.mockResolvedValue(staffMeal);
      const preview = await previewRegistrationAmendment("event-1", "registration-1", removalInput(registration));
      expect(preview.lineItems).toContainEqual({ key: "meal_credit_removed", label: "Meals cancelled for removed people", amountCents: -800 });
    });

    it("commits on a paid registration whose combined new total is fine: the per-line credit does not trip the stored total", async () => {
      // Stored $100, paid $100; the amendment's total is $130 of adjustments (standing in for the new $30 item) minus the $8 meal = $122.
      const { registration, tx } = repositoryFixture();
      registration.status = "CONFIRMED";
      registration.totalAmount = 100;
      (registration.payments as unknown[]).push({ amount: 100, refunds: [] });
      tx.registrationAdjustment.aggregate.mockResolvedValue({ _sum: { amountCents: 13000 } });
      const selection = {
        id: "selection-1", eventId: "event-1", planId: "plan-1", mealType: "LUNCH", serviceId: null, registrationId: "registration-1", registrationAttendeeId: "attendee-2",
        ageGroup: "ADULT", quantity: 1, status: "ACTIVE", source: "STAFF", payer: "ATTENDEE", unitPriceCents: 800, conferenceRateCents: 0, dietaryCategories: [],
        attendee: { attendeeTypeDefinitionId: null },
      };
      tx.eventMealSelection.findMany.mockResolvedValue([selection]);
      const eventMealTicket = { findMany: vi.fn(async () => [{ id: "ticket-1" }]), updateMany: vi.fn(async () => ({ count: 1 })), createMany: vi.fn(async () => ({ count: 0 })) };
      Object.assign(tx, {
        // The ticket sync (#916) locks the selection row; every other raw query here is the registration status lock.
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => (
          strings.join("?").includes('FROM "EventMealSelection"') ? [{ eventId: "event-1", status: "CANCELLED", quantity: 1 }] : [{ status: "CONFIRMED" }]
        )),
        eventMealTicket,
        user: { findUnique: vi.fn(async () => ({ displayName: "Finance Staff" })) },
        eventMealSelection: { findMany: tx.eventMealSelection.findMany, update: vi.fn(async () => ({ ...selection, status: "CANCELLED" })) },
        eventMealSelectionChange: { create: vi.fn(async () => ({ id: "change-1" })) },
        eventMealLedgerEntry: { create: vi.fn(async () => ({})) },
      });
      (tx.registrationAdjustment as Record<string, unknown>).create = vi.fn(async () => ({ id: "adjustment-1" }));
      // The removed attendee holds a pick in a class that has an instructor (#1098): their leave is logged before the attendee (and
      // the pick, which goes with it) is deleted.
      Object.assign(tx, {
        honorEnrollment: {
          findMany: vi.fn(async ({ where }: { where: { registrationAttendeeId?: { in: string[] } } }) => (where.registrationAttendeeId
            ? [{ id: "pick-1" }]
            : [{
              id: "pick-1", eventId: "event-1", offeringId: "class-knots", registrationAttendeeId: "attendee-2",
              organization: { name: "Synthetic Pathfinders" },
              registrationAttendee: { profileSnapshot: { firstName: "Riley", lastName: "Sample", ageOnEventDate: 11 } },
            }])),
        },
        honorClassChange: { createManyAndReturn: vi.fn(async () => [{ id: "change-1" }]) },
      });
      const input = removalInput(registration);
      const preview = await previewRegistrationAmendment("event-1", "registration-1", input);
      expect(preview.totalCents).toBe(12200);
      await amendRegistration("event-1", "registration-1", { ...input, previewOnly: false as const, quoteFingerprint: preview.quoteFingerprint }, actor, new Date("2026-08-04T13:00:00.000Z"));
      expect((tx.registrationAdjustment as unknown as { create: ReturnType<typeof vi.fn> }).create).toHaveBeenCalledWith({ data: expect.objectContaining({ kind: "MEAL", amountCents: -800 }) });
      expect(registration.totalAmount).toBe(122);
      // The ledger counts the meal credit once: the line records it, and the amendment records the rest of the change.
      const ledger = tx.registrationLedgerEntry as unknown as { create: ReturnType<typeof vi.fn>; createMany: ReturnType<typeof vi.fn> };
      const meal = ledger.createMany.mock.calls[0]![0].data[0];
      const amendment = ledger.create.mock.calls[0]![0].data;
      expect(meal).toMatchObject({ sourceType: "STAFF_ADJUSTMENT", amountCents: -800 });
      expect(meal.amountCents + amendment.amountCents).toBe(12_200 - 10_000);
      const changeLog = (tx as unknown as { honorClassChange: { createManyAndReturn: ReturnType<typeof vi.fn> } }).honorClassChange.createManyAndReturn;
      expect(changeLog).toHaveBeenCalledTimes(1);
      expect(changeLog.mock.calls[0]![0].data).toEqual([expect.objectContaining({
        enrollmentId: "pick-1", registrationAttendeeId: "attendee-2", kind: "LEFT", youthName: "Riley Sample", clubName: "Synthetic Pathfinders", ageOnEventDate: 11,
      })]);
      const removeAttendees = tx.registrationAttendee.deleteMany as unknown as ReturnType<typeof vi.fn>;
      expect(changeLog.mock.invocationCallOrder[0]).toBeLessThan(removeAttendees.mock.invocationCallOrder[0]!);
      // Cancelling the removed attendee's selection retires their tickets (#916).
      expect(eventMealTicket.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["ticket-1"] } }, data: { cancelledAt: expect.any(Date) } });
    });

    it("allows a change that does not lower the total, though more than the new total was already paid", async () => {
      const { registration } = repositoryFixture();
      registration.status = "CONFIRMED";
      (registration.payments as unknown[]).push({ amount: 1000, refunds: [] });
      await expect(previewRegistrationAmendment("event-1", "registration-1", removalInput(registration))).resolves.toBeDefined();
    });

    it("refuses with PAYMENT_ADJUSTMENT_REQUIRED when the meal credit would take the total below what was paid", async () => {
      const { registration, tx } = repositoryFixture();
      registration.status = "CONFIRMED";
      tx.registrationAdjustment.aggregate.mockResolvedValue({ _sum: { amountCents: 13000 } });
      const baseline = await previewRegistrationAmendment("event-1", "registration-1", removalInput(registration));
      // Paid exactly what the amendment would otherwise leave, and that is what is owed now: the $8 meal credit tips it below.
      registration.totalAmount = baseline.totalCents / 100;
      (registration.payments as unknown[]).push({ amount: baseline.totalCents / 100, refunds: [] });
      tx.eventMealSelection.findMany.mockResolvedValue(staffMeal);
      await expect(previewRegistrationAmendment("event-1", "registration-1", removalInput(registration))).rejects.toMatchObject({ code: "PAYMENT_ADJUSTMENT_REQUIRED" });
    });
  });

  it("also refuses to remove an attendee linked from an expected-guest placeholder", async () => {
    const { registration } = repositoryFixture();
    const kept = registration.attendees[0]!;
    registration.attendees.push({
      ...structuredClone(kept),
      id: "attendee-2",
      person: { ...kept.person, id: "person-attendee-2", firstName: "Riley", lastName: "Sample" },
      lodgingPlaceholderLinks: [{ id: "placeholder-1" }],
    } as typeof kept);
    await expect(previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "6e2a8b3f-4c5d-4e7f-9a01-b2c3d4e5f607",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...attendeeResponses } }],
      previewOnly: true as const,
    })).rejects.toMatchObject({ code: "ATTENDEE_HAS_HISTORY" });
  });

  it("still requires seminar ranks for a newly added attendee", async () => {
    const { registration } = repositoryFixture();
    await expect(previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "9e3f4a5b-6c7d-4e8f-9a0b-1c2d3e4f5a6b",
      expectedUpdatedAt: registration.updatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses },
      attendees: [
        { attendeeId: "attendee-1", clientId: "attendee-row-1", responses: { ...attendeeResponses } },
        { attendeeId: null, clientId: "attendee-row-2", responses: { first_name: "Riley", last_name: "Guest", meal: "Vegan" } },
      ],
      previewOnly: true as const,
    })).rejects.toMatchObject({ code: "INVALID_AMENDMENT" });
  });
});


describe("amending a directory-sourced registration (#482)", () => {
  const directoryFields = [
    { id: "club-field", key: "club_name", label: "Pathfinder club", helpText: "", type: "SELECT", scope: "REGISTRATION", required: true, options: [], optionSource: "CLUBS_DIRECTORY" },
    { id: "club-other-field", key: "club_name_other", label: "Club — not listed", helpText: "", type: "TEXT", scope: "REGISTRATION", required: true, options: [], conditional: { fieldKey: "club_name", operator: "EQUALS", value: "Not listed" } },
    { id: "church-field", key: "church_name", label: "Church", helpText: "", type: "SELECT", scope: "REGISTRATION", required: false, options: [], optionSource: "CHURCHES_DIRECTORY" },
  ];

  function directoryFixture(stored: Record<string, unknown>) {
    const fixture = repositoryFixture();
    const sourced = structuredClone(definition) as unknown as { sections: Array<{ fields: Array<Record<string, unknown>> }> };
    sourced.sections[0]!.fields.push(...directoryFields);
    fixture.registration.publicFormSubmission.formVersion.definition = sourced as unknown as typeof definition;
    fixture.registration.publicFormSubmission.responses = { ...registrationResponses, ...stored } as typeof registrationResponses;
    const organization = {
      findMany: vi.fn(async ({ where }: { where: { type: "CLUB" | "CHURCH" } }) => (
        where.type === "CLUB"
          ? [{ name: "Test Pathfinders", normalizedName: "test pathfinders" }, { name: "Sample Explorers", normalizedName: "sample explorers" }]
          : [{ name: "Test SDA Church", normalizedName: "test sda church" }]
      )),
    };
    Object.assign(fixture.tx, { organization });
    return { ...fixture, organization };
  }

  function preview(responses: Record<string, unknown>) {
    return previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "7b3e1c52-0d7e-4a8e-9a55-5f0a3f6d2c11",
      expectedUpdatedAt: initialUpdatedAt.toISOString(),
      reason: "Staff correction.",
      responses: { ...registrationResponses, ...responses },
      attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: attendeeResponses }],
      previewOnly: true,
    });
  }

  it("validates an unchanged club and church, even ones since renamed out of the directory, reading it through the transaction", async () => {
    const { organization } = directoryFixture({ club_name: "Old Test Club Name", church_name: "Test SDA Church" });
    await expect(preview({ club_name: "Old Test Club Name", church_name: "Test SDA Church" })).resolves.toBeDefined();
    expect(organization.findMany).toHaveBeenCalled();
  });

  it("lets staff change the club to a different directory value, and rejects one that isn't in the directory", async () => {
    directoryFixture({ club_name: "Test Pathfinders", church_name: "Test SDA Church" });
    await expect(preview({ club_name: "Sample Explorers", church_name: "Test SDA Church" })).resolves.toBeDefined();
    await expect(preview({ club_name: "A Made-Up Club", church_name: "Test SDA Church" }))
      .rejects.toMatchObject({ code: "INVALID_AMENDMENT" });
  });

  it("lets staff correct a \"Not listed\" entry to the real club", async () => {
    directoryFixture({ club_name: "Not listed", club_name_other: "Test Pathfinderz" });
    await expect(preview({ club_name: "Test Pathfinders", club_name_other: "" })).resolves.toBeDefined();
  });

  it("computes server-owned answers with the amendment's own transaction", async () => {
    const { tx } = directoryFixture({ club_name: "Not listed", club_name_other: "Test Pathfinderz" });
    const owned = vi.fn(async (_definition: RegistrationFormDefinition, client: unknown) => {
      expect(client).toBe(tx);
      return { club_name: "Test Pathfinders", club_name_other: null };
    });
    await expect(previewRegistrationAmendment("event-1", "registration-1", {
      clientRequestId: "7b3e1c52-0d7e-4a8e-9a55-5f0a3f6d2c11",
      expectedUpdatedAt: initialUpdatedAt.toISOString(),
      reason: "",
      responses: { ...registrationResponses, club_name: "Not listed", club_name_other: "Test Pathfinderz" },
      attendees: [{ attendeeId: "attendee-1", clientId: "attendee-row-1", responses: attendeeResponses }],
      previewOnly: true,
    }, { ownedRegistrationResponses: owned })).resolves.toBeDefined();
    expect(owned).toHaveBeenCalledTimes(1);
  });
});
