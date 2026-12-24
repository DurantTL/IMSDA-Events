import "server-only";

import { endMembershipsForRemovedAttendees } from "@/modules/attendee-groups/attendee-removal";
import { appendAmendmentDelta } from "@/modules/ledger/entries";
import { ledgerActor, moneyOnlyPricingSnapshot, type LedgerActor } from "@/modules/ledger/domain";
import { isNotificationEnabled } from "@/modules/notifications/settings";
import { partnerClubIssue, partnerClubProblem } from "@/modules/club-registrations/domain";
import { enforceTeamRegistrationRules } from "@/modules/club-teams/registration-guard";
import { coachesCountedElsewhere, reconcileSharedCoachSeats } from "@/modules/club-teams/shared-coach-seats";
import { ROLE_FIELD_KEY, formAsksRole } from "@/modules/club-teams/rules";
import { deliverPermissionMessages } from "@/modules/club-teams/permission-repository";
import { checkLocationSeats } from "@/modules/event-locations/admission";
import { LODGING_LINE_KEY } from "@/modules/lodging/pricing";
import { promoteWaitlistAfterSeatsFreed } from "@/modules/registrations/lifecycle-repository";
import { EventLocationError, locationTransactionTimeoutMs } from "@/modules/event-locations/errors";
import { locationChangeBlock } from "@/modules/honors/locations";

import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { refreshBackgroundCheckMatchesForRegistrations } from "@/modules/background-checks/refresh-after-write";
import { isSeminarPreferenceField } from "@/modules/attendee-accounts/registration-answer-policy";
import { enqueueRegistrationUpdatedMessage } from "@/modules/communications/transactional-messages";
import { finishRegistrationChange } from "@/modules/registration-pdf/after-commit";
import { registrationPdfHoldUntil } from "@/modules/registration-pdf/hold";
import {
  addUndiscountedLine,
  calculationWithLine,
  getAvailabilityMode,
  isChoiceFieldType,
  isFieldVisible,
  registrationFormDefinitionSchema,
  summarizeChoiceUsage,
  type FormCalculation,
  type RegistrationFormDefinition,
  isNotAttendingAnswer,
  realChoiceValues,
} from "@/modules/forms/definition";
import {
  preparePublicRegistration,
  type PreparedPublicAttendee,
  type PublicRegistrationInput,
  type PublicRegistrationIssue,
} from "@/modules/forms/public-domain";
import {
  applyPromoCodeToCalculation,
  isAttendeeTypeRestricted,
  restrictedEligibleSubtotalCents,
  type PromoCodeEvaluation,
} from "@/modules/promo-codes/domain";
import { storedPromoDiscount } from "@/modules/promo-codes/stored-discount";
import { adjustmentTotalCents } from "@/modules/registrations/adjustments";
import { storedRegistrationResponses } from "@/modules/registrations/stored-responses";

export { storedRegistrationResponses };
import { cancelMealSelectionsForAttendees, plannedAttendeeMealCredit, syncFormMealSelections } from "@/modules/meals/selection-repository";
import { MealError } from "@/modules/meals/errors";
import { appliedCardSurchargeCents } from "@/modules/payments/applied-surcharge";
import { carriedChoiceCardFeeCents } from "@/modules/payments/payment-choice-domain";
import { isCardFeeDeferred, withoutDeferredCardFee } from "@/modules/payments/online-card-fee";
import { lockRegistrationLodging, recomputeChurchShare } from "@/modules/lodging/preferences-service";
import { issuesOnChangedAnswers, sameAnswer, splitUnconfiguredAnswers } from "@/modules/registrations/amendment-answers";
import { registrationOperationFingerprint } from "@/modules/registrations/operations-domain";
import { getRegistrationByIdWithClient } from "@/modules/registrations/repository";
import { attendeeTypeSelector } from "@/modules/attendee-types/form-options";
import { LEGACY_ATTENDEE_TYPE_ANSWER_KEY, matchLegacyAttendeeTypeAnswer } from "@/modules/attendee-types/legacy-answer";
import { hydrateFormOptions } from "@/modules/forms/form-options-repository";
import { recordAttendeeClassChanges, withClassChangeKick } from "@/modules/honors/class-change-log";
import { holdAcknowledgmentAnswers } from "@/modules/acknowledgments/domain";
import { holdSignatureAnswers } from "@/modules/signatures/domain";
import type { RegistrationAmendmentInput } from "@/modules/registrations/schemas";
import { formatPersonName } from "@/lib/person-name";
import { attendeesUnderRetentionHold, lockRetentionHoldsForRemoval, RETENTION_HOLD_REMOVAL_MESSAGE } from "@/modules/legal-holds/removal-guard";
import { writeAuditLog } from "@/modules/audit/audit-service";

/** The role answer that maps to a team member (#1050). */
const MEMBER_ROLE_ANSWER = "Pathfinder";

/**
 * Who is amending. A staff user amends any registration through the staff
 * UI. A club director (H3b, #366) may only amend their own club's
 * registration, through the club portal, and is recorded on the operation
 * with their attendee account id instead of a staff user id — the two are
 * different id spaces, so `RegistrationOperation.actorUserId` /
 * `actorAttendeeAccountId` are mutually exclusive (enforced by a database
 * check constraint), same shape as `AttendeeAccountPersonLink`'s actor.
 */
export type AmendmentActor =
  | { kind: "STAFF"; id: string; displayName: string }
  | { kind: "CLUB_DIRECTOR"; attendeeAccountId: string; displayName: string }
  /**
   * A system administrator "acting as" a club's director (#442): attributed
   * to their staff user id plus the act-as record, never to an attendee
   * account. The club path gives them exactly a director's rules.
   */
  | { kind: "STAFF_ACTING_DIRECTOR"; id: string; actAsId: string; displayName: string }
  /**
   * The contact of a "Group" registration (#650), reopening it from its
   * private manage link. A person, not an account: recorded on the operation
   * as `actorPersonId`, never as a staff user or attendee account.
   */
  | { kind: "GROUP_CONTACT"; personId: string; displayName: string };

function amendmentActorUserId(actor: AmendmentActor) {
  return actor.kind === "CLUB_DIRECTOR" || actor.kind === "GROUP_CONTACT" ? null : actor.id;
}

/** The actor as an immutable ledger snapshot (#117): an id, and the name only for a staff member; no foreign key. */
function amendmentLedgerActor(actor: AmendmentActor): LedgerActor {
  if (actor.kind === "CLUB_DIRECTOR") return ledgerActor("ATTENDEE_ACCOUNT", actor.attendeeAccountId, null);
  if (actor.kind === "GROUP_CONTACT") return ledgerActor("PERSON", actor.personId, null);
  return ledgerActor("STAFF", actor.id, actor.displayName);
}

/** Who the audit calls the actor, without a name. */
function amendmentActorNoun(actor: AmendmentActor) {
  if (actor.kind === "STAFF") return "staff member";
  return actor.kind === "GROUP_CONTACT" ? "group contact" : "director";
}

type AmendmentInputAttendee = RegistrationAmendmentInput["attendees"][number];

/**
 * Profile-snapshot markers a trusted server caller may carry onto an amended
 * attendee (club registration, H3b #366), the same markers the original club
 * submission set. Never part of the public amendment schema: the staff route
 * can't set them, and only these keys, with these types, are ever written.
 * Names, contact details, and birth dates are never among them.
 */
export type AmendmentProfileMetadata = {
  clubOrganizationId?: string;
  clubRosterMemberId?: string;
  ageOnEventDate?: number | null;
  temporary?: boolean;
  temporaryAttendeeType?: "ADULT" | "YOUTH" | "UNDERAGE";
  clubGuestId?: string;
  /** A club guest aged 10 to 17 who is not a Pathfinder (#1728); written false when the director unticks it. */
  notPathfinder?: boolean;
  /** Whether the person is a team member or a coach on a team registration (#809), decided by the server. */
  teamRole?: "MEMBER" | "COACH";
  /** A "Group" person's id (#650): the client id the registration form gave them. */
  groupAttendeeId?: string;
};

/**
 * Server-only facts about one amended attendee, keyed by the attendee's
 * `clientId` in `AmendmentServerOptions.attendees`. `personId` links a newly
 * added attendee to a known person (a club roster member) instead of
 * matching by name and email; `rosterName` see above; `email` replaces the form-derived email for
 * person matching and the snapshot (a club guest's own email, as the submit
 * path does).
 */
export type AmendmentAttendeeServerOptions = {
  personId?: string;
  email?: string | null;
  profileMetadata?: AmendmentProfileMetadata;
  /**
   * The name of the club roster person this kept attendee is linked to. When
   * set, and only then, the attendee may be renamed, and only to exactly
   * this name: a name corrected on the roster after submitting flows through
   * (the roster is the source of truth), while any other name change is
   * still refused. Staff amendments never set it, so their Substitute rule
   * is unchanged.
   */
  rosterName?: { firstName: string; lastName: string };
  /**
   * A renamed kept attendee keeps their Person row in step with the new name
   * (#650 groups). If the Person belongs only to this attendee it is renamed
   * in place; otherwise the attendee is pointed at a new Person with the new
   * name. A Person that anything else uses is never changed and identities
   * are never merged. Clubs leave this off: their roster owns the Person.
   */
  syncPersonName?: boolean;
};

export type AmendmentServerOptions = {
  attendees?: ReadonlyMap<string, AmendmentAttendeeServerOptions>;
  /**
   * Replaces the fingerprint of the amendment input for replay checks. A
   * caller that builds the amendment from its own request (the club director
   * path) fingerprints that request, so a retry is recognized even after the
   * registration has moved on, and a reused request ID with different content
   * is refused.
   */
  requestFingerprint?: string;
  /**
   * Registration answers the server owns outright, computed from the
   * registration's own form definition after its options are hydrated and
   * laid over whatever the caller sent, before anything is validated. The
   * club director path uses it to keep the club directory field locked to
   * the director's own club on amendment, as on submit (#482). Called with
   * the amendment's own transaction, so what it reads (the club's current
   * name) is the same snapshot the amendment is validated and written in.
   * Keys it changes are recorded as server-owned, not as the actor's edits.
   */
  ownedRegistrationResponses?: (
    definition: RegistrationFormDefinition,
    tx: Prisma.TransactionClient,
  ) => Promise<Record<string, unknown>>;
  /**
   * The form the registration is validated and priced against, given its own
   * hydrated form. A "Group" registration (#650) sees the club form without
   * the club and church questions, on amendment as it did on submit.
   */
  transformDefinition?: (definition: RegistrationFormDefinition) => RegistrationFormDefinition;
  /**
   * The event location the registration should be at (#413); `undefined`
   * leaves it where it is. The location (the new one on a switch, or the
   * current one when seats are added) is locked and its capacity counted in
   * the amendment's own transaction, with the registration's own seats left
   * out. A switch needs an active location with room; a registration with a
   * location can never be moved to none. Only the club director path sets it.
   */
  locationId?: string | null;
  /**
   * Extra writes the caller needs to commit or roll back together with the
   * amendment (the club path saves a typed-in age back to the roster, #639).
   * Runs once, in the committing transaction only, never for a preview.
   */
  inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
};

function allowedProfileMetadata(metadata: AmendmentProfileMetadata | undefined) {
  if (!metadata) return {};
  const allowed: Record<string, string | number | boolean | null> = {};
  if (typeof metadata.clubOrganizationId === "string") allowed.clubOrganizationId = metadata.clubOrganizationId;
  if (typeof metadata.clubRosterMemberId === "string") allowed.clubRosterMemberId = metadata.clubRosterMemberId;
  if (metadata.ageOnEventDate === null || (typeof metadata.ageOnEventDate === "number" && Number.isInteger(metadata.ageOnEventDate))) {
    allowed.ageOnEventDate = metadata.ageOnEventDate;
  }
  if (typeof metadata.temporary === "boolean") allowed.temporary = metadata.temporary;
  if (metadata.temporaryAttendeeType === "ADULT" || metadata.temporaryAttendeeType === "YOUTH" || metadata.temporaryAttendeeType === "UNDERAGE") {
    allowed.temporaryAttendeeType = metadata.temporaryAttendeeType;
  }
  if (typeof metadata.notPathfinder === "boolean") allowed.notPathfinder = metadata.notPathfinder;
  if (typeof metadata.clubGuestId === "string") allowed.clubGuestId = metadata.clubGuestId;
  if (metadata.teamRole === "MEMBER" || metadata.teamRole === "COACH") allowed.teamRole = metadata.teamRole;
  if (typeof metadata.groupAttendeeId === "string") allowed.groupAttendeeId = metadata.groupAttendeeId;
  return allowed;
}

export type RegistrationAmendmentErrorCode =
  | "REGISTRATION_NOT_FOUND"
  | "REGISTRATION_NOT_ACTIVE"
  | "PUBLIC_FORM_REQUIRED"
  | "REGISTRATION_CHANGED"
  | "INVALID_AMENDMENT"
  | "PROTECTED_FIELD_CHANGED"
  | "ATTENDEE_NOT_FOUND"
  | "ATTENDEE_IDENTITY_CHANGED"
  | "ATTENDEE_HAS_HISTORY"
  | "ATTENDEE_UNDER_HOLD"
  | "EVENT_CAPACITY_UNAVAILABLE"
  | "LOCATION_CAPACITY_UNAVAILABLE"
  | "LOCATION_HAS_CLASS_PICKS"
  | "PAYMENT_ADJUSTMENT_REQUIRED"
  | "QUOTE_CHANGED"
  | "IDEMPOTENCY_KEY_REUSED"
  | "AMENDMENT_CONFLICT";

/** A meal problem inside an amendment is a clear conflict (or "refund first"), never a 500. */
function mealErrorToAmendment(error: unknown) {
  if (!(error instanceof MealError)) return error;
  const refundFirst = error.code === "TOTAL_BELOW_PAID" || error.code === "TOTAL_BELOW_ZERO";
  return new RegistrationAmendmentError(refundFirst ? "PAYMENT_ADJUSTMENT_REQUIRED" : "AMENDMENT_CONFLICT", error.message);
}

export class RegistrationAmendmentError extends Error {
  constructor(
    public readonly code: RegistrationAmendmentErrorCode,
    message: string,
    public readonly issues: PublicRegistrationIssue[] = [],
    public readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "RegistrationAmendmentError";
  }
}

const amendmentRegistrationInclude = {
  // A club team's club (#2080): where a coach on several of its teams counts is settled after the amendment.
  clubRegistration: { select: { organizationId: true } },
  event: {
    select: {
      id: true,
      name: true,
      timezone: true,
      capacity: true,
      audience: true,
    },
  },
  accountHolderPerson: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      normalizedEmail: true,
      phone: true,
    },
  },
  publicFormSubmission: {
    include: {
      formVersion: {
        select: {
          id: true,
          versionNumber: true,
          definition: true,
          form: { select: { id: true, name: true, slug: true } },
        },
      },
    },
  },
  attendees: {
    orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }],
    include: {
      person: {
        select: {
          id: true,
          firstName: true,
          lastName: true,
          normalizedEmail: true,
          phone: true,
        },
      },
      checkIns: { select: { id: true } },
      substitutionOperations: { select: { id: true } },
      // Room assignment history and an expected-guest link keep the attendee (#200): NO ACTION keys.
      lodgingAssignments: { select: { id: true }, take: 1 },
      lodgingPlaceholderLinks: { select: { id: true }, take: 1 },
      attendeeTypeDefinition: { select: { id: true, code: true, label: true } },
    },
  },
  payments: {
    where: { status: "SUCCEEDED" as const },
    select: {
      amount: true,
      refunds: {
        where: { status: "SUCCEEDED" as const },
        select: { amount: true },
      },
    },
  },
  capacityReservations: {
    where: { releasedAt: null },
    orderBy: { createdAt: "asc" as const },
  },
  promoCodeRedemption: true,
  paymentChoiceOperations: {
    orderBy: { sequence: "desc" as const },
    take: 1,
    select: { choice: true, processingFeeCents: true, createdAt: true },
  },
  operations: {
    where: { type: "AMENDMENT" as const },
    orderBy: { createdAt: "desc" as const },
    take: 1,
    select: {
      id: true,
      afterSnapshot: true,
      createdAt: true,
    },
  },
} satisfies Prisma.RegistrationInclude;

type AmendmentRegistration = Prisma.RegistrationGetPayload<{
  include: typeof amendmentRegistrationInclude;
}>;

function recordFromJson(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function cents(value: { toString(): string } | number) {
  return Math.round(Number(value) * 100);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function hash(value: unknown) {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function storedPricingSnapshot(registration: AmendmentRegistration) {
  const latest = recordFromJson(registration.operations[0]?.afterSnapshot);
  const current = recordFromJson(latest.pricingSnapshot);
  return Object.keys(current).length > 0
    ? current
    : recordFromJson(registration.publicFormSubmission?.pricingSnapshot);
}

function protectedRegistrationFieldKeys(definition: RegistrationFormDefinition) {
  const keys = new Set<string>([
    "first_name",
    "last_name",
    "email",
    "phone",
    "promo_code",
  ]);
  if (definition.payment?.enabled) {
    keys.add(definition.payment.paymentMethodFieldKey);
  }
  for (const field of definition.sections.flatMap((section) => section.fields)) {
    if (
      field.scope === "REGISTRATION"
      && (
        field.key.startsWith("primary_contact_")
        || field.key.startsWith("contact_first_name")
        || field.key.startsWith("contact_last_name")
        || field.key === "contact_email"
      )
    ) {
      keys.add(field.key);
    }
  }
  return keys;
}

const protectedAttendeeIdentityKeys = new Set([
  "first_name",
  "last_name",
  "full_name",
  "name",
  "attendee_name",
  "guest_name",
]);

export function assertProtectedFieldsUnchanged(
  definition: RegistrationFormDefinition,
  priorRegistrationResponses: Record<string, unknown>,
  input: RegistrationAmendmentInput,
  currentAttendees: AmendmentRegistration["attendees"],
  serverOptions: AmendmentServerOptions,
) {
  for (const key of protectedRegistrationFieldKeys(definition)) {
    if (
      stableJson(priorRegistrationResponses[key])
      !== stableJson(input.responses[key])
    ) {
      throw new RegistrationAmendmentError(
        "PROTECTED_FIELD_CHANGED",
        key === "promo_code"
          ? "Promo codes cannot be changed through a registration amendment."
          : "Contact and payment destination fields use their dedicated registration actions and cannot be changed here.",
      );
    }
  }
  const currentById = new Map(currentAttendees.map((attendee) => [attendee.id, attendee]));
  for (const attendeeInput of input.attendees) {
    if (!attendeeInput.attendeeId) {
      // A person added in an amendment takes no promo code: codes are money, handled in Payments (#961).
      const newCode = attendeeInput.responses.promo_code;
      if (typeof newCode === "string" ? newCode.trim() !== "" : newCode !== undefined && newCode !== null) {
        throw new RegistrationAmendmentError(
          "PROTECTED_FIELD_CHANGED",
          "Promo codes cannot be changed through a registration amendment. Use Adjust amount owed in Payments.",
        );
      }
      continue;
    }
    const current = currentById.get(attendeeInput.attendeeId);
    if (!current) {
      throw new RegistrationAmendmentError(
        "ATTENDEE_NOT_FOUND",
        "One of the attendees changed or was removed. Refresh before reviewing this amendment.",
      );
    }
    const responses = recordFromJson(current.formResponses);
    // Per-person promo codes (#397) are money, handled in Payments.
    if (stableJson(responses.promo_code ?? null) !== stableJson(attendeeInput.responses.promo_code ?? null)) {
      throw new RegistrationAmendmentError(
        "PROTECTED_FIELD_CHANGED",
        "Promo codes cannot be changed through a registration amendment. Use Adjust amount owed in Payments.",
      );
    }
    // A roster-linked rename is checked against the roster name once the
    // answers are parsed (see `prepareAmendment`), not refused here.
    if (serverOptions.attendees?.get(attendeeInput.clientId)?.rosterName) continue;
    // The attendee's current name is accepted too: an earlier substitution may
    // have left the prior name in the answers, and this edit corrects it (WR26).
    const currentName: Record<string, string> = {
      first_name: current.person.firstName,
      last_name: current.person.lastName,
    };
    const fullName = formatPersonName(current.person);
    for (const key of protectedAttendeeIdentityKeys) {
      const submitted = attendeeInput.responses[key];
      const matchesCurrentName = typeof submitted === "string"
        && Object.hasOwn(responses, key)
        && submitted.trim().toLowerCase() === (currentName[key] ?? fullName).trim().toLowerCase();
      if (!matchesCurrentName && stableJson(responses[key]) !== stableJson(submitted)) {
        throw new RegistrationAmendmentError(
          "ATTENDEE_IDENTITY_CHANGED",
          `Use Substitute for a name change to ${formatPersonName(current.person)}. Choices and non-name details can be amended here.`,
          [],
          { attendeeId: current.id, attendeeName: formatPersonName(current.person) },
        );
      }
    }
  }
}

function choiceUsageFromReservations(
  definition: RegistrationFormDefinition,
  reservations: Array<{ fieldId: string; optionValue: string; rank: number | null }>,
) {
  const usage = summarizeChoiceUsage(definition, []);
  const fields = new Map(
    definition.sections
      .flatMap((section) => section.fields)
      .map((field) => [field.id, field]),
  );
  for (const reservation of reservations) {
    const field = fields.get(reservation.fieldId);
    const stats = field ? usage[field.key]?.[reservation.optionValue] : null;
    if (!stats) continue;
    stats.total += 1;
    if (reservation.rank === 0) stats.first += 1;
    if (reservation.rank === 1) stats.second += 1;
  }
  return usage;
}

function attendeeType(responses: Record<string, unknown>) {
  const value = String(responses.attendee_type ?? "").toLowerCase();
  if (value.includes("worker") || value.includes("volunteer")) return "WORKER";
  if (value.includes("child") || value.includes("teen") || value.includes("youth")) return "CHILD";
  return "ATTENDEE";
}

export function resolveAmendmentAttendeeType(
  definition: RegistrationFormDefinition,
  responses: Record<string, unknown>,
  configuredTypes: Array<{ id: string; code: string; label: string }>,
  current: { attendeeType: string; attendeeTypeDefinitionId?: string | null; attendeeTypeDefinition?: { id: string; code: string; label: string } | null } | null,
  audience: "GENERAL" | "CLUB" | null = null,
) {
  const selector = attendeeTypeSelector(definition);
  const selectedCode = selector && typeof responses[selector.key] === "string" ? responses[selector.key] : null;
  const selected = selectedCode ? configuredTypes.find((type) => type.code === selectedCode) : null;
  if (selector && current && current.attendeeTypeDefinition?.code === selectedCode) {
    return { attendeeType: current.attendeeType, attendeeTypeDefinitionId: current.attendeeTypeDefinitionId };
  }
  if (selector && selectedCode && !selected) {
    throw new RegistrationAmendmentError(
      "INVALID_AMENDMENT",
      "A deactivated attendee type can only be retained by the attendee who already has it.",
    );
  }
  if (selector && selected) return { attendeeType: selected.label, attendeeTypeDefinitionId: selected.id };
  // The amended answers hide the type question, so a type chosen under the earlier answers no longer applies.
  if (selector && !isFieldVisible(selector, responses)) return { attendeeType: attendeeType(responses), attendeeTypeDefinitionId: null };
  // No selector on a general event: the legacy `attendee_type` answer decides the type every time it is present, so an
  // amendment from "Adult" to "Teen" re-types the attendee. Exact match only; a blank, unknown or ambiguous answer clears the
  // type (fail closed). An attendee whose answer is absent keeps whatever type they have, wherever it came from.
  if (!selector && audience === "GENERAL" && LEGACY_ATTENDEE_TYPE_ANSWER_KEY in responses) {
    const legacy = matchLegacyAttendeeTypeAnswer(responses, configuredTypes);
    if (legacy) return { attendeeType: legacy.label, attendeeTypeDefinitionId: legacy.id };
    const answer = typeof responses[LEGACY_ATTENDEE_TYPE_ANSWER_KEY] === "string" ? responses[LEGACY_ATTENDEE_TYPE_ANSWER_KEY].trim().toLowerCase() : "";
    const held = current?.attendeeTypeDefinition;
    // An unchanged answer for a type that has since been deactivated keeps that type.
    if (held && answer && (held.label.trim().toLowerCase() === answer || held.code.trim().toLowerCase() === answer)) {
      return { attendeeType: current!.attendeeType, attendeeTypeDefinitionId: current!.attendeeTypeDefinitionId };
    }
    // The stored label is recomputed too: a stale "Adult" label would let the attendee-type backfill re-link a minor as an adult.
    return { attendeeType: attendeeType(responses), attendeeTypeDefinitionId: null };
  }
  return current
    ? { attendeeType: current.attendeeType, attendeeTypeDefinitionId: current.attendeeTypeDefinitionId }
    : { attendeeType: attendeeType(responses), attendeeTypeDefinitionId: null };
}

export function assertAmendmentAttendeeTypeSelections(
  definition: RegistrationFormDefinition,
  attendees: Array<{ attendeeId?: string | null; responses: Record<string, unknown> }>,
  configuredTypes: Array<{ code: string; isActive: boolean }>,
  currentAttendees: Array<{ id: string; attendeeTypeDefinition?: { code: string } | null }>,
) {
  const selectors = definition.sections.flatMap((section) => section.fields)
    .filter((field) => field.optionSource === "ATTENDEE_TYPES");
  const activeCodes = new Set(configuredTypes.filter((type) => type.isActive).map((type) => type.code));
  const currentById = new Map(currentAttendees.map((attendee) => [attendee.id, attendee]));
  for (const attendee of attendees) {
    const current = attendee.attendeeId ? currentById.get(attendee.attendeeId) : null;
    for (const selector of selectors) {
      const selectedValue = attendee.responses[selector.key];
      const selectedCode = typeof selectedValue === "string"
        ? selectedValue
        : null;
      if (selectedCode && !activeCodes.has(selectedCode) && current?.attendeeTypeDefinition?.code !== selectedCode) {
        throw new RegistrationAmendmentError(
          "INVALID_AMENDMENT",
          "A deactivated attendee type can only be retained by the attendee who already has it.",
        );
      }
    }
  }
}

function selectedCapacityChoices(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  attendees: Array<{ attendeeId: string; responses: Record<string, unknown> }>,
) {
  const selections: Array<{
    fieldId: string;
    fieldKey: string;
    optionValue: string;
    rank: number | null;
    participantKey: string;
    registrationAttendeeId: string | null;
  }> = [];
  for (const field of definition.sections.flatMap((section) => section.fields)) {
    if (!isChoiceFieldType(field.type) || getAvailabilityMode(field) === "NONE") continue;
    const participants = field.scope === "REGISTRATION"
      ? [{ attendeeId: null, participantKey: "registration", responses: registrationResponses }]
      : attendees.map((attendee) => ({
          attendeeId: attendee.attendeeId,
          participantKey: attendee.attendeeId,
          responses: { ...registrationResponses, ...attendee.responses },
        }));
    for (const participant of participants) {
      if (!isFieldVisible(field, participant.responses)) continue;
      const value = participant.responses[field.key];
      // "Not attending" (#893) is never a selection, so it takes no seat or interest row.
      const options = realChoiceValues(value);
      options.forEach((optionValue, rank) => selections.push({
        fieldId: field.id,
        fieldKey: field.key,
        optionValue,
        rank: field.type === "RANKED_CHOICE" ? rank : null,
        participantKey: participant.participantKey,
        registrationAttendeeId: participant.attendeeId,
      }));
    }
  }
  return selections;
}

type ChoiceSelectionRow = ReturnType<typeof selectedCapacityChoices>[number];

async function upsertChoiceSelections(
  tx: Prisma.TransactionClient,
  scope: { eventId: string; formId: string; formVersionId: string; registrationId: string },
  selections: ChoiceSelectionRow[],
) {
  for (const selection of selections) {
    await tx.registrationCapacityReservation.upsert({
      where: {
        registrationId_participantKey_fieldId_optionValue: {
          registrationId: scope.registrationId,
          participantKey: selection.participantKey,
          fieldId: selection.fieldId,
          optionValue: selection.optionValue,
        },
      },
      update: {
        registrationAttendeeId: selection.registrationAttendeeId,
        fieldKey: selection.fieldKey,
        rank: selection.rank,
        releasedAt: null,
      },
      create: { ...scope, ...selection },
    });
  }
}

/**
 * Re-syncs only the named attendees' selection rows for the named choice fields (#893): their old rows for those fields are
 * released, then the answers now stored are written. Other people's rows and other fields are left alone. "Not attending"
 * writes no row, so moving to it only releases. A waitlisted registration only releases, as a first submission on the
 * waitlist writes no rows (`writeSelections: false`).
 */
export async function syncAttendeeChoiceSelections(
  tx: Prisma.TransactionClient,
  input: {
    eventId: string;
    formId: string;
    formVersionId: string;
    registrationId: string;
    definition: RegistrationFormDefinition;
    registrationResponses: Record<string, unknown>;
    attendees: Array<{ attendeeId: string; responses: Record<string, unknown> }>;
    fieldKeys: string[];
    now: Date;
    writeSelections?: boolean;
  },
) {
  if (input.attendees.length === 0 || input.fieldKeys.length === 0) return;
  await tx.registrationCapacityReservation.updateMany({
    where: {
      registrationId: input.registrationId,
      registrationAttendeeId: { in: input.attendees.map((attendee) => attendee.attendeeId) },
      fieldKey: { in: input.fieldKeys },
      releasedAt: null,
    },
    data: { releasedAt: input.now },
  });
  if (input.writeSelections === false) return;
  const keys = new Set(input.fieldKeys);
  const selections = selectedCapacityChoices(input.definition, input.registrationResponses, input.attendees)
    .filter((selection) => selection.registrationAttendeeId !== null && keys.has(selection.fieldKey));
  await upsertChoiceSelections(tx, {
    eventId: input.eventId,
    formId: input.formId,
    formVersionId: input.formVersionId,
    registrationId: input.registrationId,
  }, selections);
}

export function applyStoredPromo(
  definition: RegistrationFormDefinition,
  registrationResponses: Record<string, unknown>,
  calculation: FormCalculation,
  redemption: AmendmentRegistration["promoCodeRedemption"],
  /**
   * Each attendee's type code after the amendment (index-matched to the calculation's attendees). Only used when the saved
   * code was restricted to attendee types (#102): the code then discounts only those attendees' lines.
   */
  attendeeTypeCodes?: ReadonlyArray<string | null>,
) {
  if (!redemption) return calculation;
  // An empty snapshot is the whole-subtotal behavior every earlier code has.
  const restrictedTo = redemption.attendeeTypeCodesSnapshot ?? [];
  const eligibleSubtotalCents = isAttendeeTypeRestricted(restrictedTo)
    ? restrictedEligibleSubtotalCents(calculation, restrictedTo, attendeeTypeCodes ?? [])
    : calculation.subtotalCents;
  const stored = storedPromoDiscount({
    discountType: redemption.discountTypeSnapshot,
    discountValue: redemption.discountValueSnapshot,
    maximumDiscountCents: redemption.maximumDiscountCentsSnapshot,
    minimumSubtotalCents: redemption.minimumSubtotalCentsSnapshot,
  }, eligibleSubtotalCents);
  if (stored.belowMinimum) {
    throw new RegistrationAmendmentError(
      "INVALID_AMENDMENT",
      "This change would make the registration ineligible for its saved promo code. Adjust the choices or handle the discount through Finance.",
    );
  }
  const evaluation: Extract<PromoCodeEvaluation, { valid: true }> = {
    valid: true,
    code: redemption.codeSnapshot,
    normalizedCode: redemption.codeSnapshot,
    eligibleSubtotalCents,
    discountAmountCents: stored.discountCents,
  };
  return applyPromoCodeToCalculation(
    definition,
    registrationResponses,
    calculation,
    evaluation,
  );
}

/**
 * The registration's priced calculation after an amendment: the form's own lines, the stored lodging line and the saved code.
 * A registration whose snapshot says its code covers lodging (`coversLodging`) puts the stored line among the lines first, then
 * applies the code to the whole subtotal. **Every other registration, with a code or without one, keeps the old math** (the
 * code decided on the form's own lines and the lodging line added after, undiscounted, with no second pass at credits), so an
 * answer change that is not about price never moves its total. Exported so the lodging screens' discount arithmetic can be
 * checked against it.
 */
export function priceAmendedRegistration(input: {
  definition: RegistrationFormDefinition;
  responses: Record<string, unknown>;
  calculation: FormCalculation;
  storedLine: FormCalculation["lineItems"][number] | null;
  redemption: AmendmentRegistration["promoCodeRedemption"];
  coversLodging: boolean;
  /**
   * The registration's snapshot is marked `cardFeeDeferred` (#1405): its stored total never held the online card fee,
   * so repricing from the answers must not add the form's card fee to it (a card answer would). A fee actually paid
   * is added back through `appliedCardSurchargeCents`, as ever. Absent or false for a registration submitted
   * earlier, whose total already holds the fee.
   */
  cardFeeDeferred?: boolean;
  /** Each attendee's type code after the amendment, for a saved code restricted to attendee types (#102). */
  attendeeTypeCodes?: ReadonlyArray<string | null>;
}) {
  const { definition, responses, calculation, storedLine, redemption, attendeeTypeCodes } = input;
  const priced = storedLine && !input.coversLodging
    ? addUndiscountedLine(definition, responses, applyStoredPromo(definition, responses, calculation, redemption, attendeeTypeCodes), storedLine)
    : applyStoredPromo(definition, responses, storedLine ? calculationWithLine(definition, responses, calculation, LODGING_LINE_KEY, storedLine) : calculation, redemption, attendeeTypeCodes);
  return input.cardFeeDeferred ? withoutDeferredCardFee(priced) : priced;
}

function sameName(
  attendee: NonNullable<PreparedPublicAttendee["identity"]>,
  current: AmendmentRegistration["attendees"][number],
) {
  return attendee.firstName.trim().toLowerCase() === current.person.firstName.trim().toLowerCase()
    && attendee.lastName.trim().toLowerCase() === current.person.lastName.trim().toLowerCase();
}

function samePersonName(
  left: { firstName: string; lastName: string },
  right: { firstName: string; lastName: string },
) {
  return left.firstName.trim().toLowerCase() === right.firstName.trim().toLowerCase()
    && left.lastName.trim().toLowerCase() === right.lastName.trim().toLowerCase();
}

/** Same whole name, however a full-name answer happens to split. */
function sameFullName(
  left: { firstName: string; lastName: string },
  right: { firstName: string; lastName: string },
) {
  const normalized = (name: { firstName: string; lastName: string }) => (
    formatPersonName(name).replace(/\s+/g, " ").toLowerCase()
  );
  return normalized(left) === normalized(right);
}

async function resolveNewAttendeePerson(
  tx: Prisma.TransactionClient,
  attendee: NonNullable<PreparedPublicAttendee["identity"]>,
  accountHolder: AmendmentRegistration["accountHolderPerson"],
  usedPersonIds: Set<string>,
) {
  if (
    !usedPersonIds.has(accountHolder.id)
    && samePersonName(attendee, accountHolder)
    && (!attendee.email || attendee.email === accountHolder.normalizedEmail)
  ) {
    usedPersonIds.add(accountHolder.id);
    return accountHolder;
  }
  if (attendee.email) {
    const existing = await tx.person.findUnique({
      where: { normalizedEmail: attendee.email },
    });
    if (existing && samePersonName(attendee, existing) && !usedPersonIds.has(existing.id)) {
      usedPersonIds.add(existing.id);
      return existing;
    }
  }
  const emailAvailable = attendee.email
    ? !await tx.person.findUnique({
        where: { normalizedEmail: attendee.email },
        select: { id: true },
      })
    : false;
  const created = await tx.person.create({
    data: {
      firstName: attendee.firstName,
      lastName: attendee.lastName,
      normalizedEmail: attendee.email && emailAvailable ? attendee.email : null,
      phone: attendee.phone || null,
    },
  });
  usedPersonIds.add(created.id);
  return created;
}

/**
 * Whether a Person is used by this one registration attendee and nothing else
 * (#650): not a contact or billing person, not on another registration, not
 * linked to an account, household, roster, Sterling Volunteers, transfer, honor
 * record, or anything else that holds a Person id. Anything that might hold the
 * person makes the answer no, so a shared identity is never edited.
 *
 * A legacy import update also asks about a registration's contact, with `ownRegistrationId`: holding that one
 * registration, being one of its attendees, and that registration's own import records do not count as other use.
 */
export async function personIsOnlyThisAttendee(
  tx: Prisma.TransactionClient,
  personId: string,
  attendeeId: string | null,
  options: { ownRegistrationId?: string } = {},
) {
  const person = await tx.person.findUnique({
    where: { id: personId },
    select: {
      _count: {
        select: {
          householdMembers: true,
          heldRegistrations: true,
          groupBillingRegistrations: true,
          groupContactOperations: true,
          registrationEvents: true,
          externalIdentities: true,
          notes: true,
          attendeeAccountLinks: true, exhibitorLeads: true, networkingProfiles: true,
          userLinks: true,
          matchCandidatesAsA: true,
          matchCandidatesAsB: true,
          clubRosterMemberships: true,
          memberHonorEntries: true,
          memberTransfers: true,
          clubOrderNeeds: true,
          memberClassCompletions: true,
          clubCertificates: true,
        },
      },
      backgroundCheckMatch: { select: { id: true } },
      driverVerification: { select: { id: true } },
      pendingMemberTransfer: { select: { id: true } },
    },
  });
  if (!person) return false;
  const { registrationEvents, heldRegistrations, ...others } = person._count;
  const ownRegistrationId = options.ownRegistrationId;
  if (heldRegistrations > 0) {
    if (!ownRegistrationId || heldRegistrations > 1) return false;
    const own = await tx.registration.findFirst({ where: { id: ownRegistrationId, accountHolderPersonId: personId }, select: { id: true } });
    if (!own) return false;
  }
  if (Object.values(others).some((count) => count > 0)) return false;
  if (person.backgroundCheckMatch || person.driverVerification || person.pendingMemberTransfer) return false;
  // The retired pre-#527 Sterling Volunteers table is hidden from the client.
  const [legacy] = await tx.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*)::bigint AS count FROM "BackgroundCheck_pre527" WHERE "personId" = ${personId}
  `;
  if (legacy && Number(legacy.count) > 0) return false;
  // Tables that hold a Person id with no foreign key: a rename must never orphan or redirect them.
  const [review] = await tx.$queryRaw<Array<{ count: bigint }>>`
    SELECT count(*)::bigint AS count FROM "BackgroundCheckReview" WHERE "candidatePersonIds"::jsonb @> to_jsonb(${personId}::text)
  `;
  if (review && Number(review.count) > 0) return false;
  const [rejected, remembered, imported] = await Promise.all([
    tx.backgroundCheckRejectedPairing.count({ where: { personId } }),
    tx.backgroundCheckRememberedMatch.count({ where: { personId } }),
    tx.importRecord.count({ where: { matchedPersonId: personId } }),
  ]);
  const ownImports = ownRegistrationId && imported > 0
    ? await tx.importRecord.count({ where: { matchedPersonId: personId, OR: [{ matchedRegistrationId: ownRegistrationId }, { committedEntityId: ownRegistrationId }] } })
    : 0;
  if (rejected > 0 || remembered > 0 || imported > ownImports) return false;
  if (registrationEvents > 1 || (registrationEvents !== 1 && !ownRegistrationId)) return false;
  if (await tx.networkingReport.count({ where: { reportedPersonId: personId } }) > 0) return false;
  if (registrationEvents === 0) return true;
  const holder = await tx.registrationAttendee.findFirst({ where: { personId }, select: { id: true, registrationId: true } });
  return attendeeId ? holder?.id === attendeeId : holder?.registrationId === ownRegistrationId;
}

/**
 * Keeps an attendee's Person row in step with a corrected name (#650): renamed
 * in place when only this attendee uses it, else a new Person with the new name
 * that the attendee is pointed at. Returns which happened, for audit counts.
 */
async function syncAttendeePersonName(
  tx: Prisma.TransactionClient,
  current: { id: string; personId: string; person: { firstName: string; lastName: string } },
  name: { firstName: string; lastName: string },
): Promise<{ personId: string; outcome: "UNCHANGED" | "UPDATED" | "REPLACED" }> {
  const firstName = name.firstName.trim();
  const lastName = name.lastName.trim();
  if (current.person.firstName === firstName && current.person.lastName === lastName) {
    return { personId: current.personId, outcome: "UNCHANGED" };
  }
  if (await personIsOnlyThisAttendee(tx, current.personId, current.id)) {
    await tx.person.update({ where: { id: current.personId }, data: { firstName, lastName } });
    return { personId: current.personId, outcome: "UPDATED" };
  }
  const created = await tx.person.create({ data: { firstName, lastName } });
  return { personId: created.id, outcome: "REPLACED" };
}

function paidCents(registration: AmendmentRegistration) {
  return registration.payments.reduce((total, payment) => (
    total
    + cents(payment.amount)
    - payment.refunds.reduce(
      (refundTotal, refund) => refundTotal + cents(refund.amount),
      0,
    )
  ), 0);
}

function amendmentSnapshot(
  registration: AmendmentRegistration,
  registrationResponses: Record<string, unknown>,
  pricingSnapshot: Record<string, unknown>,
) {
  return {
    registration: {
      id: registration.id,
      status: registration.status,
      confirmationCode: registration.confirmationCode,
      totalAmountCents: cents(registration.totalAmount),
      updatedAt: registration.updatedAt.toISOString(),
    },
    registrationResponses,
    attendees: registration.attendees.map((attendee) => ({
      id: attendee.id,
      personId: attendee.personId,
      position: attendee.position,
      attendeeType: attendee.attendeeType,
      profileSnapshot: attendee.profileSnapshot,
      formResponses: attendee.formResponses,
      checkInIds: attendee.checkIns.map((checkIn) => checkIn.id),
      substitutionOperationIds: attendee.substitutionOperations.map((operation) => operation.id),
    })),
    pricingSnapshot,
    activeCapacityReservations: registration.capacityReservations.map((reservation) => ({
      id: reservation.id,
      registrationAttendeeId: reservation.registrationAttendeeId,
      participantKey: reservation.participantKey,
      fieldId: reservation.fieldId,
      fieldKey: reservation.fieldKey,
      optionValue: reservation.optionValue,
      rank: reservation.rank,
    })),
  };
}

type PreparedAmendment = Awaited<ReturnType<typeof prepareAmendment>>;

function visibleResponses(
  definition: RegistrationFormDefinition,
  scope: "REGISTRATION" | "ATTENDEE",
  registrationResponses: Record<string, unknown>,
  responses: Record<string, unknown>,
) {
  const ignoredKeys = scope === "ATTENDEE"
    ? protectedAttendeeIdentityKeys
    : new Set<string>();
  return Object.fromEntries(
    definition.sections
      .flatMap((section) => section.fields)
      .filter((field) => (
        field.scope === scope
        && field.type !== "INFORMATION"
        && field.type !== "FILE"
        && !ignoredKeys.has(field.key)
        && isFieldVisible(field, { ...registrationResponses, ...responses })
        && Object.hasOwn(responses, field.key)
      ))
      .map((field) => [field.key, responses[field.key]]),
  );
}

function capacitySelections(
  selections: Array<{
    registrationAttendeeId: string | null;
    fieldId: string;
    optionValue: string;
    rank: number | null;
  }>,
) {
  return selections
    .map((selection) => ({
      attendeeId: selection.registrationAttendeeId,
      fieldId: selection.fieldId,
      optionValue: selection.optionValue,
      rank: selection.rank,
    }))
    .sort((left, right) => stableJson(left).localeCompare(stableJson(right)));
}

function hasMeaningfulAttendeeVisibleChange(
  prepared: PreparedAmendment,
  input: RegistrationAmendmentInput,
) {
  const currentRegistrationResponses = visibleResponses(
    prepared.definition,
    "REGISTRATION",
    prepared.currentRegistrationResponses,
    prepared.currentRegistrationResponses,
  );
  const nextRegistrationResponses = visibleResponses(
    prepared.definition,
    "REGISTRATION",
    prepared.prepared.registrationResponses,
    prepared.prepared.registrationResponses,
  );
  const currentAttendees = prepared.registration.attendees.map((attendee) => ({
    attendeeId: attendee.id,
    responses: visibleResponses(
      prepared.definition,
      "ATTENDEE",
      prepared.currentRegistrationResponses,
      recordFromJson(attendee.formResponses),
    ),
  }));
  const nextAttendees = prepared.prepared.attendees.map((attendee, index) => ({
    attendeeId: input.attendees[index]?.attendeeId ?? null,
    responses: visibleResponses(
      prepared.definition,
      "ATTENDEE",
      prepared.prepared.registrationResponses,
      attendee.responses,
    ),
  }));
  const nextCapacitySelections = selectedCapacityChoices(
    prepared.definition,
    prepared.prepared.registrationResponses,
    prepared.prepared.attendees.map((attendee, index) => ({
      attendeeId: input.attendees[index]?.attendeeId ?? `new-attendee:${index}`,
      responses: attendee.responses,
    })),
  );

  return stableJson({
    registrationResponses: currentRegistrationResponses,
    attendees: currentAttendees,
    capacitySelections: capacitySelections(prepared.registration.capacityReservations),
    totalCents: cents(prepared.registration.totalAmount),
  }) !== stableJson({
    registrationResponses: nextRegistrationResponses,
    attendees: nextAttendees,
    capacitySelections: capacitySelections(nextCapacitySelections),
    totalCents: prepared.finalTotalCents,
  });
}

async function loadRegistration(
  tx: Prisma.TransactionClient,
  eventId: string,
  registrationId: string,
) {
  return tx.registration.findFirst({
    where: { id: registrationId, eventId },
    include: amendmentRegistrationInclude,
  });
}

async function prepareAmendment(
  tx: Prisma.TransactionClient,
  eventId: string,
  registrationId: string,
  input: RegistrationAmendmentInput,
  serverOptions: AmendmentServerOptions = {},
  lockLocation = false,
) {
  const registration = await loadRegistration(tx, eventId, registrationId);
  if (!registration) {
    throw new RegistrationAmendmentError(
      "REGISTRATION_NOT_FOUND",
      "The registration could not be found for this event.",
    );
  }
  if (registration.status !== "SUBMITTED" && registration.status !== "CONFIRMED") {
    throw new RegistrationAmendmentError(
      "REGISTRATION_NOT_ACTIVE",
      "Only an active submitted or confirmed registration can be amended.",
    );
  }
  if (!registration.publicFormSubmission) {
    throw new RegistrationAmendmentError(
      "PUBLIC_FORM_REQUIRED",
      "This registration was not created through a published form. Use the existing staff attendee controls instead.",
    );
  }
  if (registration.updatedAt.toISOString() !== input.expectedUpdatedAt) {
    throw new RegistrationAmendmentError(
      "REGISTRATION_CHANGED",
      "This registration changed after you opened it. Refresh and review the latest record before continuing.",
    );
  }

  const configuredTypes = await tx.eventAttendeeType.findMany({
    where: { eventId },
    orderBy: [{ sortOrder: "asc" }, { label: "asc" }],
  });
  const currentRegistrationResponses = storedRegistrationResponses(registration);
  // Attendee types and the live club/church directory (#482), read through
  // this transaction. The registration's own current club or church stays a
  // valid choice even if it has left the directory since, so an unchanged
  // historical answer keeps validating (like a deactivated attendee type below).
  const hydratedDefinition = await hydrateFormOptions(
    registrationFormDefinitionSchema.parse(registration.publicFormSubmission.formVersion.definition),
    {
      attendeeTypes: configuredTypes.filter((type) => type.isActive),
      client: tx,
      retainedResponses: currentRegistrationResponses,
    },
  );
  const definition = serverOptions.transformDefinition ? serverOptions.transformDefinition(hydratedDefinition) : hydratedDefinition;
  // Answers the server set itself (e.g. the club renamed in the directory
  // since this registration was submitted), kept apart from the actor's own
  // changes in the audit record.
  const serverOwnedChangedKeys: string[] = [];
  if (serverOptions.ownedRegistrationResponses) {
    const owned = await serverOptions.ownedRegistrationResponses(definition, tx);
    for (const [key, value] of Object.entries(owned)) {
      if (!sameAnswer(value, currentRegistrationResponses[key])) serverOwnedChangedKeys.push(key);
    }
    input = {
      ...input,
      responses: { ...input.responses, ...owned },
    };
  }
  // A joint team's partner club can't be the team's own club (#963), for staff and directors alike. The own club is the
  // director's directory club above, or what the registration already holds.
  const partnerProblem = partnerClubProblem(definition, { ...currentRegistrationResponses, ...input.responses });
  if (partnerProblem) throw new RegistrationAmendmentError("INVALID_AMENDMENT", partnerProblem.message, [partnerClubIssue(partnerProblem)]);
  // Acknowledgments (#150) are given only through their evidence path: an amendment keeps each answer as stored and
  // gives a new attendee none, so a stored `true` always has its evidence beside it.
  const held = holdAcknowledgmentAnswers(definition, input, {
    registration: currentRegistrationResponses,
    attendee: (attendeeId) => {
      const row = registration.attendees.find((candidate) => candidate.id === attendeeId);
      return row ? recordFromJson(row.formResponses) : null;
    },
  });
  // Typed signatures (#1265) are held the same way: staff cannot sign for someone.
  const heldSignatures = holdSignatureAnswers(definition, held.input, {
    registration: currentRegistrationResponses,
    attendee: (attendeeId) => {
      const row = registration.attendees.find((candidate) => candidate.id === attendeeId);
      return row ? recordFromJson(row.formResponses) : null;
    },
  });
  input = heldSignatures.input;
  const acknowledgmentKeys = [...held.keys, ...heldSignatures.keys];
  // #1050: a team registered on an older form version asks the role (`attendee_type`); once the current published form
  // dropped that question, nobody can answer it for a person added now. That person gets the answer that maps to a
  // team member ("Pathfinder"); the age rule (`teamRoleFor`) still makes anyone over the age limit a coach. People already
  // on the registration keep their stored answers, and a registration on the current version is untouched.
  const roleField = definition.sections.flatMap((section) => section.fields).find((field) => (
    field.key === ROLE_FIELD_KEY && field.optionSource !== "ATTENDEE_TYPES" && field.options.includes(MEMBER_ROLE_ANSWER)
  ));
  // Only on an event with team rules (PBE): another club form that drops its roster role (Honors Weekend) keeps asking.
  const teamEvent = roleField && input.attendees.some((attendee) => !attendee.attendeeId)
    ? await tx.eventTeamSettings.findUnique({ where: { eventId: registration.eventId }, select: { eventId: true } })
    : null;
  if (teamEvent) {
    const currentVersion = await tx.registrationFormVersion.findFirst({
      where: { formId: registration.publicFormSubmission.formVersion.form.id, status: "PUBLISHED" },
      select: { definition: true },
    });
    const currentDefinition = currentVersion ? registrationFormDefinitionSchema.safeParse(currentVersion.definition) : null;
    if (currentDefinition?.success && !formAsksRole(currentDefinition.data)) {
      input = {
        ...input,
        attendees: input.attendees.map((attendee) => (
          attendee.attendeeId || typeof attendee.responses[ROLE_FIELD_KEY] === "string" && attendee.responses[ROLE_FIELD_KEY].trim() !== ""
            ? attendee
            : { ...attendee, responses: { ...attendee.responses, [ROLE_FIELD_KEY]: MEMBER_ROLE_ANSWER } }
        )),
      };
    }
  }
  assertAmendmentAttendeeTypeSelections(
    definition,
    input.attendees,
    configuredTypes,
    registration.attendees,
  );
  for (const field of definition.sections.flatMap((section) => section.fields)) {
    if (field.optionSource !== "ATTENDEE_TYPES") continue;
    for (const current of registration.attendees) {
      const code = current.attendeeTypeDefinition?.code;
      if (!code || field.options.includes(code)) continue;
      field.options.push(code);
      field.optionLabels = { ...(field.optionLabels ?? {}), [code]: current.attendeeType };
    }
  }
  assertProtectedFieldsUnchanged(
    definition,
    currentRegistrationResponses,
    input,
    registration.attendees,
    serverOptions,
  );

  const currentById = new Map(
    registration.attendees.map((attendee) => [attendee.id, attendee]),
  );
  const seminarKeys = definition.sections
    .flatMap((section) => section.fields)
    .filter(isSeminarPreferenceField)
    .map((field) => field.key);
  const seminarPreferencesChanged = input.attendees.some((attendee) => {
    if (!attendee.attendeeId) return false;
    const current = currentById.get(attendee.attendeeId);
    if (!current) return false;
    const currentResponses = recordFromJson(current.formResponses);
    return seminarKeys.some((key) => (
      stableJson(currentResponses[key]) !== stableJson(attendee.responses[key])
    ));
  });
  if (seminarPreferencesChanged && !input.reason.trim()) {
    throw new RegistrationAmendmentError(
      "INVALID_AMENDMENT",
      "Enter a reason for a staff seminar preference override.",
    );
  }
  const retainedIds = new Set(
    input.attendees.flatMap((attendee) => attendee.attendeeId ? [attendee.attendeeId] : []),
  );
  for (const attendeeId of retainedIds) {
    if (!currentById.has(attendeeId)) {
      throw new RegistrationAmendmentError(
        "ATTENDEE_NOT_FOUND",
        "One of the attendees changed or was removed. Refresh before reviewing this amendment.",
      );
    }
  }
  const removedAttendees = registration.attendees.filter((attendee) => !retainedIds.has(attendee.id));
  const blockedRemoval = removedAttendees.find((attendee) => (
    attendee.checkIns.length > 0 || attendee.substitutionOperations.length > 0
    || attendee.lodgingAssignments.length > 0 || attendee.lodgingPlaceholderLinks.length > 0
  ));
  if (blockedRemoval) {
    throw new RegistrationAmendmentError(
      "ATTENDEE_HAS_HISTORY",
      `${formatPersonName(blockedRemoval.person)} cannot be removed because check-in, substitution or room assignment history is attached. Cancel the registration instead if they are not coming.`,
      [],
      {
        attendeeId: blockedRemoval.id,
        attendeeName: formatPersonName(blockedRemoval.person),
      },
    );
  }
  // A retention or legal hold on the person (or the event) keeps their health answers: they cannot be removed until it is lifted.
  const heldRemovals = await attendeesUnderRetentionHold(tx, {
    eventId,
    attendees: removedAttendees.map((attendee) => ({ id: attendee.id, personId: attendee.personId })),
  });
  if (heldRemovals.length > 0) {
    const held = removedAttendees.find((attendee) => attendee.id === heldRemovals[0]!.id)!;
    throw new RegistrationAmendmentError("ATTENDEE_UNDER_HOLD", RETENTION_HOLD_REMOVAL_MESSAGE, [], {
      attendeeId: held.id,
      attendeeName: formatPersonName(held.person),
      heldCount: heldRemovals.length,
      registrationId,
    });
  }

  const otherReservations = await tx.registrationCapacityReservation.findMany({
    where: {
      formId: registration.publicFormSubmission.formVersion.form.id,
      registrationId: { not: registration.id },
      releasedAt: null,
    },
    select: { fieldId: true, optionValue: true, rank: true },
  });
  const pricingSnapshot = storedPricingSnapshot(registration);
  const pricingDate = typeof pricingSnapshot.pricingDate === "string"
    ? pricingSnapshot.pricingDate
    : registration.publicFormSubmission.createdAt.toISOString().slice(0, 10);
  const pricingInstant = new Date(`${pricingDate}T18:00:00.000Z`);
  // Older registrations (imported, or on an earlier form version) may hold
  // answers this form doesn't configure; unchanged ones are carried through
  // untouched instead of failing validation (WR26).
  const configuredKeys = new Set(definition.sections.flatMap((section) => section.fields).map((field) => field.key));
  const storedAttendeeAnswers = input.attendees.map((attendee) => {
    const current = attendee.attendeeId ? currentById.get(attendee.attendeeId) : undefined;
    return current ? recordFromJson(current.formResponses) : null;
  });
  const registrationAnswers = splitUnconfiguredAnswers(configuredKeys, input.responses, currentRegistrationResponses);
  const attendeeAnswers = input.attendees.map((attendee, index) => (
    splitUnconfiguredAnswers(configuredKeys, attendee.responses, storedAttendeeAnswers[index] ?? {})
  ));
  const publicInput: PublicRegistrationInput = {
    versionId: registration.publicFormSubmission.formVersionId,
    idempotencyKey: input.clientRequestId,
    responses: registrationAnswers.answers,
    attendees: input.attendees.map((attendee, index) => ({
      clientId: attendee.clientId,
      responses: attendeeAnswers[index].answers,
    })),
    website: "",
  };
  // A coach whose seat and charge are on another team of the club (#2080) keeps that on this save: their row stays unpriced
  // and holds no seat. A coach added here who already counts on another seated team of the club joins the same way, so the
  // quote, the saved price lines and the seat counts leave them out.
  const unpricedAttendeeIndexes = new Set<number>();
  input.attendees.forEach((attendee, index) => {
    const current = attendee.attendeeId ? currentById.get(attendee.attendeeId) : undefined;
    if (current && current.countsForEvent === false) unpricedAttendeeIndexes.add(index);
  });
  const uncountedNewClientIds = new Set<string>();
  const clubTeamOrganizationId = registration.clubRegistration?.organizationId;
  if (clubTeamOrganizationId) {
    const newCoaches = input.attendees.flatMap((attendee) => {
      const options = attendee.attendeeId ? undefined : serverOptions.attendees?.get(attendee.clientId);
      return options?.personId && options.profileMetadata?.teamRole === "COACH" ? [{ clientId: attendee.clientId, personId: options.personId }] : [];
    });
    if (newCoaches.length > 0) {
      const countedElsewhere = await coachesCountedElsewhere(tx, {
        eventId,
        organizationId: clubTeamOrganizationId,
        personIds: newCoaches.map((coach) => coach.personId),
        excludeRegistrationId: registration.id,
      });
      for (const coach of newCoaches) if (countedElsewhere.has(coach.personId)) uncountedNewClientIds.add(coach.clientId);
      input.attendees.forEach((attendee, index) => {
        if (uncountedNewClientIds.has(attendee.clientId)) unpricedAttendeeIndexes.add(index);
      });
    }
  }
  const prepareOptions = {
    timeZone: registration.event.timezone,
    now: pricingInstant,
    unpricedAttendeeIndexes,
    usage: choiceUsageFromReservations(definition, otherReservations),
    // A staff seminar override (with its reason) may clear someone's picks,
    // e.g. a Teen in the Teen program (WR26), even though the question is required.
    optionalFieldKeys: [...(seminarPreferencesChanged ? seminarKeys : []), ...acknowledgmentKeys],
  };
  const validated = preparePublicRegistration(definition, publicInput, prepareOptions);
  // The same check on the stored answers, so only issues the registration
  // already had can be excused below.
  const configuredOnly = (answers: Record<string, unknown>) => Object.fromEntries(
    Object.entries(answers).filter(([key]) => configuredKeys.has(key)),
  );
  const baseline = preparePublicRegistration(definition, {
    ...publicInput,
    responses: configuredOnly(currentRegistrationResponses),
    attendees: input.attendees.map((attendee, index) => ({
      clientId: attendee.clientId,
      responses: storedAttendeeAnswers[index] ? configuredOnly(storedAttendeeAnswers[index]) : attendeeAnswers[index].answers,
    })),
  }, prepareOptions);
  // Answers nobody changed aren't re-checked against today's rules, e.g. a
  // Teen with no seminar ranks when staff only fix a shirt size (WR26).
  const changedIssues = issuesOnChangedAnswers(
    validated.issues,
    baseline.issues,
    input.responses,
    currentRegistrationResponses,
    input.attendees.map((attendee, index) => ({ submitted: attendee.responses, stored: storedAttendeeAnswers[index] })),
  );
  if (changedIssues.length > 0) {
    throw new RegistrationAmendmentError(
      "INVALID_AMENDMENT",
      "Review the highlighted registration and attendee fields.",
      changedIssues,
    );
  }
  const prepared = {
    ...validated,
    issues: changedIssues,
    isValid: true,
    registrationResponses: { ...registrationAnswers.preserved, ...validated.registrationResponses },
    attendees: validated.attendees.map((attendee, index) => ({
      ...attendee,
      responses: { ...attendeeAnswers[index]?.preserved, ...attendee.responses },
    })),
  };

  let rosterRenamedCount = 0;
  prepared.attendees.forEach((attendee, index) => {
    const inputAttendee = input.attendees[index];
    if (!inputAttendee?.attendeeId || !attendee.identity) return;
    const current = currentById.get(inputAttendee.attendeeId);
    const rosterName = serverOptions.attendees?.get(inputAttendee.clientId)?.rosterName;
    if (current && rosterName) {
      if (!sameFullName(attendee.identity, rosterName)) {
        throw new RegistrationAmendmentError(
          "ATTENDEE_IDENTITY_CHANGED",
          `Use Substitute for a name change to ${formatPersonName(current.person)}.`,
          [],
          { attendeeId: current.id, attendeeName: formatPersonName(current.person) },
        );
      }
      const snapshot = recordFromJson(current.profileSnapshot);
      if (!sameFullName(attendee.identity, {
        firstName: typeof snapshot.firstName === "string" ? snapshot.firstName : "",
        lastName: typeof snapshot.lastName === "string" ? snapshot.lastName : "",
      })) {
        rosterRenamedCount += 1;
      }
      return;
    }
    if (current && !sameName(attendee.identity, current)) {
      throw new RegistrationAmendmentError(
        "ATTENDEE_IDENTITY_CHANGED",
        `Use Substitute for a name change to ${formatPersonName(current.person)}.`,
        [],
        { attendeeId: current.id, attendeeName: formatPersonName(current.person) },
      );
    }
  });

  const occupiedElsewhere = await tx.registrationAttendee.count({
    where: {
      eventId,
      registrationId: { not: registration.id },
      registration: { status: { in: ["SUBMITTED", "CONFIRMED"] } },
      countsForEvent: true,
    },
  });
  // Seats this registration takes: everyone but a coach counted with another team (#2080).
  const seatsRequested = prepared.attendees.length - unpricedAttendeeIndexes.size;
  if (
    registration.event.capacity !== null
    && occupiedElsewhere + seatsRequested > registration.event.capacity
  ) {
    const available = Math.max(registration.event.capacity - occupiedElsewhere, 0);
    throw new RegistrationAmendmentError(
      "EVENT_CAPACITY_UNAVAILABLE",
      `Only ${available} attendee spot${available === 1 ? "" : "s"} are available for this registration.`,
    );
  }

  // The registration's location (#413): its capacity is counted like the event
  // capacity above, under the location's row lock when this is the commit.
  const locationChanged = serverOptions.locationId !== undefined && serverOptions.locationId !== registration.locationId;
  if (locationChanged && !serverOptions.locationId) {
    throw new EventLocationError("LOCATION_REQUIRED", "A registration at a location can't be moved to no location.");
  }
  const targetLocationId = serverOptions.locationId === undefined ? registration.locationId : serverOptions.locationId;
  if (locationChanged) {
    // Honors class picks belong to the site they are at; nothing is removed silently (#589).
    const blocked = await locationChangeBlock(tx, registration.id, registration.locationId);
    if (blocked) throw new RegistrationAmendmentError("LOCATION_HAS_CLASS_PICKS", blocked);
  }
  try {
    await checkLocationSeats(tx, {
      eventId,
      locationId: targetLocationId,
      requestedSeats: seatsRequested,
      requirePick: locationChanged,
      excludeRegistrationId: registration.id,
      lock: lockLocation,
    });
  } catch (error) {
    if (error instanceof EventLocationError && error.code === "LOCATION_FULL") {
      throw new RegistrationAmendmentError("LOCATION_CAPACITY_UNAVAILABLE", error.message);
    }
    throw error;
  }

  // The lodging line (#199) is priced when the registration is submitted, not from the form's fields, so an amendment of
  // the form's answers carries the stored line through unchanged instead of silently dropping it from the total.
  const storedLodgingLine = Array.isArray(pricingSnapshot.lineItems)
    ? pricingSnapshot.lineItems.map(recordFromJson).find((line) => line.key === LODGING_LINE_KEY && typeof line.amountCents === "number") ?? null
    : null;
  // The stored line is one of the registration's lines before the stored promo code is applied (#803), exactly as at
  // submission: a registration-level code discounts the whole subtotal, lodging included, and its minimum is checked against
  // it. The processing fee follows the final subtotal.
  //
  // A registration submitted before promo codes covered lodging (its snapshot has no `promoCoversLodging`) keeps the old
  // math: the code was decided on the form's own lines and the lodging line joined afterwards, undiscounted, so an unrelated
  // answer change never lowers its total.
  // The attendee types the amended registration will have (#102), only needed when the saved code is restricted to some.
  const promoAttendeeTypeCodes = isAttendeeTypeRestricted(registration.promoCodeRedemption?.attendeeTypeCodesSnapshot)
    ? prepared.attendees.map((attendee, index) => {
        const attendeeId = input.attendees[index]?.attendeeId;
        const current = attendeeId ? currentById.get(attendeeId) ?? null : null;
        const resolved = resolveAmendmentAttendeeType(
          definition,
          { ...prepared.registrationResponses, ...attendee.responses },
          configuredTypes.filter((type) => type.isActive),
          current,
          registration.event.audience ?? null,
        );
        return configuredTypes.find((type) => type.id === resolved.attendeeTypeDefinitionId)?.code ?? null;
      })
    : undefined;
  const pricedCalculation = priceAmendedRegistration({
    definition,
    responses: prepared.registrationResponses,
    calculation: prepared.calculation,
    storedLine: storedLodgingLine as unknown as FormCalculation["lineItems"][number] | null,
    redemption: registration.promoCodeRedemption,
    coversLodging: pricingSnapshot.promoCoversLodging === true,
    cardFeeDeferred: isCardFeeDeferred(pricingSnapshot),
    attendeeTypeCodes: promoAttendeeTypeCodes,
  });
  const netPaidCents = paidCents(registration);
  // Staff adjustments (#396) stay on top of whatever the new answers cost.
  const adjustmentsCents = await adjustmentTotalCents(tx, registration.id);
  // Card fees already added to the total by earlier card payments (a card deposit, a pay-later balance settled by
  // card) are not in the form's calculation; they stay on top of it like adjustments do.
  const appliedFeesCents = await appliedCardSurchargeCents(tx, registration.id);
  // Meal credit (#210) for the attendees being removed: the cancellation posts it as MEAL lines, so the total is checked,
  // quoted, fingerprinted and written once with it in.
  const mealCreditCents = await plannedAttendeeMealCredit(tx, {
    registrationId: registration.id,
    attendeeIds: removedAttendees.map((attendee) => attendee.id),
    registrationStatus: registration.status,
  });
  // A promoted registration's chosen card fee stays in the total once a payment has been taken on it.
  const latestChoice = registration.paymentChoiceOperations?.[0];
  const latestAmendment = registration.operations[0];
  const choiceCardFeeCents = netPaidCents > 0 && !pricedCalculation.processingFeeCents
    ? carriedChoiceCardFeeCents(pricingSnapshot)
      || (latestChoice?.choice === "CARD" && (!latestAmendment || latestChoice.createdAt > latestAmendment.createdAt)
        ? latestChoice.processingFeeCents
        : 0)
    : 0;
  const newTotalCents = Math.max(pricedCalculation.totalCents + choiceCardFeeCents + adjustmentsCents + appliedFeesCents + mealCreditCents, 0);
  if (newTotalCents < netPaidCents) {
    throw new RegistrationAmendmentError(
      "PAYMENT_ADJUSTMENT_REQUIRED",
      "This change would lower the registration total below the amount already paid. Record the required refund or adjustment in Payments before completing this amendment.",
      [],
      {
        paidCents: netPaidCents,
        proposedTotalCents: newTotalCents,
      },
    );
  }
  const names = prepared.attendees.map((attendee) => (
    attendee.identity
      ? formatPersonName(attendee.identity)
      : "Attendee"
  ));
  const nextPricingSnapshot = {
    ...pricingSnapshot,
    // Set each time: the previous amendment's figure never carries over by itself.
    ...(choiceCardFeeCents > 0 || "choiceCardFeeCents" in pricingSnapshot ? { choiceCardFeeCents } : {}),
    lineItems: pricedCalculation.lineItems,
    preDiscountSubtotalCents:
      "preDiscountSubtotalCents" in pricedCalculation
        ? pricedCalculation.preDiscountSubtotalCents
        : pricedCalculation.subtotalCents,
    discountAmountCents:
      "discountAmountCents" in pricedCalculation
        ? pricedCalculation.discountAmountCents
        : 0,
    promoCode:
      "promoCode" in pricedCalculation
        ? pricedCalculation.promoCode
        : null,
    subtotalCents: pricedCalculation.subtotalCents,
    processingFeeCents: pricedCalculation.processingFeeCents,
    totalCents: pricedCalculation.totalCents,
    attendeeCount: prepared.attendees.length,
    attendeeNames: names,
    amendedAt: new Date().toISOString(),
  };
  const quoteFingerprint = hash({
    eventId,
    registrationId,
    expectedUpdatedAt: input.expectedUpdatedAt,
    responses: prepared.registrationResponses,
    attendees: input.attendees.map((attendee, index) => ({
      attendeeId: attendee.attendeeId,
      responses: prepared.attendees[index]?.responses ?? {},
    })),
    totalCents: newTotalCents,
    activeReservationIds: registration.capacityReservations.map((reservation) => reservation.id).sort(),
  });

  return {
    registration,
    definition,
    prepared,
    pricedCalculation,
    promoAttendeeTypeCodes,
    currentRegistrationResponses,
    pricingSnapshot,
    nextPricingSnapshot,
    removedAttendees,
    uncountedNewClientIds,
    quoteFingerprint,
    paidCents: netPaidCents,
    adjustmentsCents,
    mealCreditCents,
    finalTotalCents: newTotalCents,
    addedAttendeeCount: input.attendees.filter((attendee) => !attendee.attendeeId).length,
    seminarPreferencesChanged,
    configuredTypes,
    eventAudience: registration.event.audience ?? null,
    rosterRenamedCount,
    serverOwnedChangedKeys: serverOwnedChangedKeys.sort(),
    locationChange: locationChanged
      ? { from: registration.locationId, to: targetLocationId }
      : null,
  };
}

function amendmentPreview(prepared: PreparedAmendment) {
  const previousTotalCents = cents(prepared.registration.totalAmount);
  const totalCents = prepared.finalTotalCents;
  return {
    quoteFingerprint: prepared.quoteFingerprint,
    previousTotalCents,
    totalCents,
    deltaCents: totalCents - previousTotalCents,
    paidCents: prepared.paidCents,
    balanceCents: Math.max(totalCents - prepared.paidCents, 0),
    previousAttendeeCount: prepared.registration.attendees.length,
    attendeeCount: prepared.prepared.attendees.length,
    addedAttendeeCount: prepared.addedAttendeeCount,
    removedAttendeeCount: prepared.removedAttendees.length,
    // The meal credit for removed people is its own line, so the itemised quote adds up to the total (#210).
    lineItems: prepared.mealCreditCents < 0
      ? [...prepared.pricedCalculation.lineItems, { key: "meal_credit_removed", label: "Meals cancelled for removed people", amountCents: prepared.mealCreditCents }]
      : prepared.pricedCalculation.lineItems,
    pricingDate: prepared.prepared.pricingDate,
  };
}

/**
 * The registration-scope answers an amendment must echo back unchanged to
 * pass `assertProtectedFieldsUnchanged`, and the `updatedAt` an amendment's
 * `expectedUpdatedAt` must match. Same precedence `prepareAmendment` uses
 * internally (the latest amendment's snapshot, falling back to the original
 * submission): a caller that only ever amends attendees, never registration
 * fields, can read this once and pass it straight through. Returns null when
 * the registration can't be amended at all (not found, wrong event, or
 * never submitted through a published form).
 */
export async function currentRegistrationAnswers(eventId: string, registrationId: string) {
  const registration = await getPrisma().registration.findFirst({
    where: { id: registrationId, eventId },
    select: {
      updatedAt: true,
      publicFormSubmission: { select: { responses: true } },
      operations: {
        where: { type: "AMENDMENT" },
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { afterSnapshot: true },
      },
    },
  });
  if (!registration || !registration.publicFormSubmission) return null;
  const latest = recordFromJson(registration.operations[0]?.afterSnapshot);
  const current = recordFromJson(latest.registrationResponses);
  return {
    updatedAt: registration.updatedAt.toISOString(),
    responses: Object.keys(current).length > 0
      ? current
      : recordFromJson(registration.publicFormSubmission.responses),
  };
}

export async function previewRegistrationAmendment(
  eventId: string,
  registrationId: string,
  input: RegistrationAmendmentInput,
  serverOptions: AmendmentServerOptions = {},
) {
  return getPrisma().$transaction(async (tx) => (
    amendmentPreview(await prepareAmendment(tx, eventId, registrationId, input, serverOptions))
  ));
}

/** The refused removal is recorded after the transaction rolled back (ids and a count only, never a name or an answer). */
async function auditRefusedHeldRemoval(
  eventId: string,
  registrationId: string,
  actor: AmendmentActor,
  clientRequestId: string,
  error: RegistrationAmendmentError,
) {
  try {
    await writeAuditLog({
      eventId,
      actorUserId: amendmentActorUserId(actor) ?? undefined,
      action: "REGISTRATION_REMOVAL_REFUSED_HOLD",
      entityType: "Registration",
      entityId: registrationId,
      correlationId: clientRequestId,
      summary: "Refused to remove a person from a registration because a retention hold covers them.",
      metadata: {
        attendeeId: typeof error.details.attendeeId === "string" ? error.details.attendeeId : null,
        heldCount: typeof error.details.heldCount === "number" ? error.details.heldCount : 1,
        actorKind: actor.kind,
      },
    });
  } catch {
    // The refusal still stands if the note cannot be written.
  }
}

const maxRetryAttempts = 6;

function retryable(error: unknown) {
  return isSerializationFailure(error)
    || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002");
}

async function amendRegistrationInner(
  eventId: string,
  registrationId: string,
  input: RegistrationAmendmentInput,
  actor: AmendmentActor,
  now = new Date(),
  serverOptions: AmendmentServerOptions = {},
) {
  const requestFingerprint = serverOptions.requestFingerprint ?? registrationOperationFingerprint({
    eventId,
    registrationId,
    operation: "AMENDMENT",
    payload: {
      expectedUpdatedAt: input.expectedUpdatedAt,
      reason: input.reason,
      responses: input.responses,
      attendees: input.attendees,
    },
  });
  // Read before any transaction opens (#1016): a read inside one would need a second pool connection.
  const notifyApprovers = await isNotificationEnabled("TEAM_APPROVAL_REQUESTED");
  const prisma = getPrisma();
  for (let attempt = 0; attempt < maxRetryAttempts; attempt += 1) {
    try {
      const permissionMessageIds: string[] = [];
      // The registrant's update notice, queued held while its PDF is made after the commit (#1082); and whether this
      // transaction only replayed an earlier request (nothing new to announce).
      const heldMessageIds: string[] = [];
      let meaningfulChange = false;
      let replayedRequest = false;
      const amended = await prisma.$transaction(async (tx) => {
        heldMessageIds.length = 0;
        meaningfulChange = false;
        replayedRequest = false;
        // The hold-table share lock comes before everything, even the lodging lock: a hold committed while this runs is then
        // either seen by the removal check or waits for this commit (#2140). Share locks do not block each other.
        await lockRetentionHoldsForRemoval(tx);
        // The registration's lodging lock is the next statement, before any read, so an amendment and a staff lodging edit take
        // their locks in one order: lodging lock, then units, then the redemption row FOR UPDATE (#813).
        await lockRegistrationLodging(tx, registrationId);
        const existing = await tx.registrationOperation.findUnique({
          where: {
            eventId_clientRequestId: {
              eventId,
              clientRequestId: input.clientRequestId,
            },
          },
          select: {
            registrationId: true,
            type: true,
            requestFingerprint: true,
            responseSnapshot: true,
          },
        });
        if (existing) {
          if (
            existing.registrationId !== registrationId
            || existing.type !== "AMENDMENT"
            || existing.requestFingerprint !== requestFingerprint
          ) {
            throw new RegistrationAmendmentError(
              "IDEMPOTENCY_KEY_REUSED",
              "That amendment request ID was already used for different changes. Start a new review.",
            );
          }
          replayedRequest = true;
          return existing.responseSnapshot as unknown as {
            registration: NonNullable<Awaited<ReturnType<typeof getRegistrationByIdWithClient>>>;
            amendment: ReturnType<typeof amendmentPreview> & {
              id: string;
              createdAt: string;
            };
            pendingMessageIds: string[];
          };
        }

        const prepared = await prepareAmendment(tx, eventId, registrationId, input, serverOptions, true);
        if (input.quoteFingerprint !== prepared.quoteFingerprint) {
          throw new RegistrationAmendmentError(
            "QUOTE_CHANGED",
            "Availability or pricing changed after the review. Review the refreshed amendment quote before confirming.",
            [],
            { preview: amendmentPreview(prepared) },
          );
        }
        const beforeSnapshot = amendmentSnapshot(
          prepared.registration,
          prepared.currentRegistrationResponses,
          prepared.pricingSnapshot,
        );
        const currentById = new Map(
          prepared.registration.attendees.map((attendee) => [attendee.id, attendee]),
        );
        const usedPersonIds = new Set(
          prepared.registration.attendees.map((attendee) => attendee.personId),
        );
        const committedAttendees: Array<{
          attendeeId: string;
          responses: Record<string, unknown>;
        }> = [];
        const addedAttendeeIds: string[] = [];
        // Counts only, for the audit: people whose Person row took a corrected name (#650).
        const personNameSync = { updated: 0, replaced: 0 };

        await tx.registrationCapacityReservation.updateMany({
          where: { registrationId, releasedAt: null },
          data: { releasedAt: now },
        });
        // Meals (#210): a removed attendee's active meal selections are cancelled and credited at the price charged, before the
        // attendee row goes. The credit posts to the registration as MEAL lines, so the final total below carries it.
        if (prepared.removedAttendees.length > 0) {
          try {
            await cancelMealSelectionsForAttendees(tx, {
              eventId,
              registrationId,
              attendeeIds: prepared.removedAttendees.map((attendee) => attendee.id),
              actorUserId: actor.kind === "STAFF" || actor.kind === "STAFF_ACTING_DIRECTOR" ? actor.id : null,
              expectedCreditCents: prepared.mealCreditCents,
            });
          } catch (error) {
            throw mealErrorToAmendment(error);
          }
          // Removing an attendee deletes their class picks with them (the key cascades): the instructor's change log
          // records each leave first, in this transaction (#1098). Only rows are written.
          await recordAttendeeClassChanges(tx, prepared.removedAttendees.map((attendee) => attendee.id), "LEFT", now);
          // Their group memberships (#89) end here too; the rows stay as history.
          await endMembershipsForRemovedAttendees(
            tx,
            prepared.removedAttendees.map((attendee) => attendee.id),
            actor.kind === "STAFF" || actor.kind === "STAFF_ACTING_DIRECTOR" ? actor.id : null,
            now,
          );
          try {
            await tx.registrationAttendee.deleteMany({
              where: {
                registrationId,
                id: { in: prepared.removedAttendees.map((attendee) => attendee.id) },
              },
            });
          } catch (error) {
            // A room assignment (or check-in) was recorded for the attendee after the guard read them: history is kept.
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
              throw new RegistrationAmendmentError(
                "ATTENDEE_HAS_HISTORY",
                "An attendee cannot be removed once they have room assignment, check-in or substitution history. Cancel the registration instead if they are not coming.",
              );
            }
            throw error;
          }
        }

        for (const [position, attendee] of prepared.prepared.attendees.entries()) {
          const inputAttendee: AmendmentInputAttendee = input.attendees[position]!;
          if (!attendee.identity) {
            throw new RegistrationAmendmentError(
              "INVALID_AMENDMENT",
              `Attendee ${position + 1} needs a valid name.`,
            );
          }
          const attendeeOptions = serverOptions.attendees?.get(inputAttendee.clientId);
          const profileMetadata = allowedProfileMetadata(attendeeOptions?.profileMetadata);
          const identity = attendeeOptions && "email" in attendeeOptions
            ? { ...attendee.identity, email: attendeeOptions.email ?? attendee.identity.email }
            : attendee.identity;
          if (inputAttendee.attendeeId) {
            const current = currentById.get(inputAttendee.attendeeId);
            if (!current) {
              throw new RegistrationAmendmentError(
                "ATTENDEE_NOT_FOUND",
                "One of the attendees changed before the amendment committed.",
              );
            }
            const personSync = attendeeOptions?.syncPersonName
              ? await syncAttendeePersonName(tx, current, identity)
              : null;
            if (personSync?.outcome === "UPDATED") personNameSync.updated += 1;
            if (personSync?.outcome === "REPLACED") personNameSync.replaced += 1;
            await tx.registrationAttendee.update({
              where: { id: current.id },
              data: {
                position,
                ...(personSync?.outcome === "REPLACED" ? { personId: personSync.personId } : {}),
                ...resolveAmendmentAttendeeType(
                  prepared.definition,
                  { ...prepared.prepared.registrationResponses, ...attendee.responses },
                  prepared.configuredTypes.filter((type) => type.isActive),
                  current,
                  prepared.eventAudience,
                ),
                profileSnapshot: {
                  ...recordFromJson(current.profileSnapshot),
                  // Server-only markers go first, so identity always wins.
                  ...profileMetadata,
                  firstName: identity.firstName,
                  lastName: identity.lastName,
                  email: identity.email,
                  phone: identity.phone || null,
                },
                formResponses: attendee.responses as Prisma.InputJsonValue,
              },
            });
            committedAttendees.push({
              attendeeId: current.id,
              responses: attendee.responses,
            });
          } else {
            // A known person (a club roster member) is linked directly, the
            // same as the club submit path; otherwise match by name/email.
            const person = attendeeOptions?.personId
              ? { id: attendeeOptions.personId }
              : await resolveNewAttendeePerson(
                  tx,
                  identity,
                  prepared.registration.accountHolderPerson,
                  usedPersonIds,
                );
            usedPersonIds.add(person.id);
            const created = await tx.registrationAttendee.create({
              data: {
                eventId,
                registrationId,
                personId: person.id,
                // A coach already counted on another team of the club holds no seat or charge here (#2080).
                ...(prepared.uncountedNewClientIds.has(inputAttendee.clientId) ? { countsForEvent: false } : {}),
                ...resolveAmendmentAttendeeType(
                  prepared.definition,
                  { ...prepared.prepared.registrationResponses, ...attendee.responses },
                  prepared.configuredTypes.filter((type) => type.isActive),
                  null,
                  prepared.eventAudience,
                ),
                position,
                profileSnapshot: {
                  // Server-only markers go first, so identity always wins.
                  ...profileMetadata,
                  firstName: identity.firstName,
                  lastName: identity.lastName,
                  email: identity.email,
                  phone: identity.phone || null,
                  source: "PUBLIC_REGISTRATION_AMENDMENT",
                  formVersionId: prepared.registration.publicFormSubmission!.formVersionId,
                },
                formResponses: attendee.responses as Prisma.InputJsonValue,
              },
            });
            committedAttendees.push({
              attendeeId: created.id,
              responses: attendee.responses,
            });
            addedAttendeeIds.push(created.id);
          }
        }

        const selections = selectedCapacityChoices(
          prepared.definition,
          prepared.prepared.registrationResponses,
          committedAttendees,
        );
        await upsertChoiceSelections(tx, {
          eventId,
          formId: prepared.registration.publicFormSubmission!.formVersion.form.id,
          formVersionId: prepared.registration.publicFormSubmission!.formVersionId,
          registrationId,
        }, selections);

        // Meal tickets (#210): the form re-priced them above, so the meal selections follow the answers (history and
        // ledger entries only; the registration total is already the amended one).
        try {
          await syncFormMealSelections(tx, {
            eventId,
            registrationId,
            formVersionId: prepared.registration.publicFormSubmission!.formVersionId,
            responses: prepared.prepared.registrationResponses,
            lineItems: prepared.nextPricingSnapshot.lineItems,
            previousResponses: prepared.currentRegistrationResponses,
            actorUserId: actor.kind === "STAFF" || actor.kind === "STAFF_ACTING_DIRECTOR" ? actor.id : null,
          });
        } catch (error) {
          throw mealErrorToAmendment(error);
        }

        if (serverOptions.inTransaction) await serverOptions.inTransaction(tx);
        // A team's registration keeps its event's team rules however it is changed, by a director or by staff (#809).
        // Only staff can confirm that a name match is a different person; the ids are the rows just written, in input order.
        const differentPeople = actor.kind === "STAFF"
          ? new Set(input.attendees.flatMap((entry, index) => (entry.differentPerson ? committedAttendees[index]?.attendeeId ?? [] : [])))
          : undefined;
        permissionMessageIds.push(...(await enforceTeamRegistrationRules(tx, registrationId, {
            notifyApprovers,
            // Staff only can confirm a name match as a different person; everyone else's flag is ignored.
            ...(actor.kind === "STAFF" ? { differentPersonAttendeeIds: differentPeople } : {}),
            ...(actor.kind === "STAFF" || actor.kind === "STAFF_ACTING_DIRECTOR" ? { actorUserId: actor.id } : {}),
            ...(actor.kind === "CLUB_DIRECTOR" ? { actorAccountId: actor.attendeeAccountId } : {}),
            // Settled below, once this registration's amended total is written (#2080).
            reconcileSharedCoaches: false,
          })).queuedMessageIds);
        // Meal lines posted earlier in this transaction have already moved the total and written their own ledger
        // entries, so the amendment's entry below starts from the total as it is now.
        const storedBefore = await tx.registration.findUnique({ where: { id: registrationId }, select: { totalAmount: true } });
        const ledgerPreviousCents = storedBefore?.totalAmount === undefined ? cents(prepared.registration.totalAmount) : cents(storedBefore.totalAmount);
        await tx.registration.update({
          where: { id: registrationId },
          data: {
            totalAmount: prepared.finalTotalCents / 100,
            ...(prepared.locationChange ? { locationId: prepared.locationChange.to } : {}),
          },
        });
        // A coach on several teams of the club counts and pays once (#2080): a coach added here who already counts on another
        // team stays uncounted and uncharged; one removed here from the team that held their seat is charged on their next team.
        const sharedCoachTeam = prepared.registration.clubRegistration;
        if (sharedCoachTeam) {
          await reconcileSharedCoachSeats(tx, {
            eventId,
            organizationId: sharedCoachTeam.organizationId,
            // A row added here gives way to a seat the coach already holds on another team.
            incoming: { attendeeIds: addedAttendeeIds },
            // Priced on the answers this save writes: its operation row is written further down.
            registrationAnswers: { registrationId, responses: prepared.prepared.registrationResponses, pricingDate: prepared.prepared.pricingDate },
            ...(actor.kind === "STAFF" || actor.kind === "STAFF_ACTING_DIRECTOR" ? { actorUserId: actor.id } : {}),
            ...(actor.kind === "CLUB_DIRECTOR" ? { actorAccountId: actor.attendeeAccountId } : {}),
          });
        }
        // Seats this change opened at the registration's old location go to
        // that location's waitlist (#599): people removed, or a club moved to
        // another location. Inside this transaction, under the location locks,
        // so a race can't overfill; the notices go out after commit.
        const freedSeatsAtLocation = prepared.registration.locationId
          && ["SUBMITTED", "CONFIRMED"].includes(prepared.registration.status)
          && (prepared.prepared.attendees.length < prepared.registration.attendees.length || prepared.locationChange)
          ? await promoteWaitlistAfterSeatsFreed(tx, {
              eventId,
              actorUserId: amendmentActorUserId(actor),
              trigger: {
                locationId: prepared.registration.locationId,
                reason: `Automatically promoted after seats opened at the location when ${prepared.registration.confirmationCode} was amended.`,
              },
              now,
              correlationId: input.clientRequestId,
              repeat: true,
            })
          : null;
        if (prepared.registration.promoCodeRedemption) {
          const discountAmountCents = typeof (
            prepared.pricedCalculation as FormCalculation & {
              discountAmountCents?: number;
            }
          ).discountAmountCents === "number"
            ? (
                prepared.pricedCalculation as FormCalculation & {
                  discountAmountCents: number;
                }
              ).discountAmountCents
            : 0;
          await tx.promoCodeRedemption.update({
            where: { registrationId },
            data: {
              eligibleSubtotalCents: isAttendeeTypeRestricted(prepared.registration.promoCodeRedemption.attendeeTypeCodesSnapshot)
                ? restrictedEligibleSubtotalCents(
                  prepared.pricedCalculation,
                  prepared.registration.promoCodeRedemption.attendeeTypeCodesSnapshot,
                  prepared.promoAttendeeTypeCodes ?? [],
                )
                : prepared.pricedCalculation.subtotalCents + discountAmountCents,
              discountAmountCents,
            },
          });
          // A church-sponsored code's lodging share is recomputed against the new discount, so the church can never end up
          // past the code's cap or minimum because the discount moved underneath it (#813).
          await recomputeChurchShare(tx, {
            eventId,
            registrationId,
            sourceKey: `amendment:${input.clientRequestId}`,
            actorUserId: amendmentActorUserId(actor),
            pricing: { ...prepared.nextPricingSnapshot } as Record<string, unknown>,
          });
        }

        const amendmentId = randomUUID();
        const afterReload = await loadRegistration(tx, eventId, registrationId);
        if (!afterReload) {
          throw new RegistrationAmendmentError(
            "AMENDMENT_CONFLICT",
            "The amended registration could not be reloaded safely.",
          );
        }
        const afterSnapshot = amendmentSnapshot(
          afterReload,
          prepared.prepared.registrationResponses,
          {
            ...prepared.nextPricingSnapshot,
            amendedAt: now.toISOString(),
          },
        );
        const serializedBeforeOperation = await getRegistrationByIdWithClient(
          tx,
          eventId,
          registrationId,
        );
        if (!serializedBeforeOperation) {
          throw new RegistrationAmendmentError(
            "AMENDMENT_CONFLICT",
            "The amended registration could not be serialized safely.",
          );
        }
        const registrationRecord = {
          ...serializedBeforeOperation,
          publicSubmission: serializedBeforeOperation.publicSubmission
            ? {
                ...serializedBeforeOperation.publicSubmission,
                responses: prepared.prepared.registrationResponses,
                pricingSnapshot: {
                  ...prepared.nextPricingSnapshot,
                  amendedAt: now.toISOString(),
                },
                amendedAt: now.toISOString(),
                amendmentOperationId: amendmentId,
              }
            : null,
        };
        const response = {
          registration: registrationRecord,
          amendment: {
            id: amendmentId,
            createdAt: now.toISOString(),
            ...amendmentPreview(prepared),
          },
          pendingMessageIds: [...(freedSeatsAtLocation?.pendingMessageIds ?? [])],
        };
        meaningfulChange = hasMeaningfulAttendeeVisibleChange(prepared, input);
        if (meaningfulChange) {
          const queued = await enqueueRegistrationUpdatedMessage(tx, {
            eventId,
            registrationId,
            correlationId: input.clientRequestId,
            transitionKey: `registration-amendment:${amendmentId}`,
            // Held until the PDF is attached after the commit (#1082).
            holdUntil: registrationPdfHoldUntil(),
            // The operation holding the new pricing is created after this notice is queued.
            pricingSnapshot: { ...prepared.nextPricingSnapshot, attendeeNames: undefined },
            changeCategory: prepared.seminarPreferencesChanged
              ? "SEMINAR_PREFERENCES"
              : "REGISTRATION_DETAILS",
            seminarPreferences: prepared.seminarPreferencesChanged
              ? prepared.prepared.attendees.map((attendee) => ({
                  attendeeName: attendee.identity
                    ? formatPersonName(attendee.identity)
                    : "Attendee",
                  fields: prepared.definition.sections
                    .flatMap((section) => section.fields)
                    .filter(isSeminarPreferenceField)
                    .map((field) => {
                      const value = attendee.responses[field.key];
                      return {
                        label: field.label,
                        notAttending: isNotAttendingAnswer(value),
                        choices: Array.isArray(value)
                          ? value.flatMap((label) => (
                              typeof label === "string" && field.options.includes(label)
                                ? [field.optionLabels?.[label] ?? label]
                                : []
                            ))
                          : [],
                      };
                    }),
                }))
              : undefined,
          });
          response.pendingMessageIds = [...response.pendingMessageIds, ...queued.pendingMessageIds];
          heldMessageIds.push(...queued.pendingMessageIds);
        }
        await tx.registrationOperation.create({
          data: {
            id: amendmentId,
            eventId,
            registrationId,
            type: "AMENDMENT",
            clientRequestId: input.clientRequestId,
            requestFingerprint,
            actorUserId: amendmentActorUserId(actor),
            actorAttendeeAccountId: actor.kind === "CLUB_DIRECTOR" ? actor.attendeeAccountId : null,
            actorPersonId: actor.kind === "GROUP_CONTACT" ? actor.personId : null,
            actorNameSnapshot: actor.displayName,
            beforeSnapshot: beforeSnapshot as Prisma.InputJsonValue,
            afterSnapshot: afterSnapshot as Prisma.InputJsonValue,
            responseSnapshot: response as unknown as Prisma.InputJsonValue,
            createdAt: now,
          },
        });
        // Shadow ledger (#117): the change in total as one entry keyed to this operation, in the same transaction as the
        // new stored total (which stays authoritative). An amendment that leaves the total alone writes nothing.
        await appendAmendmentDelta(tx, {
          eventId,
          registrationId,
          operationId: amendmentId,
          previousTotalCents: ledgerPreviousCents,
          finalTotalCents: prepared.finalTotalCents,
          // A change already carried by meal lines still gets a zero entry, so the backfill never adds it again.
          recordZero: ledgerPreviousCents !== cents(prepared.registration.totalAmount),
          actor: amendmentLedgerActor(actor),
          // The free-text reason stays on the operation: a ledger row can never be erased, so it keeps no free text.
          reason: null,
          currency: prepared.definition.payment?.currency ?? "USD",
          pricingSnapshot: {
            previousTotalCents: cents(prepared.registration.totalAmount),
            totalCents: prepared.finalTotalCents,
            pricing: moneyOnlyPricingSnapshot(prepared.nextPricingSnapshot),
            adjustmentsCents: prepared.adjustmentsCents,
            mealCreditCents: prepared.mealCreditCents,
          },
        });
        await tx.auditLog.create({
          data: {
            eventId,
            // A director actor has no staff `User` row for this FK, so it
            // stays null here (same pattern as attendee self-service
            // answer updates); the director's attendee account id is
            // recorded structurally on the operation above and, redundantly
            // for audit queries that only scan AuditLog, in metadata below.
            // Never their name or birth date.
            actorUserId: amendmentActorUserId(actor),
            action: "REGISTRATION_AMENDED",
            entityType: "RegistrationOperation",
            entityId: amendmentId,
            correlationId: input.clientRequestId,
            summary: `Amended registration ${prepared.registration.confirmationCode}: ${prepared.registration.attendees.length} to ${prepared.prepared.attendees.length} attendees and ${cents(prepared.registration.totalAmount) / 100} to ${prepared.finalTotalCents / 100}.${prepared.serverOwnedChangedKeys.length > 0 ? ` Also updated by the system, not the ${amendmentActorNoun(actor)}: ${prepared.serverOwnedChangedKeys.join(", ")} (to match the live directory).` : ""}`,
            metadata: {
              operationId: amendmentId,
              clientRequestId: input.clientRequestId,
              reason: input.reason,
              actorKind: actor.kind,
              actorAttendeeAccountId: actor.kind === "CLUB_DIRECTOR" ? actor.attendeeAccountId : null,
              ...(actor.kind === "GROUP_CONTACT" ? { actorPersonId: actor.personId } : {}),
              ...(actor.kind === "STAFF_ACTING_DIRECTOR" ? { actAsId: actor.actAsId } : {}),
              priorTotalCents: cents(prepared.registration.totalAmount),
              resultingTotalCents: prepared.finalTotalCents,
              priorAttendeeCount: prepared.registration.attendees.length,
              resultingAttendeeCount: prepared.prepared.attendees.length,
              addedAttendeeCount: input.attendees.filter((attendee) => !attendee.attendeeId).length,
              removedAttendeeCount: prepared.removedAttendees.length,
              pricingDate: prepared.prepared.pricingDate,
              originalSubmissionPreserved: true,
              seminarPreferenceOverride: prepared.seminarPreferencesChanged,
              // How many kept people took a corrected club roster name (a
              // count only; names stay out of audit metadata).
              rosterNameUpdatedCount: prepared.rosterRenamedCount,
              // Counts only: Person rows renamed in place, or replaced because something else used them (#650).
              personRenamedCount: personNameSync.updated,
              personReplacedCount: personNameSync.replaced,
              // Registration answers the server set (the locked club, when
              // renamed in the directory since), not the actor's edits (#482).
              serverOwnedChangedFields: prepared.serverOwnedChangedKeys,
              // Ids only: a club moved between locations of the event (#413).
              ...(prepared.locationChange
                ? { locationChangedFrom: prepared.locationChange.from, locationChangedTo: prepared.locationChange.to }
                : {}),
            },
          },
        });
        return response;
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        // The registration's location row lock may be waited on for up to 5s (#413).
        timeout: locationTransactionTimeoutMs,
      });
      // The registration PDF (#1082), after the commit and never failing it: the next version marked Updated, attached to
      // the held update notice, and the staff copy re-sent. Nothing for a replay of an earlier request.
      if (!replayedRequest) {
        await finishRegistrationChange({
          eventId,
          registrationId,
          changeKey: `amendment:${amended.amendment.id}`,
          correlationId: input.clientRequestId,
          meaningful: meaningfulChange,
          heldMessageIds,
        });
      }
      // #527: a new or renamed attendee on the Sterling Volunteers list is
      // matched after commit; best effort, never fails the amendment.
      await refreshBackgroundCheckMatchesForRegistrations([registrationId]);
      // The request to the Area Coordinator, if this change flagged someone, goes out once the change is committed (#809).
      await deliverPermissionMessages(permissionMessageIds);
      return amended;
    } catch (error) {
      if (error instanceof RegistrationAmendmentError && error.code === "ATTENDEE_UNDER_HOLD") {
        await auditRefusedHeldRemoval(eventId, registrationId, actor, input.clientRequestId, error);
      }
      if (!retryable(error)) throw error;
      if (attempt < maxRetryAttempts - 1) await pauseBeforeRetry(attempt);
    }
  }
  throw new RegistrationAmendmentError(
    "AMENDMENT_CONFLICT",
    "Another action changed this registration at the same time. Refresh, review, and try again.",
  );
}

export const amendRegistration: typeof amendRegistrationInner = (...args) => withClassChangeKick(() => amendRegistrationInner(...args));
