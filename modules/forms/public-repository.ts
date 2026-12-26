import { enforceTeamRegistrationRules } from "@/modules/club-teams/registration-guard";
import { isNotificationEnabled } from "@/modules/notifications/settings";
import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { Prisma, RegistrationFormStatus } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { listEnabledUploadFieldKeys } from "@/modules/form-uploads/registrant";
import { depositOptionSelected } from "@/modules/payments/deposit-domain";
import { getSquareConfiguration } from "@/modules/payments/square-config-domain";
import { definitionWithoutCardOption, onlineCardPaymentPossible, onlinePaymentOptionValues, withoutDeferredCardFee } from "@/modules/payments/online-card-fee";
import { refreshBackgroundCheckMatchesForRegistrations } from "@/modules/background-checks/refresh-after-write";
import { isLockTimeoutError, isSerializationFailure, pauseBeforeRetry } from "@/lib/prisma-errors";
import { admitToLocation } from "@/modules/event-locations/admission";
import { locationWaitlistPlace, recordLocationWaitlistChange } from "@/modules/event-locations/waitlist";
import { locationTransactionTimeoutMs } from "@/modules/event-locations/errors";
import { effectiveLocationDates } from "@/modules/event-locations/domain";
import { attachRegistrationPdfAfterCommit } from "@/modules/registration-pdf/after-commit";
import { finishFormNotificationsAfterSubmit } from "@/modules/registration-form-notifications/after-commit";
import { CLUB_CONDITION_KEY } from "@/modules/registration-form-notifications/constants";
import { existingConditionClubIds, queueFormNotificationsForSubmission } from "@/modules/registration-form-notifications/queue";
import {
  enqueuePublicRegistrationMessages,
  processQueuedMessageIdsAfterCommit,
} from "@/modules/communications/messaging-repository";
import { enqueueWaitlistJoinedMessage } from "@/modules/communications/transactional-messages";
import { CLUB_KIND_NOT_OFFERED_MESSAGE, clubMayStartRegistration } from "@/modules/club-registrations/event-gate";
import {
  calculationWithLine,
  getAttendeeRosterConfig,
  getAvailabilityMode,
  isChoiceFieldType,
  isFieldVisible,
  registrationFormDefinitionSchema,
  summarizeChoiceUsage,
  type ChoiceUsage,
  type FormCalculation,
  type RegistrationFormDefinition,
  realChoiceValues,
} from "@/modules/forms/definition";
import {
  calendarDateInTimeZone,
  preparePublicRegistration,
  type PreparedPublicAttendee,
  type PublicContactIdentity,
  type PublicRegistrationInput,
  type PublicRegistrationIssue,
} from "@/modules/forms/public-domain";
import {
  activeRegistrationStatuses,
  evaluateEventRegistrationAdmission,
  evaluateEventRegistrationPhase,
  hasEventEnded,
  registrationClosedMessage,
  decideEventCapacity,
  remainingEventCapacity,
  type CapacityDecision,
  type EventRegistrationPhase,
} from "@/modules/events/lifecycle";
import { effectiveLifecycleState } from "@/modules/events/lifecycle-state";
import { issueRegistrationAccessToken } from "@/modules/public-access/repository";
import { logError } from "@/lib/logger";
import { groupFormDefinition } from "@/modules/group-registrations/domain";
import { isChurchBilledBillingMode, perPersonPrice, type PerPersonPrice } from "@/modules/club-registrations/per-person-price";
import {
  applyAttendeePromoCodes,
  applyPromoCodeToCalculation,
  attendeePromoCodeField,
  promoCodeField,
  type AttendeePromoDiscount,
} from "@/modules/promo-codes/domain";
import {
  claimPromoCode,
  evaluateAttendeePromoCodes,
  PromoCodeOperationError,
  PublicPromoCodeError,
  recordPromoCodeRedemption,
  type ClaimedPromoCode,
} from "@/modules/promo-codes/repository";
import { attendeeTypeSelector } from "@/modules/attendee-types/form-options";
import { pricingAttendeeTypeCode } from "@/modules/attendee-types/pricing-type-code";
import { matchLegacyAttendeeTypeAnswer } from "@/modules/attendee-types/legacy-answer";
import { hydrateFormOptions } from "@/modules/forms/form-options-repository";
import { recordRegistrationDeclarations } from "@/modules/guardian-authority/repository";
import { AcknowledgmentError, loadAcknowledgmentDisplayContent, recordSubmissionAcknowledgments } from "@/modules/acknowledgments/repository";
import { acknowledgmentFields, normalizePaperLocation, planAcknowledgments } from "@/modules/acknowledgments/domain";
import { signatureFields } from "@/modules/signatures/fields";
import { recordSubmissionSignatures } from "@/modules/signatures/repository";
import type { AcknowledgmentDisplay } from "@/modules/acknowledgments/domain";
import { hashOpaqueToken, hashUserAgent } from "@/modules/access/tokens";
import { draftExcludedKeys } from "@/modules/forms/public-draft";
import { LodgingError } from "@/modules/lodging/errors";
import { lodgingTransactionTimeoutMs } from "@/modules/lodging/service";
import { getPublicMerchandiseOffer, getRegistrationMerchandiseSummary, recordRegistrationMerchandiseOrder } from "@/modules/merchandise/registration-orders";
import { merchandiseIssueMessage, RegistrationMerchandiseError } from "@/modules/merchandise/registration-order-domain";
import type { PublicMerchandiseOffer, RegistrationMerchandiseSummary } from "@/modules/merchandise/registration-order-schema";
import { getPublicLodgingOffer, planRegistrationLodging, recordRegistrationLodging, type LodgingPlan, type PublicLodgingOffer } from "@/modules/lodging/registration-form";
import { syncFormMealSelections } from "@/modules/meals/selection-repository";
import { eventStartDate, planPublicResponsibleAdults } from "@/modules/guardian-authority/domain";
import { teamNameTakenMessage } from "@/modules/club-teams/domain";
import { appendSubmissionCharge } from "@/modules/ledger/entries";
import { moneyOnlyPricingSnapshot } from "@/modules/ledger/domain";
import { formatPersonName } from "@/lib/person-name";

export type PublicRegistrationErrorCode =
  | "FORM_NOT_FOUND"
  | "FORM_VERSION_CHANGED"
  | "INVALID_SUBMISSION"
  | "CAPACITY_REACHED"
  | "EVENT_FULL"
  | "REGISTRATION_NOT_OPEN"
  | "REGISTRATION_CLOSED"
  | "IDEMPOTENCY_CONFLICT"
  | "SUBMISSION_CONFLICT"
  | "CLUB_REGISTRATION_UNAVAILABLE"
  | "CLUB_ALREADY_REGISTERED"
  | "CLUB_TEAM_NAME_TAKEN"
  | "CLUB_ATTENDEES_INVALID"
  /** A club-audience event's form was posted to the generic public route (#931): clubs register through the portal or the event's general link. */
  | "CLUB_ENTRY_REQUIRED"
  | "GROUP_REGISTRATION_UNAVAILABLE"
  | "GROUP_ATTENDEES_INVALID"
  /** The private link from a registration staff started (#1510) was used, withdrawn or has expired. */
  | "STAFF_DRAFT_LINK_UNAVAILABLE"
  /** The registration behind that link was already sent. */
  | "STAFF_DRAFT_ALREADY_SUBMITTED"
  /** Staff sent a draft that does not exist for this event and form, or was discarded (#1510). */
  | "STAFF_DRAFT_UNAVAILABLE";

/**
 * A club registration (#358) runs through this same transaction so it gets the
 * same validation, capacity, confirmation, and audit as any registration. The
 * club module supplies the roster people: it fixes their names and age from
 * the roster, inside this transaction, so the client can't substitute anyone.
 */
export type ClubSubmissionContext = {
  organizationId: string;
  /**
   * The team being registered (#809), on an event that lets a club register several. `name` and `key` are the team's
   * cleaned name and its normalized key, `draftKey` the club's draft this submission replaces. Absent on every other
   * event: the registration takes the empty team key, the one-per-club rule it has always had.
   */
  team?: { name: string; key: string; draftKey: string };
  /** Never both: a staff "act as" director (#442) sets `submittedByUserId`, never an attendee account. */
  submittedByAccountId?: string;
  submittedByUserId?: string;
  /** The staff act-as record (#442) behind `submittedByUserId`; audited with the submission. */
  actAsId?: string;
  /**
   * The event location the club picked (#413). Required when the event has
   * active locations; checked, locked, and capacity-counted in this
   * transaction, so it is never trusted from the client's earlier view.
   */
  locationId?: string | null;
  /**
   * Told how the submission ended, once it has committed (#618): a replay of an
   * earlier submission (same idempotency key), and whether the club was
   * waitlisted. The club module uses it to skip work that must happen once.
   */
  report?: (outcome: { replayed: boolean; waitlisted: boolean }) => void;
  /** Told the new (or replayed) registration's id once it has committed, so the director can be told about any flags (#809). */
  registered?: (registrationId: string) => void;
  /**
   * Runs inside this transaction right after the club registration row exists (#931), so a record that must exist exactly when
   * the registration does (the general link's submission row) commits or rolls back with it. Not run for a replay.
   */
  inTransaction?: (tx: Prisma.TransactionClient, created: { registrationId: string; confirmationCode: string; waitlisted: boolean }) => Promise<void>;
  /**
   * The general link's waiting submission this very submission confirms (#931). Every other waiting submission's team name is
   * reserved against this club submission, case-insensitively; this one's own is not (staff confirming it is how it is released).
   */
  confirmsPendingSubmissionId?: string;
  /**
   * A line added to the top of the registrant's one email (#931), decided inside the transaction once it is known whether the
   * registration was waitlisted: the ordinary confirmation, or the waitlist notice.
   */
  confirmationNote?: (outcome: { waitlisted: boolean }) => string | null;
  /** Extra ids for the club registration's audit entry (#931): ids and flags only, never names. */
  auditMetadata?: Record<string, string | number | boolean | null>;
  /** The staff user behind this submission for the audit entry when staff confirmed a waiting team (#931); never an act-as. */
  auditActorUserId?: string;
  /**
   * Runs first thing inside this transaction, before the form's directory options are read and the answers are validated (#1031):
   * a club staff add for a waiting team must exist for the club question to accept its name. Runs again, harmlessly, when the
   * transaction is retried; it must do nothing when its work is already done.
   */
  beforeValidation?: (tx: Prisma.TransactionClient) => Promise<void>;
  prepareAttendees: (
    tx: Prisma.TransactionClient,
    args: {
      definition: RegistrationFormDefinition;
      event: { id: string; startsAt: Date; timezone: string };
      input: PublicRegistrationInput;
    },
  ) => Promise<{
    input: PublicRegistrationInput;
    /**
     * Per attendee: a roster person (personId and rosterMemberId), or an extra
     * person for this event only (#388; `guest` set, personId null), who is
     * matched or created like any public attendee.
     */
    attendees: Map<string, {
      personId: string | null;
      rosterMemberId: string | null;
      ageOnEventDate: number | null;
      /** Team member or coach (#809), set only for an event with team rules; kept on the attendee's profile snapshot. */
      teamRole?: "MEMBER" | "COACH";
      /**
       * False for a coach whose seat and charge are already on another team of the same club for this event (#2080): the row
       * is created on this team's roster but takes no seat and adds no charge. Absent means counted.
       */
      countsForEvent?: false;
      // `guestId` is the club module's own guest identifier (#388), kept on
      // the created attendee's profileSnapshot as `clubGuestId` so a later
      // reopen-and-amend (H3b, #366) can match this attendee back to the
      // same extra person instead of creating a duplicate.
      guest?: { email: string | null; attendeeType: "ADULT" | "YOUTH" | "UNDERAGE"; guestId: string; notPathfinder?: boolean };
    }>;
  }>;
};

/**
 * A "Group" registration on a club event (#650): people who are not in a club,
 * registered by one contact. It runs through the same transaction, so it gets
 * the same validation, age rules, location seats, pricing, confirmation, and
 * audit as a club, but it is never attributable to a club or church: no
 * `ClubEventRegistration`, no roster, no organization on the audit or the
 * snapshot. The contact becomes the billing party (`GroupEventRegistration`).
 */
export type GroupSubmissionContext = {
  group: true;
  locationId?: string | null;
  report?: ClubSubmissionContext["report"];
  /** Told the new (or replayed) registration's id once it has committed, so class picks can follow. */
  registered?: (registrationId: string) => void;
  prepareAttendees: ClubSubmissionContext["prepareAttendees"];
};

/** Either kind of bulk registration the submit transaction understands. */
export type BulkSubmissionContext = ClubSubmissionContext | GroupSubmissionContext;

function lodgingStepError(error: LodgingError, eventId: string) {
  const message = `Lodging step: ${error.message}`;
  return new PublicRegistrationError(
    "INVALID_SUBMISSION",
    message,
    [{ kind: "validation", code: "INVALID_RESPONSE", fieldId: null, key: "lodging", path: "lodging", attendeeIndex: null, message }],
    error.code === "ROOMMATE_NOT_FOUND" ? { roommateMiss: true, eventId } : {},
  );
}

function merchandiseStepError(message: string, detail?: { variantId: string; currentUnitPriceCents: number }) {
  return new PublicRegistrationError("INVALID_SUBMISSION", message, [
    { kind: "validation", code: "INVALID_RESPONSE", fieldId: null, key: "merchandise", path: "merchandise", attendeeIndex: null, message, ...(detail ? { merchandise: detail } : {}) },
  ]);
}

export class PublicRegistrationError extends Error {
  constructor(
    public readonly code: PublicRegistrationErrorCode,
    message: string,
    public readonly issues: PublicRegistrationIssue[] = [],
    /** Set for a lodging roommate lookup that found nobody, so the route can audit it outside the rolled-back transaction. */
    public readonly meta: { roommateMiss?: boolean; eventId?: string; overridable?: boolean } = {},
  ) {
    super(message);
    this.name = "PublicRegistrationError";
  }

  /**
   * True when a staff submit or check (#1510) was refused by a rule that someone holding the registration override
   * permission can go past with a reason: `code` names the rule (REGISTRATION_NOT_OPEN, REGISTRATION_CLOSED or EVENT_FULL).
   * Never true on the public or hand-off path.
   */
  get overridable() {
    return this.meta.overridable === true;
  }
}

/** The rules a staff override can go past (#1510), as recorded in the override audit row. */
export const OVERRIDABLE_RULES = ["REGISTRATION_NOT_OPEN", "REGISTRATION_CLOSED", "EVENT_FULL"] as const;
export type OverridableRule = (typeof OVERRIDABLE_RULES)[number];

const overriddenRuleLabels: Record<OverridableRule, string> = {
  REGISTRATION_NOT_OPEN: "registration not open yet",
  REGISTRATION_CLOSED: "registration closed",
  EVENT_FULL: "event full",
};

/**
 * Staff finishing a phone, paper or walk-in registration themselves (#1510). `overrideAllowed` is the caller's
 * OVERRIDE_REGISTRATION_RULES check; the transaction honors `override` only when it is true (the route checks too).
 * The draft's own source (phone, paper or walk-in) is read from the locked draft row, never taken from the caller.
 */
export type StaffSubmitContext = {
  draftId: string;
  actorUserId: string;
  /** Where the paper form is kept. Required when the draft's source is PAPER, refused otherwise. Never what it says. */
  paperLocation: string | null;
  override: { reason: string } | null;
  overrideAllowed: boolean;
};

/**
 * Whether a registration phase that is not open can be overridden by staff (#1510): only while the event has not ended and is
 * not archived or in a closed-out state (complete, financial reconciliation, closed). A date that has not arrived or has
 * passed, or registration closed by hand, can be; an ended or closed-out event never.
 */
export function staffOverridableClosedState(event: Parameters<typeof evaluateEventRegistrationPhase>[0], now: Date) {
  if (event.archivedAt || hasEventEnded(event, now)) return false;
  const state = effectiveLifecycleState(event);
  return state !== "COMPLETE" && state !== "FINANCIAL_RECONCILIATION" && state !== "CLOSED" && state !== "ARCHIVED";
}

const staffCardPaymentMessage = "Staff can't choose card payment for the registrant. Choose another payment option.";
const staffDraftUnavailableMessage = "That registration isn't available to send. It may have been discarded.";

type PricingSnapshot = {
  currency: "USD";
  formVersionId: string;
  eventTimeZone: string;
  pricingDate: string;
  lineItems: FormCalculation["lineItems"];
  preDiscountSubtotalCents?: number;
  discountAmountCents?: number;
  promoCode?: string | null;
  subtotalCents: number;
  processingFeeCents: number;
  totalCents: number;
  cardSelected: boolean;
  /**
   * The stored total and `processingFeeCents` leave the online card fee out (#1405): it joins the total only when the
   * registrant pays online by card. Absent on a registration submitted earlier, whose total already holds the fee when
   * card was chosen.
   */
  cardFeeDeferred?: boolean;
  /** The card processing fee the form showed for this registration (#1405), added when it is paid online by card; absent when none. */
  deferredCardFeeCents?: number;
  /** The registrant chose "Pay a deposit now" (#415): the card fee applies to the deposit only, when it is paid. */
  depositSelected?: boolean;
  paymentCollected: false;
  /** Whether the form has an attendee roster, so a church-billed price can be worded per person (#621). */
  rosterEnabled?: boolean;
  attendeeCount?: number;
  attendeeNames?: string[];
  registrationStatus?: "SUBMITTED" | "WAITLISTED";
  paymentEligible?: boolean;
  waitlistPosition?: number | null;
  /** The lodging choice was kept as an unpriced request on a waitlisted registration (#199). */
  lodgingChoiceSaved?: boolean;
  /** Merchandise was chosen on a registration that joined the waitlist, so no order was made. */
  merchandiseNotOrdered?: boolean;
  /** A merchandise order was made with this registration, so a replayed confirmation reads it back. */
  merchandiseOrdered?: boolean;
  /**
   * A registration-level promo code was decided on a subtotal that includes the lodging line (#803). Absent on a registration
   * submitted before that, whose amendments keep the old math (the code on the form's own lines, lodging undiscounted).
   */
  promoCoversLodging?: boolean;
};

export type PublicRegistrationConfirmation = {
  confirmationCode: string;
  message: string;
  email: string;
  /**
   * The order totals. Omitted on a church-billed event (#621): the registrant
   * sees the per-person `lineItems` only, never a total, subtotal or fee sum.
   */
  totalCents?: number;
  subtotalCents?: number;
  preDiscountSubtotalCents?: number;
  discountAmountCents?: number;
  promoCode: string | null;
  processingFeeCents?: number;
  /** The card fee added when the registration is paid online by card (#1405); the stored total leaves it out. */
  deferredCardFeeCents?: number;
  /** Empty on a church-billed event (#621): raw lines would add back up to the total. */
  lineItems: FormCalculation["lineItems"];
  /** Church-billed events only (#621): the per-person price shown instead of any total. */
  perPerson?: PerPersonPrice;
  pricingDate: string;
  cardSelected: boolean;
  /** The registrant chose to pay a deposit now (#415); the private page offers it. */
  depositSelected?: boolean;
  emailSent: boolean;
  paymentCollected: false;
  notificationQueued: boolean;
  notificationStatus: "PENDING" | "CAPTURED" | "SENT" | "FAILED" | "DISABLED";
  managePath: string | null;
  manageLinkExpiresAt: string | null;
  attendeeCount: number;
  attendeeNames: string[];
  registrationStatus: "SUBMITTED" | "WAITLISTED";
  capacityDecision: Exclude<CapacityDecision, "FULL">;
  paymentEligible: boolean;
  waitlistPosition: number | null;
  /** A separate pending merchandise order made with this registration. Not part of any total above. */
  merchandise?: RegistrationMerchandiseSummary;
  /** Merchandise was chosen but not ordered because the registration joined the waitlist. */
  merchandiseNotOrdered?: boolean;
};

export type PublicRegistrationExperience = {
  event: {
    name: string;
    slug: string;
    startsAt: string;
    endsAt: string;
    timezone: string;
    location: string | null;
    capacity: number | null;
    registrationOpensOn: string | null;
    registrationClosesOn: string | null;
    waitlistEnabled: boolean;
    billingMode: "ATTENDEE_PAY" | "DEFERRED_ORGANIZATION_INVOICE";
    /** A CLUB event's public pages carry the club-director sign-in notice (#799). */
    audience: "GENERAL" | "CLUB";
    /** A person under this age on the event's start date is a minor (#131). */
    ageOfMajority: number;
    /** Staff-authored refund policy text (#891), shown before submitting; null when none. */
    refundPolicy: string | null;
  };
  form: {
    slug: string;
    versionId: string;
    versionNumber: number;
    definition: RegistrationFormDefinition;
    /** The wording of each policy-version acknowledgment, by field id (#150). Wording only, never evidence. */
    acknowledgmentContent: Record<string, AcknowledgmentDisplay>;
    /** File questions that accept files (#151); the form shows a note for these and nothing for the others. */
    uploadFieldKeys?: string[];
  };
  choiceUsage: ChoiceUsage;
  pricingDate: string;
  /**
   * Whether a registrant can pay by card online (#1405): payment on, Square configured, event not billed to a church.
   * When false the form comes back without its card choice and never shows a card processing fee.
   */
  onlineCardPayment: boolean;
  /** The lodging step (#199): null when the event collects no lodging. Never offered to club or group registrations. */
  lodging: PublicLodgingOffer | null;
  /** Optional merchandise for an individual registration: null when the event sells none. Ordered separately, never charged with the registration. */
  merchandise: PublicMerchandiseOffer | null;
  lifecycle: {
    phase: EventRegistrationPhase;
    capacityDecision: CapacityDecision | null;
    remainingSpots: number | null;
    waitingRegistrations: number;
  };
};

const publicEventSelect = {
  id: true,
  name: true,
  slug: true,
  startsAt: true,
  endsAt: true,
  timezone: true,
  location: true,
  capacity: true,
  isPublished: true,
  archivedAt: true,
  lifecycleState: true,
  registrationOpensOn: true,
  registrationClosesOn: true,
  waitlistEnabled: true,
  billingMode: true,
  audience: true,
  clubKinds: true,
  ageOfMajority: true,
  refundPolicy: true,
  attendeeTypes: {
    where: { isActive: true },
    orderBy: [{ sortOrder: "asc" as const }, { label: "asc" as const }],
  },
} satisfies Prisma.EventSelect;

function publishedFormQuery(eventSlug: string, formSlug: string) {
  return {
    where: { slug: formSlug, event: { slug: eventSlug, isPublished: true, archivedAt: null } },
    select: {
      id: true,
      slug: true,
      eventId: true,
      event: { select: publicEventSelect },
      versions: {
        where: { status: RegistrationFormStatus.PUBLISHED },
        orderBy: { versionNumber: "desc" as const },
        take: 1,
        select: { id: true, versionNumber: true, definition: true, publishedAt: true },
      },
    },
  } satisfies Prisma.RegistrationFormFindFirstArgs;
}

function definitionFromJson(value: Prisma.JsonValue) {
  return registrationFormDefinitionSchema.parse(value);
}

function responsesFromJson(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function pricingSnapshotFromJson(value: Prisma.JsonValue): PricingSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Stored public pricing snapshot is invalid.");
  return value as unknown as PricingSnapshot;
}

function attendeeResponsesFromJson(value: Prisma.JsonValue): PublicRegistrationInput["attendees"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const record = entry as Record<string, unknown>;
    const responses = record.responses;
    if (!responses || typeof responses !== "object" || Array.isArray(responses)) return [];
    return [{
      clientId: typeof record.clientId === "string" && record.clientId ? record.clientId : `stored-attendee-${index + 1}`,
      responses: responses as Record<string, unknown>,
    }];
  });
}

export function usageFromReservations(
  definition: RegistrationFormDefinition,
  reservations: Array<{ fieldId: string; optionValue: string; rank: number | null }>,
) {
  const usage = summarizeChoiceUsage(definition, []);
  const fieldsById = new Map(definition.sections.flatMap((section) => section.fields).map((field) => [field.id, field]));
  for (const reservation of reservations) {
    const field = fieldsById.get(reservation.fieldId);
    if (!field || !usage[field.key]?.[reservation.optionValue]) continue;
    const stats = usage[field.key][reservation.optionValue];
    stats.total += 1;
    if (reservation.rank === 0) stats.first += 1;
    if (reservation.rank === 1) stats.second += 1;
  }
  return usage;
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

export function submissionHash(input: PublicRegistrationInput) {
  // Only present when merchandise was chosen, so a hash stored before it existed still matches.
  const merchandise = input.merchandise && input.merchandise.length > 0
    ? { merchandise: [...input.merchandise].sort((a, b) => a.variantId.localeCompare(b.variantId)) }
    : {};
  const semanticInput = input.attendees
    ? {
        versionId: input.versionId,
        responses: input.responses,
        attendees: input.attendees.map((attendee) => attendee.responses),
        // Only present when the form asked for it (#131), so a hash stored before it existed still matches.
        ...(input.responsibleAdults && Object.keys(input.responsibleAdults).length > 0 ? { responsibleAdults: input.responsibleAdults } : {}),
        ...(input.lodging ? { lodging: input.lodging } : {}),
        ...merchandise,
      }
    : { versionId: input.versionId, responses: input.responses, ...merchandise };
  return createHash("sha256").update(stableJson(semanticInput)).digest("hex");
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
  for (const section of definition.sections) {
    for (const field of section.fields) {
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
  }
  return selections.sort((left, right) => `${left.participantKey}\u0000${left.fieldId}\u0000${left.optionValue}`.localeCompare(`${right.participantKey}\u0000${right.fieldId}\u0000${right.optionValue}`));
}

function attendeeType(responses: Record<string, unknown>) {
  const value = String(responses.attendee_type ?? "").toLowerCase();
  if (value.includes("worker") || value.includes("volunteer")) return "WORKER";
  if (value.includes("child") || value.includes("teen") || value.includes("youth")) return "CHILD";
  return "ATTENDEE";
}

function isCardSelected(definition: RegistrationFormDefinition, responses: Record<string, unknown>) {
  const payment = definition.payment;
  return Boolean(payment?.enabled && responses[payment.paymentMethodFieldKey] === payment.cardOptionValue);
}

function samePersonName(
  left: { firstName: string; lastName: string },
  right: { firstName: string; lastName: string },
) {
  return left.firstName.trim().toLowerCase() === right.firstName.trim().toLowerCase()
    && left.lastName.trim().toLowerCase() === right.lastName.trim().toLowerCase();
}

async function resolveAttendeePerson(
  tx: Prisma.TransactionClient,
  attendee: NonNullable<PreparedPublicAttendee["identity"]>,
  accountHolder: { id: string; firstName: string; lastName: string; normalizedEmail: string | null },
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
    const existing = await tx.person.findUnique({ where: { normalizedEmail: attendee.email } });
    if (existing && samePersonName(attendee, existing) && !usedPersonIds.has(existing.id)) {
      usedPersonIds.add(existing.id);
      return existing;
    }
  }
  const created = await tx.person.create({
    data: {
      firstName: attendee.firstName,
      lastName: attendee.lastName,
      normalizedEmail: attendee.email && !await tx.person.findUnique({ where: { normalizedEmail: attendee.email }, select: { id: true } })
        ? attendee.email
        : null,
      phone: attendee.phone || null,
    },
  });
  usedPersonIds.add(created.id);
  return created;
}

function confirmationFromSnapshot(
  definition: RegistrationFormDefinition,
  confirmationCode: string,
  email: string,
  snapshot: PricingSnapshot,
  notificationStatus: PublicRegistrationConfirmation["notificationStatus"],
  registrationStatus: PublicRegistrationConfirmation["registrationStatus"] = snapshot.registrationStatus ?? "SUBMITTED",
  waitlistPosition: number | null = snapshot.waitlistPosition ?? null,
  churchBilled = false,
): PublicRegistrationConfirmation {
  const isWaitlisted = registrationStatus === "WAITLISTED";
  const totals = churchBilled
    ? {}
    : {
        totalCents: snapshot.totalCents,
        subtotalCents: snapshot.subtotalCents,
        preDiscountSubtotalCents: snapshot.preDiscountSubtotalCents ?? snapshot.subtotalCents,
        discountAmountCents: snapshot.discountAmountCents ?? 0,
        processingFeeCents: snapshot.processingFeeCents,
        ...(snapshot.deferredCardFeeCents ? { deferredCardFeeCents: snapshot.deferredCardFeeCents } : {}),
      };
  return {
    confirmationCode,
    message: isWaitlisted
      ? `You have joined the event waitlist. This is not a confirmed registration, and no payment was collected.${snapshot.lodgingChoiceSaved ? " Your lodging choice is saved; the event team will confirm it if a place opens." : ""}${snapshot.merchandiseNotOrdered ? " Your merchandise was not ordered because you joined the waitlist." : ""}`
      : definition.confirmationMessage,
    ...(snapshot.merchandiseNotOrdered ? { merchandiseNotOrdered: true } : {}),
    email,
    ...totals,
    promoCode: snapshot.promoCode ?? null,
    lineItems: churchBilled ? [] : snapshot.lineItems,
    ...(churchBilled
      ? {
          perPerson: perPersonPrice({
            lineItems: snapshot.lineItems,
            roster: getAttendeeRosterConfig(definition).enabled,
            attendeeNames: snapshot.attendeeNames,
            attendeeCount: snapshot.attendeeCount,
          }),
        }
      : {}),
    pricingDate: snapshot.pricingDate,
    cardSelected: !isWaitlisted && snapshot.cardSelected,
    depositSelected: !isWaitlisted && Boolean(snapshot.depositSelected),
    emailSent: false,
    paymentCollected: false,
    notificationQueued: notificationStatus !== "DISABLED",
    notificationStatus,
    managePath: null,
    manageLinkExpiresAt: null,
    attendeeCount: snapshot.attendeeCount ?? 1,
    attendeeNames: snapshot.attendeeNames ?? [],
    registrationStatus,
    capacityDecision: isWaitlisted ? "WAITLIST" : "REGISTER",
    paymentEligible: snapshot.paymentEligible ?? !isWaitlisted,
    waitlistPosition: isWaitlisted ? waitlistPosition : null,
  };
}

export async function getPublicRegistrationExperience(eventSlug: string, formSlug: string): Promise<PublicRegistrationExperience | null> {
  const form = await getPrisma().registrationForm.findFirst(publishedFormQuery(eventSlug, formSlug));
  const version = form?.versions[0];
  if (!form || !version) return null;
  return experienceFor(form, version);
}

/**
 * The same experience for one chosen version of a form, draft or published, for the staff "see it as a club" test.
 * The caller checks MANAGE_FORMS on the event; nothing here is for the public.
 */
export async function getTestRegistrationExperience(eventId: string, formId: string, versionId: string): Promise<PublicRegistrationExperience | null> {
  const query = publishedFormQuery("", "");
  const form = await getPrisma().registrationForm.findFirst({
    where: { id: formId, eventId },
    select: { ...query.select, versions: { where: { id: versionId }, take: 1, select: query.select.versions.select } },
  });
  const version = form?.versions[0];
  if (!form || !version) return null;
  return experienceFor(form, version);
}

type ExperienceForm = Prisma.RegistrationFormGetPayload<{ select: ReturnType<typeof publishedFormQuery>["select"] }>;

async function experienceFor(form: ExperienceForm, version: ExperienceForm["versions"][number]): Promise<PublicRegistrationExperience> {
  const prisma = getPrisma();
  const definition = await hydrateFormOptions(definitionFromJson(version.definition), { attendeeTypes: form.event.attendeeTypes });
  const now = new Date();
  const [reservations, occupied, waitingRegistrations] = await Promise.all([
    prisma.registrationCapacityReservation.findMany({
      where: { formId: form.id, releasedAt: null },
      select: { fieldId: true, optionValue: true, rank: true },
    }),
    prisma.registrationAttendee.count({
      where: {
        eventId: form.eventId,
        registration: { status: { in: [...activeRegistrationStatuses] } },
        countsForEvent: true,
      },
    }),
    prisma.registrationWaitlistEntry.count({
      where: { eventId: form.eventId, status: "WAITING" },
    }),
  ]);
  const pricingDate = calendarDateInTimeZone(now, form.event.timezone);
  const admission = evaluateEventRegistrationAdmission(
    form.event,
    { occupied, requested: getAttendeeRosterConfig(definition).minAttendees },
    now
  );
  const lodging = await getPublicLodgingOffer(form.eventId, prisma);
  const merchandise = await getPublicMerchandiseOffer(form.eventId, prisma);
  const onlineCardPayment = onlineCardPaymentPossible({
    paymentEnabled: Boolean(definition.payment?.enabled),
    squareConfigured: getSquareConfiguration().paymentConfigured,
    billingMode: form.event.billingMode,
  });

  return {
    onlineCardPayment,
    event: {
      name: form.event.name,
      slug: form.event.slug,
      startsAt: form.event.startsAt.toISOString(),
      endsAt: form.event.endsAt.toISOString(),
      timezone: form.event.timezone,
      location: form.event.location,
      capacity: form.event.capacity,
      registrationOpensOn: form.event.registrationOpensOn,
      registrationClosesOn: form.event.registrationClosesOn,
      waitlistEnabled: form.event.waitlistEnabled,
      billingMode: form.event.billingMode,
      audience: form.event.audience,
      ageOfMajority: form.event.ageOfMajority,
      refundPolicy: form.event.refundPolicy,
    },
    form: {
      slug: form.slug,
      versionId: version.id,
      versionNumber: version.versionNumber,
      // Without the card choice when nobody could pay by it (#1405); the server refuses a card answer all the same.
      definition: onlineCardPayment || !definition.payment?.enabled ? definition : definitionWithoutCardOption(definition),
      // File questions that accept files right now (#151). The form mentions only these; the file itself is added after
      // registering, from the private link.
      uploadFieldKeys: definition.sections.some((section) => section.fields.some((field) => field.type === "FILE"))
        ? await listEnabledUploadFieldKeys(form.eventId, form.id)
        : [],
      // The wording of each policy-version acknowledgment (#150), read by exact version id: only what the form shows.
      acknowledgmentContent: await loadAcknowledgmentDisplayContent(form.eventId, definition),
    },
    choiceUsage: usageFromReservations(definition, reservations),
    pricingDate,
    lodging,
    merchandise,
    lifecycle: {
      ...admission,
      waitingRegistrations,
    },
  };
}

async function findExistingConfirmation(
  tx: Prisma.TransactionClient,
  formVersionId: string,
  idempotencyKey: string,
  requestHash: string,
  definition: RegistrationFormDefinition,
  churchBilled: boolean,
) {
  const existing = await tx.publicRegistrationSubmission.findUnique({
    where: { formVersionId_idempotencyKey: { formVersionId, idempotencyKey } },
    include: {
      registration: {
        select: {
          confirmationCode: true,
          status: true,
          waitlistEntry: { select: { position: true } },
        },
      },
    },
  });
  if (!existing) return null;
  if (existing.requestHash !== requestHash) {
    throw new PublicRegistrationError("IDEMPOTENCY_CONFLICT", "This submission key was already used for different answers. Refresh the form before trying again.");
  }
  const identity = preparePublicRegistration(definition, {
    versionId: formVersionId,
    idempotencyKey,
    responses: responsesFromJson(existing.responses),
    attendees: attendeeResponsesFromJson(existing.attendeeResponses),
    website: "",
  }, { timeZone: pricingSnapshotFromJson(existing.pricingSnapshot).eventTimeZone }).identity;
  const messages = await tx.messageOutbox.findMany({
    where: { registrationId: existing.registrationId, recipientKind: "REGISTRANT" },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true },
  });
  const notificationStatus: PublicRegistrationConfirmation["notificationStatus"] = messages.some((message) => message.status === "CAPTURED")
    ? "CAPTURED"
    : messages.some((message) => message.status === "PENDING")
      ? "PENDING"
      : "DISABLED";
  const storedSnapshot = pricingSnapshotFromJson(existing.pricingSnapshot);
  const merchandise = storedSnapshot.merchandiseOrdered ? await getRegistrationMerchandiseSummary(tx, existing.registrationId) : null;
  return {
    confirmation: {
      ...confirmationFromSnapshot(
        definition,
        existing.registration.confirmationCode,
        identity?.email ?? "",
        pricingSnapshotFromJson(existing.pricingSnapshot),
        notificationStatus,
        existing.registration.status === "WAITLISTED" ? "WAITLISTED" : "SUBMITTED",
        existing.registration.waitlistEntry?.position ?? null,
        churchBilled,
      ),
      ...(merchandise ? { merchandise } : {}),
    },
    pendingMessageIds: messages.filter((message) => message.status === "PENDING").map((message) => message.id),
    registrantMessageIds: messages.map((message) => message.id),
    // A replay queues nothing new, so nothing waits for a PDF (#1082).
    pdfMessageIds: [] as string[],
    formNotificationGroups: [] as Array<{ notificationId: string; messageIds: string[] }>,
    eventId: existing.eventId,
    registrationId: existing.registrationId,
    replayed: true,
  };
}

/** What the server knows about the request itself, for acknowledgment evidence (#150). Only approved metadata is ever stored. */
export type SubmissionRequestContext = {
  userAgent?: string | null;
  /** The trusted client IP (#1265), for typed-signature evidence only; null or absent when it cannot be resolved. */
  ipAddress?: string | null;
};

/**
 * Thrown at the very end of a check-only run (#1510) to roll the whole transaction back. It carries what the registrant
 * would have been shown; nothing it wrote is kept.
 */
class CheckOnlyRollback extends Error {
  constructor(public readonly result: PublicRegistrationCheck) {
    super("Check-only registration rolled back.");
    this.name = "CheckOnlyRollback";
  }
}

/** What a check shows staff: the same total, lines and seat decision the public submit would produce. */
export type PublicRegistrationCheck = {
  registrationStatus: "SUBMITTED" | "WAITLISTED";
  waitlistPosition: number | null;
  attendeeCount: number;
  totalCents?: number;
  subtotalCents?: number;
  discountAmountCents?: number;
  promoCode: string | null;
  lineItems: FormCalculation["lineItems"];
  pricingDate: string;
};

const staffDraftLinkUnavailableMessage = "This link has been used or has expired.";
const staffDraftAlreadySubmittedMessage = "This registration was already sent. Check your email for the confirmation.";

async function createPublicRegistrationTransaction(
  tx: Prisma.TransactionClient,
  eventSlug: string,
  formSlug: string,
  submittedInput: PublicRegistrationInput,
  now: Date,
  bulk: BulkSubmissionContext | undefined,
  requestContext: SubmissionRequestContext | undefined,
  notifications: { staffCopyEnabled: boolean; notifyApprovers: boolean; formNotificationsEnabled: boolean; existingClubIds: ReadonlySet<string> },
  /**
   * `checkOnly` (#1510): run every step, then roll everything back with the computed confirmation (see `checkPublicRegistration`).
   * `staff` (#1510): staff finish a draft for the registrant (see `StaffSubmitContext`).
   */
  options: { checkOnly?: boolean; staff?: StaffSubmitContext } = {},
) {
  const group = bulk && "group" in bulk ? bulk : undefined;
  const club = bulk && !("group" in bulk) ? bulk : undefined;
  let input = submittedInput;
  // Lock order (#920): this gate comes first, before any read or write, so nothing a submission holds can be waited on
  // by a transaction that is itself waiting for the gate. Club and group submissions (`bulk`) keep their own location lock.
  if (!bulk) await enterSubmissionGate(tx);
  const form = await tx.registrationForm.findFirst(publishedFormQuery(eventSlug, formSlug));
  const version = form?.versions[0];
  if (!form || !version) throw new PublicRegistrationError("FORM_NOT_FOUND", "That public registration form is not available.");
  // A club event's form takes registrations only through the club portal or the event's general link (#931): both carry a
  // bulk context. Without one, anyone could post a club form here and skip the roster, the club match and the team rules.
  if (!bulk && form.event.audience === "CLUB") {
    throw new PublicRegistrationError(
      "CLUB_ENTRY_REQUIRED",
      "This is a club event. Club directors register through the club portal, or through the event's general registration link when it has one.",
    );
  }
  if (version.id !== input.versionId) {
    throw new PublicRegistrationError("FORM_VERSION_CHANGED", "This form was updated while it was open. Refresh the page before submitting.");
  }

  if (club?.beforeValidation) await club.beforeValidation(tx);
  // Read through the transaction, so the directory the answers are validated
  // against is the same snapshot the registration is written in (#482).
  const hydratedDefinition = await hydrateFormOptions(definitionFromJson(version.definition), {
    attendeeTypes: form.event.attendeeTypes,
    client: tx,
  });
  // A group is validated and priced against the form it was shown: the same
  // questions without the club and church ones (#650).
  let definition = group ? groupFormDefinition(hydratedDefinition) : hydratedDefinition;
  if (form.event.billingMode === "DEFERRED_ORGANIZATION_INVOICE" && definition.payment?.enabled) {
    // A deferred-organization event must never create an attendee balance or
    // online payment. This form should never have been published with a
    // payment block enabled for such an event, so treat it as a
    // misconfiguration rather than silently taking a card payment.
    throw new Error(
      `Registration form ${form.slug} has card payment enabled for a deferred-organization-billing event. Disable payment on the form or change the event's billing mode.`
    );
  }
  // Church-billed events show a per-person price only (#621). A group is billed
  // to its contact instead, and is shown its price and estimated total (#650).
  const churchBilledDisplay = isChurchBilledBillingMode(form.event.billingMode) && !group;
  let clubAttendees: Awaited<ReturnType<ClubSubmissionContext["prepareAttendees"]>>["attendees"] | null = null;
  if (bulk) {
    // Bulk club registration needs a CLUB audience (#481) and church billing,
    // the same gate as the club portal's `listClubEvents`/`requireClubEvent`.
    // A group registers on the same kind of event (#650), with no card checkout.
    if (form.event.audience !== "CLUB" || form.event.billingMode !== "DEFERRED_ORGANIZATION_INVOICE") {
      throw new PublicRegistrationError(
        group ? "GROUP_REGISTRATION_UNAVAILABLE" : "CLUB_REGISTRATION_UNAVAILABLE",
        group
          ? "This event isn't set up for group registration."
          : "This event isn't set up for club registration billed to the church.",
      );
    }
    if (group && (await tx.eventTeamSettings.findUnique({ where: { eventId: form.eventId }, select: { eventId: true } }))) {
      // An event with team rules takes club teams only (#809); a group would skip every team rule.
      throw new PublicRegistrationError("GROUP_REGISTRATION_UNAVAILABLE", "This event takes registrations from club teams only.");
    }
    const bulkPrepared = await bulk.prepareAttendees(tx, { definition, event: form.event, input });
    input = bulkPrepared.input;
    clubAttendees = bulkPrepared.attendees;
  }
  // Coaches counted with another team of the club (#2080), by roster position: no seat and no charge on this registration.
  const unpricedAttendeeIndexes = new Set<number>();
  if (clubAttendees) {
    const resolvedClub = clubAttendees;
    (input.attendees ?? []).forEach((attendee, index) => {
      if (resolvedClub.get(attendee.clientId)?.countsForEvent === false) unpricedAttendeeIndexes.add(index);
    });
  }
  const requestHash = submissionHash(input);
  const replay = await findExistingConfirmation(tx, version.id, input.idempotencyKey, requestHash, definition, churchBilledDisplay);
  if (replay) return replay;
  // A registration staff started (#1510): the draft is checked after the replay, so the same key still replays, and a new
  // key on a draft already sent is refused here rather than creating a second registration. A check never touches drafts.
  let staffDraftId: string | null = null;
  let staffDraft: { source: "PHONE" | "PAPER" | "WALK_IN"; handOffMessageId: string | null } | null = null;
  const staff = options.checkOnly ? undefined : options.staff;
  if (staff) {
    // Staff send the draft themselves: never together with the registrant's link, and never on a club or group registration.
    if (bulk || input.staffDraftToken) throw new PublicRegistrationError("STAFF_DRAFT_UNAVAILABLE", staffDraftUnavailableMessage);
    await tx.$queryRaw`SELECT "id" FROM "StaffRegistrationDraft" WHERE "id" = ${staff.draftId} FOR UPDATE`;
    const draft = await tx.staffRegistrationDraft.findUnique({
      where: { id: staff.draftId },
      select: { id: true, eventId: true, formId: true, status: true, source: true, handOffMessageId: true },
    });
    if (!draft || draft.eventId !== form.eventId || draft.formId !== form.id) {
      throw new PublicRegistrationError("STAFF_DRAFT_UNAVAILABLE", staffDraftUnavailableMessage);
    }
    if (draft.status === "SUBMITTED") {
      throw new PublicRegistrationError("STAFF_DRAFT_ALREADY_SUBMITTED", staffDraftAlreadySubmittedMessage);
    }
    if (draft.status !== "OPEN" && draft.status !== "HANDED_OFF") {
      throw new PublicRegistrationError("STAFF_DRAFT_UNAVAILABLE", staffDraftUnavailableMessage);
    }
    staffDraftId = draft.id;
    staffDraft = { source: draft.source, handOffMessageId: draft.handOffMessageId };
  }
  // Paper evidence records where the paper is kept. Any other source records none and refuses one here; a paper source's
  // location is checked once the acknowledgments are known (it is needed only when one is recorded).
  const staffAcknowledgmentChannel = staffDraft ? (staffDraft.source === "PAPER" ? "PAPER" as const : "STAFF_ENTERED" as const) : null;
  const paperLocationError = (message: string) => new PublicRegistrationError("INVALID_SUBMISSION", message, [{
    kind: "validation",
    code: "INVALID_RESPONSE",
    fieldId: null,
    key: "paperLocation",
    path: "paperLocation",
    attendeeIndex: null,
    message,
  }]);
  if (staff && staffAcknowledgmentChannel === "STAFF_ENTERED") {
    const stray = normalizePaperLocation("STAFF_ENTERED", staff.paperLocation);
    if (!stray.ok) throw paperLocationError(stray.message);
  }
  // Overrides go past only the rules in OVERRIDABLE_RULES, only on a staff submit, only with the permission and a reason.
  const overrideHonored = Boolean(staff?.override && staff.overrideAllowed);
  const overriddenRules: OverridableRule[] = [];
  const noteOverride = (rule: OverridableRule) => {
    if (!overriddenRules.includes(rule)) overriddenRules.push(rule);
  };
  // A staff submit or check refused by one of those rules says so, so staff can be offered the override (#1510).
  const staffFlow = Boolean(staff) || Boolean(options.checkOnly);
  if (input.staffDraftToken && !options.checkOnly && !staff) {
    if (bulk) throw new PublicRegistrationError("STAFF_DRAFT_LINK_UNAVAILABLE", staffDraftLinkUnavailableMessage);
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "StaffRegistrationDraft"
      WHERE "handOffTokenHash" = ${hashOpaqueToken(input.staffDraftToken)}
      FOR UPDATE
    `;
    const draft = locked[0]
      ? await tx.staffRegistrationDraft.findUnique({
        where: { id: locked[0].id },
        select: { id: true, eventId: true, formId: true, status: true, handOffExpiresAt: true },
      })
      : null;
    if (!draft || draft.eventId !== form.eventId || draft.formId !== form.id) {
      throw new PublicRegistrationError("STAFF_DRAFT_LINK_UNAVAILABLE", staffDraftLinkUnavailableMessage);
    }
    if (draft.status === "SUBMITTED") {
      throw new PublicRegistrationError("STAFF_DRAFT_ALREADY_SUBMITTED", staffDraftAlreadySubmittedMessage);
    }
    if (draft.status !== "HANDED_OFF" || !draft.handOffExpiresAt || draft.handOffExpiresAt <= now) {
      throw new PublicRegistrationError("STAFF_DRAFT_LINK_UNAVAILABLE", staffDraftLinkUnavailableMessage);
    }
    staffDraftId = draft.id;
  }
  if (club) {
    // The team rules, read inside this Serializable transaction (#809): a save of the rules that races this submit makes one
    // of them fail rather than letting a team be registered on an event that has just stopped taking teams, or the reverse.
    const teamRules = await tx.eventTeamSettings.findUnique({ where: { eventId: form.eventId }, select: { allowMultipleTeams: true } });
    if ((teamRules?.allowMultipleTeams === true) !== Boolean(club.team)) {
      throw new PublicRegistrationError(
        "CLUB_REGISTRATION_UNAVAILABLE",
        "This event's team rules changed while you were registering. Reload the page and try again.",
      );
    }
    // An event for one kind of club (#1517) takes no new registration from the other, whichever door it comes through.
    if (form.event.clubKinds?.length === 1 && !(await clubMayStartRegistration(club.organizationId, form.eventId, tx))) {
      throw new PublicRegistrationError("CLUB_REGISTRATION_UNAVAILABLE", CLUB_KIND_NOT_OFFERED_MESSAGE);
    }
    const existingClubRegistration = await tx.clubEventRegistration.findUnique({
      where: { eventId_organizationId_teamKey: { eventId: form.eventId, organizationId: club.organizationId, teamKey: club.team?.key ?? "" } },
      select: { id: true },
    });
    if (existingClubRegistration) {
      throw new PublicRegistrationError(
        "CLUB_ALREADY_REGISTERED",
        club.team
          ? `Your club already registered a team named "${club.team.name}" for this event. Choose a different team name.`
          : "Your club is already registered for this event.",
      );
    }
    if (club.team) {
      // A team name is unique within the whole event, whichever club has it. Never names the other club.
      const nameTaken = await tx.clubEventRegistration.findFirst({
        where: { eventId: form.eventId, teamKey: club.team.key },
        select: { id: true },
      });
      if (nameTaken) {
        throw new PublicRegistrationError("CLUB_TEAM_NAME_TAKEN", teamNameTakenMessage(club.team.name));
      }
      // A team waiting for staff on the general link (#931) holds its name too, whichever door the new submission comes through
      // (the club portal included). Read in this Serializable transaction. The name key is already lowercase and trimmed.
      const nameWaiting = await tx.generalLinkSubmission.findFirst({
        where: {
          eventId: form.eventId,
          teamKey: club.team.key,
          status: "PENDING",
          ...(club.confirmsPendingSubmissionId ? { id: { not: club.confirmsPendingSubmissionId } } : {}),
        },
        select: { id: true },
      });
      if (nameWaiting) {
        throw new PublicRegistrationError("CLUB_TEAM_NAME_TAKEN", teamNameTakenMessage(club.team.name));
      }
    }
  }

  // Whether registration is open for `source`: the event's own lifecycle, or,
  // for a club at a location, that location's closing date and last day in
  // their place (#413).
  const assertRegistrationOpen = (source: typeof form.event, locationName?: string) => {
    const subject = locationName ?? "this event";
    const sourcePhase = evaluateEventRegistrationPhase(source, now);
    // An event that has ended, is archived or is in a closed-out state is never overridable; a date or manual close is.
    const overridable = staffFlow && staffOverridableClosedState(source, now);
    if (sourcePhase === "UPCOMING") {
      const opening = form.event.registrationOpensOn
        ? ` Registration opens on ${form.event.registrationOpensOn} in the event timezone.`
        : "";
      if (overrideHonored && overridable) {
        noteOverride("REGISTRATION_NOT_OPEN");
        return;
      }
      throw new PublicRegistrationError(
        "REGISTRATION_NOT_OPEN",
        `Registration for ${subject} is not open yet.${opening}`,
        [],
        overridable ? { overridable: true } : {},
      );
    }
    if (sourcePhase === "CLOSED" && hasEventEnded(source, now)) {
      throw new PublicRegistrationError(
        "REGISTRATION_CLOSED",
        locationName ? `Registration for ${locationName} has closed.` : registrationClosedMessage,
      );
    }
    if (sourcePhase === "CLOSED") {
      const closing = source.registrationClosesOn
        ? ` Registration closed after ${source.registrationClosesOn} in the event timezone.`
        : "";
      if (overrideHonored && overridable) {
        noteOverride("REGISTRATION_CLOSED");
        return;
      }
      throw new PublicRegistrationError(
        "REGISTRATION_CLOSED",
        `Registration for ${subject} is closed.${closing}`,
        [],
        overridable ? { overridable: true } : {},
      );
    }
    if (sourcePhase !== "OPEN") {
      throw new PublicRegistrationError("FORM_NOT_FOUND", "That public registration form is not available.");
    }
  };

  // A club registration takes the closing date and last day of the location it
  // picked. The location row is locked here, after the replay and duplicate
  // checks so a retried submit never re-checks a location it already holds
  // seats in, and closed is reported before full (#413).
  let lifecycle: typeof form.event = form.event;
  let registrationLocationId: string | null = null;
  let locationWaitlisted = false;
  let registrationLocation: { name: string; address: string | null; firstDay: string; lastDay: string } | null = null;
  if (bulk) {
    const clubRoster = getAttendeeRosterConfig(definition);
    const admittedToLocation = await admitToLocation(tx, {
      eventId: form.eventId,
      event: form.event,
      locationId: bulk.locationId,
      requestedSeats: clubRoster.enabled ? (input.attendees?.length ?? 0) - unpricedAttendeeIndexes.size : 1,
      requirePick: true,
      // A full location joins its own waitlist when the event has one (#599).
      waitlistIfFull: form.event.waitlistEnabled,
      beforeSeatCheck: (source, location) => assertRegistrationOpen(source, location.name),
    });
    locationWaitlisted = admittedToLocation.waitlisted;
    lifecycle = admittedToLocation.lifecycle;
    registrationLocationId = admittedToLocation.locationId;
    if (admittedToLocation.location) {
      const { firstDay, lastDay } = effectiveLocationDates(form.event, admittedToLocation.location);
      registrationLocation = { name: admittedToLocation.location.name, address: admittedToLocation.location.address, firstDay, lastDay };
    }
  }
  assertRegistrationOpen(lifecycle);
  // The event may have become a club, church-billed or general-link event after this form was published, and club rosters have no
  // responsible-adult declarations, so a per-attendee recorded acknowledgment could never be recorded: refuse it up front.
  if (acknowledgmentFields(definition).some((field) => field.scope === "ATTENDEE")) {
    const eventModes = await tx.event.findUnique({ where: { id: form.eventId }, select: { audience: true, billingMode: true, generalRegistrationLinkEnabled: true } });
    if (eventModes && (eventModes.audience === "CLUB" || eventModes.billingMode === "DEFERRED_ORGANIZATION_INVOICE" || eventModes.generalRegistrationLinkEnabled)) {
      throw new PublicRegistrationError(
        "INVALID_SUBMISSION",
        "This form asks each attendee for a recorded acknowledgment, which club and group events cannot take. Contact the event team.",
      );
    }
  }

  const roster = getAttendeeRosterConfig(definition);
  const requestedAttendees = roster.enabled ? (input.attendees?.length ?? 0) - unpricedAttendeeIndexes.size : 1;
  const occupied = await tx.registrationAttendee.count({
    where: {
      eventId: form.eventId,
      registration: { status: { in: [...activeRegistrationStatuses] } },
      countsForEvent: true,
    },
  });
  const admission = evaluateEventRegistrationAdmission(
    lifecycle,
    { occupied, requested: requestedAttendees },
    now
  );
  // A phase rule that was overridden leaves the admission without a seat decision (it only decides while registration is
  // open), so the seats are decided the same way here: a full event still waitlists, or is refused, as it would be open.
  const capacityDecision = overriddenRules.length > 0
    ? decideEventCapacity({ capacity: lifecycle.capacity, occupied, requested: requestedAttendees, waitlistEnabled: lifecycle.waitlistEnabled })
    : admission.capacityDecision;
  if (capacityDecision === "FULL") {
    if (overrideHonored) {
      noteOverride("EVENT_FULL");
    } else {
      // From the capacity itself, so the count is real whether or not a phase rule was overridden first.
      const remaining = remainingEventCapacity(lifecycle.capacity, occupied) ?? 0;
      throw new PublicRegistrationError(
        "EVENT_FULL",
        `Only ${remaining} attendee spot${remaining === 1 ? "" : "s"} remain for this event, and its waitlist is not enabled.`,
        [],
        staffFlow ? { overridable: true } : {},
      );
    }
  }
  const isWaitlisted = capacityDecision === "WAITLIST" || locationWaitlisted;
  const reservations = isWaitlisted
    ? []
    : await tx.registrationCapacityReservation.findMany({
        where: { formId: form.id, releasedAt: null },
        select: { fieldId: true, optionValue: true, rank: true },
      });
  const usage = usageFromReservations(definition, reservations);
  // The online choices (card, deposit) are only valid when an online card payment can be taken (#1405). The browser
  // hides them otherwise, but the answer is checked here, before validation, so it is never accepted and priced with a
  // fee nobody can pay. The form is then validated without them: a form left with no payment choice has the field
  // dropped, so nothing required is missing and the registration is priced as pay-later.
  // What the form as published says about payment, kept before the definition may be rebound without its online
  // choices: the deferral marker and the currency follow the form, not the stripped copy (#1405).
  const publishedPayment = definition.payment;
  // Staff never choose card payment for the registrant (#1510): the same path as card payment being unavailable, so nothing is
  // charged and nothing is marked received, with its own message.
  if (!isWaitlisted && definition.payment?.enabled && (Boolean(staff) || !onlineCardPaymentPossible({
    paymentEnabled: true,
    squareConfigured: getSquareConfiguration().paymentConfigured,
    billingMode: form.event.billingMode,
  }))) {
    const paymentKey = definition.payment.paymentMethodFieldKey;
    if (onlinePaymentOptionValues(definition).includes(input.responses[paymentKey] as string)) {
      throw new PublicRegistrationError(
        "INVALID_SUBMISSION",
        staff ? staffCardPaymentMessage : "Review the highlighted fields and submit again.",
        [{
          kind: "validation",
          code: "INVALID_RESPONSE",
          fieldId: null,
          key: paymentKey,
          path: `responses.${paymentKey}`,
          attendeeIndex: null,
          message: staff ? staffCardPaymentMessage : "Card payment is not available for this event right now. Choose another payment option.",
        }],
      );
    }
    definition = definitionWithoutCardOption(definition);
  }
  const deferredPaymentFieldKey = isWaitlisted && definition.payment?.enabled
    ? definition.payment.paymentMethodFieldKey
    : null;
  const dropKeys = (answers: Record<string, unknown>, keys: ReadonlySet<string>) => (
    keys.size === 0 ? answers : Object.fromEntries(Object.entries(answers).filter(([key]) => !keys.has(key)))
  );
  const withoutDeferredPayment = deferredPaymentFieldKey
    ? { ...input, responses: dropKeys(input.responses, new Set([deferredPaymentFieldKey])) }
    : input;
  // Staff acting as a director cannot acknowledge for them (evidence names the person who acknowledged), so an act-as submission
  // is made without acknowledgments: any ticked answer is dropped, a required one is not asked for, and no evidence is recorded.
  // The acknowledgment stays "not acknowledged" until the director gives it, or staff record it on paper afterward.
  // The same goes for typed signatures (#1265): staff cannot sign for the director, so those answers are dropped and not required.
  // Staff finishing a registration for the registrant (#1510) is the same for typed signatures only: staff cannot sign for them
  // (#1265), so those answers are dropped and not required and no signature evidence is recorded. Acknowledgments stay required
  // and are recorded below as paper or staff-entered.
  const actAsAcknowledgmentKeys = club?.submittedByUserId
    ? new Set([...acknowledgmentFields(definition), ...signatureFields(definition)].map((field) => field.key))
    : staff
      ? new Set(signatureFields(definition).map((field) => field.key))
      : new Set<string>();
  // A staff check (#1510) works like that: the answers a staff draft can never hold (medical, consent, signature, payment choice,
  // birth date, notes) are left out and not required, so the check can still reach pricing and show an estimate. Only when
  // `checkOnly` is set; a real submit asks for every one of them as before. With no payment choice, nothing is priced as card.
  const optionalKeys = options.checkOnly
    ? new Set([...actAsAcknowledgmentKeys, ...draftExcludedKeys(definition)])
    : actAsAcknowledgmentKeys;
  const canonicalInput = optionalKeys.size > 0
    ? {
        ...withoutDeferredPayment,
        responses: dropKeys(withoutDeferredPayment.responses, optionalKeys),
        attendees: withoutDeferredPayment.attendees?.map((attendee) => ({ ...attendee, responses: dropKeys(attendee.responses, optionalKeys) })),
      }
    : withoutDeferredPayment;
  const prepared = preparePublicRegistration(definition, canonicalInput, {
    timeZone: form.event.timezone,
    now,
    usage,
    ignoreAvailability: isWaitlisted,
    ignoredFieldKeys: deferredPaymentFieldKey
      ? [deferredPaymentFieldKey]
      : undefined,
    optionalFieldKeys: optionalKeys.size > 0 ? [...optionalKeys] : undefined,
    ...(unpricedAttendeeIndexes.size > 0 ? { unpricedAttendeeIndexes } : {}),
  });
  if (!prepared.isValid || !prepared.identity) {
    const capacityIssue = prepared.issues.some((issue) => issue.message.includes("reached its limit"));
    throw new PublicRegistrationError(
      capacityIssue ? "CAPACITY_REACHED" : "INVALID_SUBMISSION",
      capacityIssue ? "One of your selections just became full. Review the highlighted choice and submit again." : "Review the highlighted fields and submit again.",
      prepared.issues
    );
  }

  // A paper source names where the paper is kept only when an acknowledgment is recorded from it (a visible, ticked one);
  // otherwise the location is optional and ignored.
  let staffPaperEvidenceLocation: string | null = null;
  if (staff && staffAcknowledgmentChannel === "PAPER") {
    const willRecord = planAcknowledgments(definition, {
      registrationResponses: prepared.registrationResponses,
      attendees: prepared.attendees.map((attendee) => ({ clientId: attendee.clientId, responses: attendee.responses })),
    }).length > 0;
    if (willRecord) {
      const location = normalizePaperLocation("PAPER", staff.paperLocation);
      if (!location.ok) throw paperLocationError(location.message);
      staffPaperEvidenceLocation = location.value;
    }
  }

  // "Responsible adult" for each minor (#131): decided from the submitted ages, never from the browser. Club and
  // group rosters have their own adults and youth, so only an individual registration asks.
  const responsibleAdultPlan = bulk || !prepared.rosterEnabled
    ? null
    : planPublicResponsibleAdults({
        startDate: eventStartDate(form.event.startsAt, form.event.timezone),
        ageOfMajority: form.event.ageOfMajority,
        attendees: prepared.attendees.map((attendee) => ({
          clientId: attendee.clientId,
          name: attendee.identity ? formatPersonName(attendee.identity) : "",
          // The attendee's own answers only: the same inputs the stored record is classified from later.
          responses: attendee.responses,
        })),
        choices: input.responsibleAdults,
      });
  if (responsibleAdultPlan && responsibleAdultPlan.issues.length > 0) {
    throw new PublicRegistrationError(
      "INVALID_SUBMISSION",
      "Choose a responsible adult for each minor and submit again.",
      responsibleAdultPlan.issues.map((issue) => ({
        kind: "validation" as const,
        code: issue.code,
        fieldId: null,
        key: issue.key,
        path: issue.path,
        attendeeIndex: issue.attendeeIndex,
        message: issue.message,
      })),
    );
  }

  // The lodging step (#199): decided here, under the unit locks, so a full type is refused and the price joins the total
  // before promo codes and fees. Club and group registrations never carry it, and a waitlisted one chooses after promotion.
  if (input.lodging && bulk) {
    throw new PublicRegistrationError("INVALID_SUBMISSION", "Lodging step: Lodging is not chosen on this kind of registration.", [
      { kind: "validation", code: "INVALID_RESPONSE", fieldId: null, key: "lodging", path: "lodging", attendeeIndex: null, message: "Lodging step: Lodging is not chosen on this kind of registration." },
    ]);
  }
  if (input.merchandise && input.merchandise.length > 0 && bulk) {
    throw merchandiseStepError("Merchandise: Merchandise is not ordered on this kind of registration.");
  }
  let lodgingPlan: LodgingPlan | null = null;
  if (input.lodging && !bulk) {
    try {
      lodgingPlan = await planRegistrationLodging(tx, {
        eventId: form.eventId,
        lodging: input.lodging,
        attendeeCount: Math.max(1, prepared.attendees.length),
        // A church-billed event bills through its invoice, not through the registration total.
        priced: !churchBilledDisplay,
        // A waitlisted registration keeps the choice as an unpriced request: nothing is locked, refused or charged.
        waitlisted: isWaitlisted,
      });
    } catch (error) {
      if (!(error instanceof LodgingError)) throw error;
      throw lodgingStepError(error, form.eventId);
    }
  }

  // The lodging line (#199) is one of the registration's own lines before any promo code is decided (#803): a
  // registration-level code (percent or fixed, church-sponsored or not) discounts the whole subtotal, lodging included, and
  // its minimum is checked against it. A per-person code is limited to that person's lines, and the lodging line has no
  // attendee, so it never touches it. The processing fee follows the final subtotal. A waitlisted registration has no line.
  const lodgingCalculation: FormCalculation = lodgingPlan?.line && !isWaitlisted
    ? calculationWithLine(definition, prepared.registrationResponses, prepared.calculation, lodgingPlan.line.key, lodgingPlan.line)
    : prepared.calculation;

  const configuredPromoField = promoCodeField(definition);
  const submittedPromoCode = configuredPromoField
    && typeof prepared.registrationResponses[configuredPromoField.key]
      === "string"
    ? String(
        prepared.registrationResponses[configuredPromoField.key],
      ).trim()
    : "";
  // Each attendee's type as they will be saved (#102), so a promo code restricted to attendee types is judged on the same
  // answer the attendee row gets. Computed on the server from the validated answers, never taken from the browser.
  const promoAttendeeTypeCodes = prepared.attendees.map((attendee) => pricingAttendeeTypeCode({
    definition,
    registrationResponses: prepared.registrationResponses,
    attendeeResponses: attendee.responses,
    types: form.event.attendeeTypes,
    legacyAnswerAllowed: !clubAttendees && form.event.audience === "GENERAL",
  }));
  let claimedPromo: ClaimedPromoCode | null = null;
  let pricedCalculation: FormCalculation & {
    preDiscountSubtotalCents?: number;
    discountAmountCents?: number;
    promoCode?: string;
  } = lodgingCalculation;
  if (submittedPromoCode && configuredPromoField) {
    try {
      claimedPromo = await claimPromoCode(tx, {
        eventId: form.eventId,
        submittedCode: submittedPromoCode,
        eligibleSubtotalCents: lodgingCalculation.subtotalCents,
        pricingDate: prepared.pricingDate,
        fieldId: configuredPromoField.id,
        hideAmounts: churchBilledDisplay,
        attendeeScope: { kind: "REGISTRATION", calculation: lodgingCalculation, attendeeTypeCodes: promoAttendeeTypeCodes },
      });
      pricedCalculation = applyPromoCodeToCalculation(
        definition,
        prepared.registrationResponses,
        lodgingCalculation,
        claimedPromo.evaluation
      );
    } catch (error) {
      if (!(error instanceof PublicPromoCodeError)) throw error;
      throw new PublicRegistrationError(
        "INVALID_SUBMISSION",
        "Review the promo code and submit again.",
        [{
          kind: "validation",
          code: "PROMO_CODE_INVALID",
          fieldId: error.fieldId,
          key: configuredPromoField.key,
          path: `responses.${configuredPromoField.key}`,
          attendeeIndex: null,
          message: error.message,
        }]
      );
    }
  }

  // Per-person codes (#397): each claimed on that person's share. Any that
  // can't be used stop the submission with a message on that person.
  const configuredAttendeePromoField = attendeePromoCodeField(definition);
  let attendeeDiscounts: AttendeePromoDiscount[] = [];
  if (configuredAttendeePromoField) {
    const evaluated = await evaluateAttendeePromoCodes(tx, {
      eventId: form.eventId,
      field: configuredAttendeePromoField,
      attendees: prepared.attendees,
      attendeeTypeCodes: promoAttendeeTypeCodes,
      calculation: lodgingCalculation,
      pricingDate: prepared.pricingDate,
      claim: true,
      hideAmounts: churchBilledDisplay,
    });
    if (evaluated.issues.length > 0) {
      throw new PublicRegistrationError(
        "INVALID_SUBMISSION",
        "Review the promo codes and submit again.",
        evaluated.issues.map((issue) => ({
          kind: "validation" as const,
          code: "PROMO_CODE_INVALID",
          fieldId: issue.fieldId,
          key: issue.key,
          path: issue.path,
          attendeeIndex: issue.attendeeIndex,
          message: issue.message,
        })),
      );
    }
    attendeeDiscounts = evaluated.discounts;
    if (attendeeDiscounts.length > 0) {
      pricedCalculation = applyAttendeePromoCodes(
        definition,
        prepared.registrationResponses,
        lodgingCalculation,
        attendeeDiscounts,
      );
    }
  }

  const admittedCalculation: FormCalculation & {
    preDiscountSubtotalCents?: number;
    discountAmountCents?: number;
    promoCode?: string;
  } = isWaitlisted
    ? {
        ...pricedCalculation,
        processingFeeCents: 0,
        totalCents: pricedCalculation.subtotalCents,
      }
    // The online card fee is not part of what the registration owes (#1405): it is added to the total when the person
    // pays online by card, so the stored total and balance are the subtotal. The form still showed the fee.
    : publishedPayment?.enabled
      ? withoutDeferredCardFee(pricedCalculation)
      : pricedCalculation;

  const identity: PublicContactIdentity = prepared.identity;
  const accountHolder = await tx.person.upsert({
    where: { normalizedEmail: identity.email },
    update: {},
    create: {
      firstName: identity.firstName,
      lastName: identity.lastName,
      normalizedEmail: identity.email,
      phone: identity.phone || null,
    },
  });
  const confirmationCode = `REG-${randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
  const registration = await tx.registration.create({
    data: {
      eventId: form.eventId,
      accountHolderPersonId: accountHolder.id,
      confirmationCode,
      status: isWaitlisted ? "WAITLISTED" : "SUBMITTED",
      locationId: registrationLocationId,
      totalAmount: admittedCalculation.totalCents / 100,
      contactSnapshot: {
        firstName: identity.firstName,
        lastName: identity.lastName,
        email: identity.email,
        phone: identity.phone,
      },
      submittedAt: now,
    },
  });
  // The discount the stored total actually reflects (capped at the subtotal by the pricing step), kept only for a
  // registration-level code: per-person codes are their own PROMO_CODE adjustment lines and are already inside the total.
  const ledgerPromoDiscountCents = claimedPromo ? admittedCalculation.discountAmountCents ?? 0 : 0;
  if (claimedPromo) {
    await recordPromoCodeRedemption(tx, {
      eventId: form.eventId,
      registrationId: registration.id,
      claimed: claimedPromo,
      appliedDiscountCents: ledgerPromoDiscountCents,
      currency: publishedPayment?.currency ?? "USD",
    });
  }
  // Shadow ledger (#117): the same transaction as the stored total, which stays authoritative.
  await appendSubmissionCharge(tx, {
    eventId: form.eventId,
    registrationId: registration.id,
    totalCents: admittedCalculation.totalCents,
    appliedDiscountCents: ledgerPromoDiscountCents,
    currency: publishedPayment?.currency ?? "USD",
    pricingSnapshot: {
      ...moneyOnlyPricingSnapshot({
        ...admittedCalculation,
        ...(!isWaitlisted && publishedPayment?.enabled ? { cardFeeDeferred: true } : {}),
      }),
      pricingDate: prepared.pricingDate,
      formVersionId: version.id,
      waitlisted: isWaitlisted,
      attendeePromoDiscountCents: claimedPromo ? 0 : admittedCalculation.discountAmountCents ?? 0,
    },
  });
  const access = await issueRegistrationAccessToken(tx, {
    registrationId: registration.id,
    now,
  });
  const usedPersonIds = new Set<string>();
  const createdAttendees: Array<{
    clientId: string;
    personId: string;
    attendeeId: string;
    attendeeType: string;
    responses: Record<string, unknown>;
    identity: NonNullable<PreparedPublicAttendee["identity"]>;
  }> = [];
  const configuredTypeSelector = attendeeTypeSelector(definition);
  for (const [position, attendee] of prepared.attendees.entries()) {
    if (!attendee.identity) {
      throw new PublicRegistrationError("INVALID_SUBMISSION", "Every attendee needs a valid name.", prepared.issues);
    }
    const clubAttendee = clubAttendees?.get(attendee.clientId) ?? null;
    if (clubAttendees && !clubAttendee) {
      throw group
        ? new PublicRegistrationError("GROUP_ATTENDEES_INVALID", "Everyone on a group registration must be added to the group.")
        : new PublicRegistrationError("CLUB_ATTENDEES_INVALID", "Everyone on a club registration must come from the club roster.");
    }
    const attendeeIdentity = clubAttendee?.guest
      ? { ...attendee.identity, email: clubAttendee.guest.email ?? attendee.identity.email }
      : attendee.identity;
    const attendeePerson = clubAttendee?.personId
      ? { id: clubAttendee.personId }
      : await resolveAttendeePerson(tx, attendeeIdentity, accountHolder, usedPersonIds);
    const mergedResponses = { ...prepared.registrationResponses, ...attendee.responses };
    const selectedTypeCode = configuredTypeSelector
      ? String(mergedResponses[configuredTypeSelector.key] ?? "")
      : null;
    // A form without an attendee-type selector (Women's Retreat asks "Adult, Teen or Child") still gets a typed attendee when
    // the answer matches one of the event's types exactly; club registrations are never typed this way.
    const selectedType = selectedTypeCode
      ? form.event.attendeeTypes.find((candidate) => candidate.code === selectedTypeCode)
      : !configuredTypeSelector && !clubAttendees && form.event.audience === "GENERAL"
        ? matchLegacyAttendeeTypeAnswer(mergedResponses, form.event.attendeeTypes)
        : null;
    // A selector the form hides for this registration (a show-when rule) is not asked, so the attendee has no type.
    if (configuredTypeSelector && !selectedType && isFieldVisible(configuredTypeSelector, mergedResponses)) {
      throw new PublicRegistrationError("INVALID_SUBMISSION", "Select an active attendee type.", [{
        kind: "validation",
        code: "ATTENDEE_TYPE_INVALID",
        fieldId: configuredTypeSelector.id,
        key: configuredTypeSelector.key,
        path: `attendees.${position}.responses.${configuredTypeSelector.key}`,
        attendeeIndex: position,
        message: "Select an active attendee type.",
      }]);
    }
    const type = selectedType?.label ?? attendeeType(mergedResponses);
    const created = await tx.registrationAttendee.create({
      data: {
        eventId: form.eventId,
        registrationId: registration.id,
        personId: attendeePerson.id,
        attendeeType: type,
        attendeeTypeDefinitionId: selectedType?.id ?? null,
        position,
        profileSnapshot: {
          firstName: attendee.identity.firstName,
          lastName: attendee.identity.lastName,
          email: attendeeIdentity.email,
          phone: attendee.identity.phone || null,
          source: clubAttendee ? (group ? "GROUP_REGISTRATION" : "CLUB_REGISTRATION") : "PUBLIC_REGISTRATION",
          formVersionId: version.id,
          // A group person carries no club and no roster id; only the age the
          // server checked and the seat type it derived from it (#650).
          ...(clubAttendee && group ? {
            ageOnEventDate: clubAttendee.ageOnEventDate,
            ...(clubAttendee.guest ? { groupAttendeeId: clubAttendee.guest.guestId, temporaryAttendeeType: clubAttendee.guest.attendeeType } : {}),
          } : {}),
          ...(clubAttendee && club ? {
            clubOrganizationId: club.organizationId,
            ...(clubAttendee.rosterMemberId ? { clubRosterMemberId: clubAttendee.rosterMemberId } : {}),
            ageOnEventDate: clubAttendee.ageOnEventDate,
            ...(clubAttendee.teamRole ? { teamRole: clubAttendee.teamRole } : {}),
            // For this event only: never on the club roster (#388).
            ...(clubAttendee.guest
              ? { temporary: true, temporaryAttendeeType: clubAttendee.guest.attendeeType, clubGuestId: clubAttendee.guest.guestId, ...(clubAttendee.guest.notPathfinder ? { notPathfinder: true } : {}) }
              : {}),
          } : {}),
        },
        formResponses: attendee.responses as Prisma.InputJsonValue,
        ...(clubAttendee?.countsForEvent === false ? { countsForEvent: false } : {}),
      },
    });
    createdAttendees.push({
      clientId: attendee.clientId,
      personId: attendeePerson.id,
      attendeeId: created.id,
      attendeeType: type,
      responses: attendee.responses,
      identity: attendee.identity,
    });
  }
  // The registrant's declarations (#131): recorded with who, when and how, for this event and registration.
  if (responsibleAdultPlan && responsibleAdultPlan.declarations.length > 0) {
    const personByClientId = new Map(createdAttendees.map((attendee) => [attendee.clientId, attendee.personId]));
    await recordRegistrationDeclarations(tx, {
      eventId: form.eventId,
      registrationId: registration.id,
      actorPersonId: accountHolder.id,
      // Staff typed these in for the registrant: the staff user is recorded beside the registrant (the source stays the form's).
      ...(staff ? { recordedByUserId: staff.actorUserId } : {}),
      declarations: responsibleAdultPlan.declarations.map((declaration) => ({
        minorPersonId: personByClientId.get(declaration.minorKey)!,
        adultPersonId: declaration.adultKey ? personByClientId.get(declaration.adultKey)! : null,
      })),
    });
  }
  // Acknowledgment evidence (#150): what each ticked acknowledgment showed, recorded with the registration or not at all.
  // A minor's acknowledgment needs their declared responsible adult, recorded just above; nothing else counts.
  // Staff acting as a director cannot acknowledge for them: evidence names a person who acknowledged, never a staff stand-in,
  // and recording it under the director would claim they said something they did not. Their answers were dropped above, so
  // an act-as registration records no evidence at all.
  let acknowledgmentsRecorded = 0;
  try {
    const acknowledgmentOutcome = await recordSubmissionAcknowledgments(tx, {
      eventId: form.eventId,
      registrationId: registration.id,
      formVersionId: version.id,
      definition,
      registrationResponses: prepared.registrationResponses,
      attendees: createdAttendees.map((attendee) => ({
        clientId: attendee.clientId,
        attendeeId: attendee.attendeeId,
        personId: attendee.personId,
        responses: attendee.responses,
      })),
      actedByPersonId: accountHolder.id,
      // The registrant's own online acknowledgment, or, when staff finished the registration for them (#1510), never ONLINE:
      // PAPER with the paper's location for a paper form, STAFF_ENTERED for a phone call or walk-in, named for the staff user.
      // `actedByPersonId` stays the account holder, so a minor's acknowledgment still needs their declared responsible adult.
      ...(staff && staffAcknowledgmentChannel
        ? {
            channel: staffAcknowledgmentChannel,
            ...(staffAcknowledgmentChannel === "PAPER" ? { paperLocation: staffPaperEvidenceLocation } : {}),
            recordedByUserId: staff.actorUserId,
          }
        : { channel: "ONLINE" as const, recordedByUserId: null }),
      submissionKey: input.idempotencyKey,
      acknowledgedAt: now,
      // A staff submit passes no request context, so no user agent (a null hash) and no IP are recorded.
      requestMetadata: {
        userAgentHash: hashUserAgent(requestContext?.userAgent ?? null),
        formVersionId: version.id,
        submissionKey: input.idempotencyKey,
      },
      event: { startsAt: form.event.startsAt, timezone: form.event.timezone, ageOfMajority: form.event.ageOfMajority },
    });
    acknowledgmentsRecorded = acknowledgmentOutcome.recorded;
  } catch (error) {
    if (!(error instanceof AcknowledgmentError) || error.refusals.length === 0) throw error;
    const indexByClientId = new Map(prepared.attendees.map((attendee, position) => [attendee.clientId, position]));
    throw new PublicRegistrationError(
      "INVALID_SUBMISSION",
      error.refusals.some((refusal) => refusal.code === "POLICY_VERSION_UNAVAILABLE")
        ? "An acknowledgment on this form is unavailable right now. Contact the event team."
        : "An acknowledgment can only be given by the person it is about, or for a minor by their declared responsible adult.",
      error.refusals.map((refusal) => {
        const attendeeIndex = refusal.attendeeClientId === null ? null : indexByClientId.get(refusal.attendeeClientId) ?? null;
        return {
          kind: refusal.code === "POLICY_VERSION_UNAVAILABLE" ? "configuration" as const : "validation" as const,
          code: refusal.code === "POLICY_VERSION_UNAVAILABLE" ? "ACKNOWLEDGMENT_UNAVAILABLE" as const : "ACKNOWLEDGMENT_NOT_AUTHORIZED" as const,
          fieldId: refusal.fieldId,
          key: refusal.key,
          path: attendeeIndex === null ? refusal.key : `attendees.${attendeeIndex}.responses.${refusal.key}`,
          attendeeIndex,
          message: refusal.message,
        };
      }),
    );
  }
  // Typed-name signatures (#1265): the name, the exact statement, the moment and the trusted client IP, recorded with the
  // registration or not at all. Staff acting as a director, or finishing a registration for the registrant (#1510), gave no
  // signature answers (dropped above), so none is recorded: staff cannot sign for someone.
  await recordSubmissionSignatures(tx, {
    eventId: form.eventId,
    registrationId: registration.id,
    formVersionId: version.id,
    definition,
    registrationResponses: prepared.registrationResponses,
    attendees: createdAttendees.map((attendee) => ({ clientId: attendee.clientId, attendeeId: attendee.attendeeId, responses: attendee.responses })),
    submissionKey: input.idempotencyKey,
    signedAt: now,
    ipAddress: requestContext?.ipAddress ?? null,
    userAgent: requestContext?.userAgent ?? null,
  });
  if (input.lodging && lodgingPlan) {
    try {
      await recordRegistrationLodging(tx, {
        eventId: form.eventId,
        registrationId: registration.id,
        confirmationCode,
        formVersionId: version.id,
        plan: lodgingPlan,
        lodging: input.lodging,
        attendees: createdAttendees.map((attendee) => ({ clientId: attendee.clientId, personId: attendee.personId })),
        waitlisted: isWaitlisted,
      });
    } catch (error) {
      if (!(error instanceof LodgingError)) throw error;
      throw lodgingStepError(error, form.eventId);
    }
  }
  // Merchandise is its own pending order, linked to this registration and never part of its total. A waitlisted
  // registration orders nothing.
  let merchandiseSummary: RegistrationMerchandiseSummary | null = null;
  if (input.merchandise && input.merchandise.length > 0 && !bulk && !isWaitlisted) {
    try {
      merchandiseSummary = await recordRegistrationMerchandiseOrder(tx, {
        eventId: form.eventId,
        registrationId: registration.id,
        confirmationCode,
        purchaser: { name: formatPersonName(identity), email: identity.email },
        lines: input.merchandise,
        now,
      });
    } catch (error) {
      if (!(error instanceof RegistrationMerchandiseError)) throw error;
      throw merchandiseStepError(merchandiseIssueMessage(error), error.detail);
    }
  }
  const registrationAttendeeType = createdAttendees.length > 0
    && createdAttendees.every((attendee) => attendee.attendeeType === "WORKER")
    ? "WORKER"
    : "ATTENDEE";
  const attendeeNames = createdAttendees.map((attendee) => formatPersonName(attendee.identity));
  let waitlistPosition: number | null = null;
  if (isWaitlisted) {
    const highestPosition = await tx.registrationWaitlistEntry.aggregate({
      where: { eventId: form.eventId },
      _max: { position: true },
    });
    waitlistPosition = (highestPosition._max.position ?? 0) + 1;
    await tx.registrationWaitlistEntry.create({
      data: {
        eventId: form.eventId,
        registrationId: registration.id,
        position: waitlistPosition,
        attendeeCount: createdAttendees.length,
      },
    });
    // At a location the place in line is per location (#599), and the joined
    // notice to the coordinator and staff is recorded with it.
    if (registrationLocationId) {
      const place = await locationWaitlistPlace(tx, registration.id, registrationLocationId);
      if (place !== null) waitlistPosition = place;
    }
  }

  // Each per-person discount is kept as that person's promo-code line, so
  // Finance shows it by name and amendments reprice underneath it (#396/#397).
  for (const discount of attendeeDiscounts) {
    const attendee = createdAttendees[discount.attendeeIndex];
    if (!attendee || discount.discountAmountCents <= 0) continue;
    await tx.registrationAdjustment.create({
      data: {
        eventId: form.eventId,
        registrationId: registration.id,
        kind: "PROMO_CODE",
        amountCents: -discount.discountAmountCents,
        reason: "Promo code entered at registration.",
        promoCodeSnapshot: discount.code,
        promoCodeId: discount.promoCodeId ?? null,
        registrationAttendeeId: attendee.attendeeId,
        createdByNameSnapshot: "Registration form",
      },
    });
  }
  const snapshot: PricingSnapshot = {
    currency: publishedPayment?.currency ?? "USD",
    formVersionId: version.id,
    eventTimeZone: form.event.timezone,
    pricingDate: prepared.pricingDate,
    lineItems: admittedCalculation.lineItems,
    preDiscountSubtotalCents:
      admittedCalculation.preDiscountSubtotalCents
      ?? admittedCalculation.subtotalCents,
    discountAmountCents: admittedCalculation.discountAmountCents ?? 0,
    promoCode: admittedCalculation.promoCode ?? null,
    subtotalCents: admittedCalculation.subtotalCents,
    processingFeeCents: admittedCalculation.processingFeeCents,
    totalCents: admittedCalculation.totalCents,
    cardSelected: !isWaitlisted && isCardSelected(definition, prepared.registrationResponses),
    ...(!isWaitlisted && publishedPayment?.enabled ? { cardFeeDeferred: true } : {}),
    ...(!isWaitlisted && publishedPayment?.enabled && isCardSelected(definition, prepared.registrationResponses) && pricedCalculation.processingFeeCents > 0
      ? { deferredCardFeeCents: pricedCalculation.processingFeeCents }
      : {}),
    depositSelected: !isWaitlisted && depositOptionSelected(definition, prepared.registrationResponses),
    paymentCollected: false,
    rosterEnabled: getAttendeeRosterConfig(definition).enabled,
    attendeeCount: createdAttendees.length,
    attendeeNames,
    registrationStatus: isWaitlisted ? "WAITLISTED" : "SUBMITTED",
    paymentEligible: !isWaitlisted,
    waitlistPosition,
    ...(lodgingPlan && isWaitlisted ? { lodgingChoiceSaved: true } : {}),
    promoCoversLodging: true,
    ...(input.merchandise && input.merchandise.length > 0 && !bulk && isWaitlisted ? { merchandiseNotOrdered: true } : {}),
    ...(merchandiseSummary ? { merchandiseOrdered: true } : {}),
  };
  const attendeeResponseSnapshot = prepared.rosterEnabled
    ? prepared.attendees.map((attendee, position) => ({
        clientId: attendee.clientId,
        position,
        responses: attendee.responses,
        identity: attendee.identity,
      }))
    : [];
  await tx.publicRegistrationSubmission.create({
    data: {
      eventId: form.eventId,
      formVersionId: version.id,
      registrationId: registration.id,
      idempotencyKey: input.idempotencyKey,
      requestHash,
      responses: prepared.responses as Prisma.InputJsonValue,
      attendeeResponses: attendeeResponseSnapshot as Prisma.InputJsonValue,
      pricingSnapshot: snapshot as unknown as Prisma.InputJsonValue,
    },
  });

  if (staffDraftId && staff && staffDraft) {
    // Staff sent it themselves (#1510): the same link as below, plus the pending hand-off email withdrawn so an old message can
    // never revive a link for a registration that now exists. The token's hash stays, so the link says "already sent".
    if (staffDraft.handOffMessageId) {
      await tx.messageOutbox.updateMany({ where: { id: staffDraft.handOffMessageId, status: "PENDING" }, data: { status: "CANCELLED" } });
    }
    await tx.staffRegistrationDraft.update({
      where: { id: staffDraftId },
      data: { status: "SUBMITTED", registrationId: registration.id, submittedAt: now, responses: {}, attendees: [], handOffExpiresAt: null, updatedByUserId: staff.actorUserId, submittedByUserId: staff.actorUserId },
    });
    // Counts, ids and states only: never an answer value.
    await tx.auditLog.create({
      data: {
        eventId: form.eventId,
        actorUserId: staff.actorUserId,
        action: "STAFF_REGISTRATION_DRAFT_SUBMITTED_BY_STAFF",
        entityType: "StaffRegistrationDraft",
        entityId: staffDraftId,
        correlationId: randomUUID(),
        summary: `Staff sent the registration they started (${confirmationCode}) for the registrant.`,
        metadata: {
          registrationId: registration.id,
          formVersionId: version.id,
          source: staffDraft.source,
          acknowledgmentChannel: staffAcknowledgmentChannel,
          acknowledgmentCount: acknowledgmentsRecorded,
          attendeeCount: createdAttendees.length,
          registrationStatus: isWaitlisted ? "WAITLISTED" : "SUBMITTED",
          overridden: overriddenRules.length > 0,
          paymentCollected: false,
        },
      },
    });
    if (overriddenRules.length > 0 && staff.override) {
      // Its own row, so overrides can be found and reviewed on their own. The summary names the rules; the reason is in the metadata.
      await tx.auditLog.create({
        data: {
          eventId: form.eventId,
          actorUserId: staff.actorUserId,
          action: "REGISTRATION_RULE_OVERRIDDEN",
          entityType: "Registration",
          entityId: registration.id,
          correlationId: randomUUID(),
          summary: `Registration ${confirmationCode} was sent past a rule by staff: ${overriddenRules.map((rule) => overriddenRuleLabels[rule]).join(", ")}.`,
          metadata: {
            rules: overriddenRules,
            reason: staff.override.reason,
            draftId: staffDraftId,
            source: staffDraft.source,
            paymentCollected: false,
          },
        },
      });
    }
  } else if (staffDraftId) {
    // The provenance link (#1510): same transaction as the registration, so it is linked or it does not exist. The answers,
    // the people and the token are dropped; the token's hash stays so a repeat is told it was already sent.
    await tx.staffRegistrationDraft.update({
      where: { id: staffDraftId },
      data: { status: "SUBMITTED", registrationId: registration.id, submittedAt: now, responses: {}, attendees: [], handOffExpiresAt: null },
    });
    await tx.auditLog.create({
      data: {
        eventId: form.eventId,
        action: "STAFF_REGISTRATION_DRAFT_SUBMITTED",
        entityType: "StaffRegistrationDraft",
        entityId: staffDraftId,
        correlationId: randomUUID(),
        summary: `The registrant sent the registration staff started (${confirmationCode}).`,
        metadata: { registrationId: registration.id, formVersionId: version.id, paymentCollected: false },
      },
    });
  }

  // Meal tickets (#210): the form priced them into the total above; the meal selections record what was ordered.
  await syncFormMealSelections(tx, {
    eventId: form.eventId,
    registrationId: registration.id,
    formVersionId: version.id,
    responses: prepared.registrationResponses,
    lineItems: admittedCalculation.lineItems,
    previousResponses: null,
  });

  const choiceReservations = selectedCapacityChoices(definition, prepared.registrationResponses, createdAttendees);
  if (!isWaitlisted && choiceReservations.length > 0) {
    await tx.registrationCapacityReservation.createMany({
      data: choiceReservations.map((reservation) => ({
        eventId: form!.eventId,
        formId: form!.id,
        formVersionId: version.id,
        registrationId: registration.id,
        ...reservation,
      })),
    });
  }
  let teamPermissionMessageIds: string[] = [];
  if (club) {
    try {
      await tx.clubEventRegistration.create({
        data: {
          eventId: form.eventId,
          organizationId: club.organizationId,
          registrationId: registration.id,
          // Only a team has a name and a key; every other registration takes the column defaults (null, '') as ever.
          ...(club.team ? { teamName: club.team.name, teamKey: club.team.key } : {}),
          submittedByAccountId: club.submittedByAccountId ?? null,
          submittedByUserId: club.submittedByUserId ?? null,
        },
      });
    } catch (error) {
      // Two clubs choosing the same team name at the same moment: the event-wide unique index decides (#809).
      if (club.team && error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        throw new PublicRegistrationError("CLUB_TEAM_NAME_TAKEN", teamNameTakenMessage(club.team.name));
      }
      throw error;
    }
    if (club.inTransaction) await club.inTransaction(tx, { registrationId: registration.id, confirmationCode, waitlisted: isWaitlisted });
    await tx.clubRegistrationDraft.deleteMany({
      // The team's own draft (#809); an event without teams has only the one.
      where: { eventId: form.eventId, organizationId: club.organizationId, ...(club.team ? { draftKey: club.team.draftKey } : {}) },
    });
    if (isWaitlisted && registrationLocationId) {
      // After the club link exists, so the record names the club.
      await recordLocationWaitlistChange(tx, { registrationId: registration.id, locationId: registrationLocationId, kind: "JOINED", place: waitlistPosition });
    }
    // The team's rules once more on what was just saved, and the flag for any team member of 18 or older (#809). Nothing
    // for an event without team rules.
    teamPermissionMessageIds = (await enforceTeamRegistrationRules(tx, registration.id, { actorUserId: club.submittedByUserId, actorAccountId: club.submittedByAccountId, notifyApprovers: notifications.notifyApprovers, sharedCoachIncoming: { registrationIds: [registration.id] } })).queuedMessageIds;
  }
  if (group) {
    // The contact is the billing party; no club, church, or roster is involved (#650).
    await tx.groupEventRegistration.create({
      data: { eventId: form.eventId, registrationId: registration.id, billingPersonId: accountHolder.id },
    });
    if (isWaitlisted && registrationLocationId) {
      await recordLocationWaitlistChange(tx, { registrationId: registration.id, locationId: registrationLocationId, kind: "JOINED", place: waitlistPosition });
    }
  }
  const submissionCorrelationId = randomUUID();
  const queuedMessages = isWaitlisted
    ? await enqueueWaitlistJoinedMessage(tx, {
        eventId: form.eventId,
        registrationId: registration.id,
        correlationId: submissionCorrelationId,
        transitionKey: `public-registration:${version.id}:${input.idempotencyKey}:waitlisted`,
        recipientEmail: identity.email,
        recipientName: formatPersonName(identity),
        waitlistPosition,
        ...(club?.confirmationNote ? { leadNote: club.confirmationNote({ waitlisted: true }) } : {}),
        metadata: {
          source: "PUBLIC_REGISTRATION",
          formVersionId: version.id,
          waitlistPosition,
        },
      }).then((queued) => ({
        ...queued,
        registrantMessageIds: queued.messageIds,
      }))
    : await enqueuePublicRegistrationMessages(tx, {
        event: form.event,
        registration: {
          id: registration.id,
          confirmationCode,
          attendeeType: registrationAttendeeType,
        },
        formVersionId: version.id,
        submissionIdempotencyKey: input.idempotencyKey,
        identity,
        definition,
        responses: prepared.responses,
        attendeeResponses: createdAttendees.map((attendee) => attendee.responses),
        calculation: admittedCalculation,
        location: registrationLocation,
        billedToGroup: Boolean(group),
        ...(club?.confirmationNote ? { registrantNote: club.confirmationNote({ waitlisted: false }) } : {}),
        staffCopyEnabled: notifications.staffCopyEnabled,
        // The PDF is made after the commit, never inside this gated transaction (#1082): the messages are held until then.
        holdForRegistrationPdf: true,
      });
  // The form's own notifications (#1081): queued held, with their PDFs attached after the commit. None for a waitlist notice.
  const formNotifications = isWaitlisted
    ? { groups: [] as Array<{ notificationId: string; messageIds: string[] }>, pendingMessageIds: [] as string[] }
    : await queueFormNotificationsForSubmission(tx, {
        enabled: notifications.formNotificationsEnabled,
        eventId: form.eventId,
        formId: form.id,
        registrationId: registration.id,
        correlationId: submissionCorrelationId,
        definition,
        answers: prepared.responses,
        locationId: registrationLocationId ?? null,
        organizationId: club?.organizationId ?? null,
        existingClubIds: notifications.existingClubIds,
        locationName: registrationLocation?.name ?? null,
        eventName: form.event.name,
        registrantName: formatPersonName(identity),
      });
  await tx.auditLog.create({
    data: {
      eventId: form.eventId,
      actorUserId: club?.submittedByUserId ?? club?.auditActorUserId ?? staff?.actorUserId ?? null,
      action: club
        ? "CLUB_REGISTRATION_SUBMITTED"
        : group ? "GROUP_REGISTRATION_SUBMITTED"
        : isWaitlisted ? "PUBLIC_REGISTRATION_WAITLISTED" : "PUBLIC_REGISTRATION_SUBMITTED",
      entityType: "Registration",
      entityId: registration.id,
      correlationId: submissionCorrelationId,
      summary: isWaitlisted
        ? `Public registration ${confirmationCode} joined the waitlist through ${definition.title} version ${version.versionNumber}.`
        : `Public registration ${confirmationCode} submitted through ${definition.title} version ${version.versionNumber}.`,
      metadata: {
        formId: form.id,
        formVersionId: version.id,
        versionNumber: version.versionNumber,
        pricingDate: prepared.pricingDate,
        totalCents: admittedCalculation.totalCents,
        promoCode: admittedCalculation.promoCode ?? null,
        discountAmountCents:
          admittedCalculation.discountAmountCents ?? 0,
        attendeeCount: createdAttendees.length,
        capacityDecision: capacityDecision === "FULL" ? "REGISTER" : capacityDecision,
        ...(staff ? { submittedByStaffUserId: staff.actorUserId, staffDraftId, ...(overriddenRules.length > 0 ? { overriddenRules } : {}) } : {}),
        waitlistPosition,
        paymentEligible: !isWaitlisted,
        paymentCollected: false,
        emailSent: false,
        messageCount: queuedMessages.messageIds.length,
        messageDeliveryMode: queuedMessages.deliveryMode,
        ...(club
          ? {
              clubOrganizationId: club.organizationId,
              ...(club.team ? { teamName: club.team.name } : {}),
              ...(registrationLocationId ? { locationId: registrationLocationId } : {}),
              ...(club.submittedByAccountId ? { submittedByAttendeeAccountId: club.submittedByAccountId } : {}),
              ...(club.submittedByUserId ? { submittedByStaffUserId: club.submittedByUserId } : {}),
              ...(club.actAsId ? { actAsId: club.actAsId } : {}),
              ...(club.auditMetadata ?? {}),
            }
          : {}),
        // A group names no club or church: only its place and its billing contact (#650).
        ...(group
          ? { group: true, billingPersonId: accountHolder.id, ...(registrationLocationId ? { locationId: registrationLocationId } : {}) }
          : {}),
      },
    },
  });

  const builtConfirmation = {
    ...confirmationFromSnapshot(
      definition,
      confirmationCode,
      identity.email,
      snapshot,
      queuedMessages.deliveryMode === "DISABLED" ? "DISABLED" : "PENDING",
      isWaitlisted ? "WAITLISTED" : "SUBMITTED",
      waitlistPosition,
      churchBilledDisplay,
    ),
    ...(merchandiseSummary ? { merchandise: merchandiseSummary } : {}),
    managePath: access.managePath,
    manageLinkExpiresAt: access.expiresAt.toISOString(),
  };
  if (options.checkOnly) {
    // Everything above ran against this transaction only (no file, email or provider call happens inside it), so rolling it
    // back leaves no registration, payment, hold, promo claim, message or audit row behind. The one exception is a database
    // sequence: a check can use meal-ticket sequence numbers, and sequences do not roll back. The gaps are harmless
    // (see modules/meals/ticket-repository.ts).
    throw new CheckOnlyRollback({
      registrationStatus: builtConfirmation.registrationStatus,
      waitlistPosition: builtConfirmation.waitlistPosition,
      attendeeCount: builtConfirmation.attendeeCount,
      ...(builtConfirmation.totalCents !== undefined ? { totalCents: builtConfirmation.totalCents } : {}),
      ...(builtConfirmation.subtotalCents !== undefined ? { subtotalCents: builtConfirmation.subtotalCents } : {}),
      ...(builtConfirmation.discountAmountCents !== undefined ? { discountAmountCents: builtConfirmation.discountAmountCents } : {}),
      promoCode: builtConfirmation.promoCode,
      lineItems: builtConfirmation.lineItems,
      pricingDate: builtConfirmation.pricingDate,
    });
  }
  return {
    confirmation: builtConfirmation,
    pendingMessageIds: [...queuedMessages.pendingMessageIds, ...formNotifications.pendingMessageIds, ...teamPermissionMessageIds],
    registrantMessageIds: queuedMessages.registrantMessageIds,
    // The confirmation and staff copy that wait for the PDF; none for a waitlist notice (#1082).
    pdfMessageIds: isWaitlisted ? [] : queuedMessages.pendingMessageIds,
    formNotificationGroups: formNotifications.groups,
    eventId: form.eventId,
    registrationId: registration.id,
    replayed: false,
  };
}

const submitAttempts = 4;

/** Room for a submission to wait its turn at the gate: a few hundred simultaneous submissions at roughly 40 ms each. */
const submissionGateTimeoutMs = 30_000;

/** How long one submission waits for the gate before it gives up and asks the family to submit again (#920). */
const defaultSubmissionGateLockTimeoutMs = 25_000;

/**
 * The gate wait, in milliseconds. Production uses 25 s, under the 30 s transaction timeout so the lock gives up first.
 * `PUBLIC_SUBMISSION_GATE_LOCK_TIMEOUT_MS` lowers it for the real-database test only; anything that is not a whole number
 * from 1 to 25000 is ignored.
 */
function submissionGateLockTimeoutMs() {
  const override = Number(process.env.PUBLIC_SUBMISSION_GATE_LOCK_TIMEOUT_MS);
  return Number.isInteger(override) && override >= 1 && override <= defaultSubmissionGateLockTimeoutMs ? override : defaultSubmissionGateLockTimeoutMs;
}

const submissionBusyMessage = "Many people are registering right now. Please submit again. Your entries are kept.";

/**
 * Makes simultaneous individual registration submissions queue instead of abort (#920).
 *
 * Every submission to an event reads the event's attendee count, the form's capacity reservations, the meal plan and
 * its selections, the person directory and the message outbox, and then writes rows into the same ranges. Under
 * SERIALIZABLE two overlapping submissions therefore depend on each other both ways, and PostgreSQL cancels one with a
 * serialization failure: about 80% of ten simultaneous submissions on the first try, with or without meal tickets, and
 * enough to exhaust the retries below. Retrying cannot fix a stampede; queueing can.
 *
 * The lock is `LOCK TABLE "PublicSubmissionGate" IN EXCLUSIVE MODE`, the first statement of the transaction, because
 * a SERIALIZABLE transaction's snapshot is frozen when its first query starts. `pg_advisory_xact_lock` is a query:
 * the snapshot would be taken before the wait, the waiter would then read a world that excludes the submission it
 * waited for, and it would still be cancelled (measured: 80% first-try failures with an advisory lock first, 0% with
 * the table lock). `LOCK TABLE` waits without taking the snapshot, so a submission that waited reads everything the
 * earlier ones committed and conflicts with nobody. The table is never written; the lock goes at commit or rollback.
 *
 * Nothing else locks this table, so the gate cannot be part of a deadlock cycle; it is always the first thing a
 * submission takes (see docs/MEALS.md for the full order). Behavior is unchanged: the same reads and writes run, the same
 * unique indexes, capacity checks and ledger rows apply, and the SERIALIZABLE retry below stays as the backstop against
 * a conflict with a transaction that does not use the gate (an amendment, a staff order, a club submission).
 */
async function enterSubmissionGate(tx: Prisma.TransactionClient) {
  // The wait is bounded. `SET LOCAL` takes no snapshot, so the statements the database sees stay exactly
  // BEGIN / SET TRANSACTION ISOLATION LEVEL SERIALIZABLE / SET LOCAL lock_timeout / LOCK TABLE, with nothing in between
  // (verified with log_statement=all). Do not put any query before the LOCK.
  await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${submissionGateLockTimeoutMs()}ms'`);
  await tx.$executeRaw`LOCK TABLE "PublicSubmissionGate" IN EXCLUSIVE MODE`;
}

function retryableTransactionError(error: unknown) {
  return (
    isSerializationFailure(error)
    || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")
  ) || (
    error instanceof PromoCodeOperationError
    && error.code === "PROMO_CODE_CLAIM_CONFLICT"
  );
}

export async function submitPublicRegistration(
  eventSlug: string,
  formSlug: string,
  input: PublicRegistrationInput,
  now = new Date(),
  bulk?: BulkSubmissionContext,
  requestContext?: SubmissionRequestContext,
  /** Staff finishing a draft for the registrant (#1510); absent on every public, club and group submission. */
  staff?: StaffSubmitContext,
  /** Told when this call only replayed an earlier submission (same key), so it is not counted twice (#111). */
  onReplay?: () => void,
) {
  const prisma = getPrisma();
  // Read before any transaction opens (#1016): a read inside one would need a second pool connection.
  const [staffCopyEnabled, notifyApprovers, formNotificationsEnabled] = await Promise.all([
    isNotificationEnabled("NEW_REGISTRATION_STAFF_COPY"),
    isNotificationEnabled("TEAM_APPROVAL_REQUESTED"),
    isNotificationEnabled("REGISTRATION_FORM_NOTIFICATIONS"),
  ]);
  // Also before the transaction (#1097): which clubs the form's Club notifications route on still exist. One notification read, plus one organization read only
  // when some notification routes on a club. A club deleted between this read and the commit is accepted.
  const existingClubIds = formNotificationsEnabled
    ? await existingConditionClubIds(
      prisma,
      await prisma.registrationFormNotification.findMany({
        where: { conditionFieldKey: CLUB_CONDITION_KEY, form: { slug: formSlug, event: { slug: eventSlug } } },
        select: { conditionFieldKey: true, conditionValue: true },
      }),
    )
    : new Set<string>();
  for (let attempt = 0; attempt < submitAttempts; attempt += 1) {
    try {
      const result = await prisma.$transaction(
        (tx) => createPublicRegistrationTransaction(tx, eventSlug, formSlug, input, now, bulk, requestContext, { staffCopyEnabled, notifyApprovers, formNotificationsEnabled, existingClubIds }, staff ? { staff } : {}),
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          // A club or group may wait up to 5s on its location's row lock (#413); the
          // default 5s transaction timeout would expire before that wait ends. A submission that carries lodging
          // waits for the unit locks the same way (#199), so it gets the lodging transaction's room too. Every individual
          // submission may also wait its turn at the submission gate (#920), so it gets room for the whole queue.
          ...(bulk
            ? { timeout: locationTransactionTimeoutMs }
            : { timeout: Math.max(submissionGateTimeoutMs, lodgingTransactionTimeoutMs), maxWait: Math.max(submissionGateTimeoutMs, lodgingTransactionTimeoutMs) }),
        }
      );
      // #527: a registrant already on the Sterling Volunteers list is matched
      // now, after commit; best effort, never fails the submission.
      await refreshBackgroundCheckMatchesForRegistrations([result.registrationId]);
      // The registration PDF, made now that the transaction is over; a failure sends the messages without it (#1082).
      await attachRegistrationPdfAfterCommit({ eventId: result.eventId, registrationId: result.registrationId, messageIds: result.pdfMessageIds });
      // The form notifications get their filtered PDFs the same way, then are released with the rest (#1081).
      await finishFormNotificationsAfterSubmit({ eventId: result.eventId, registrationId: result.registrationId, groups: result.formNotificationGroups });
      let processed = {
        capturedIds: [] as string[],
        sentIds: [] as string[],
        failedIds: [] as string[],
        rescheduledIds: [] as string[],
        skippedIds: [] as string[],
      };
      try {
        processed = await processQueuedMessageIdsAfterCommit(
          result.pendingMessageIds
        );
      } catch (error) {
        logError("Confirmation processing failed after registration commit", error);
      }
      const registrantSent = result.registrantMessageIds.some((messageId) => (
        processed.sentIds.includes(messageId)
      ));
      const registrantCaptured = result.registrantMessageIds.some((messageId) => (
        processed.capturedIds.includes(messageId)
      ));
      const registrantFailed = result.registrantMessageIds.some((messageId) => (
        processed.failedIds.includes(messageId)
      ));
      bulk?.report?.({ replayed: result.replayed, waitlisted: result.confirmation.registrationStatus === "WAITLISTED" });
      if (bulk) bulk.registered?.(result.registrationId);
      if (result.replayed) onReplay?.();
      return {
        ...result.confirmation,
        // The submitter's own registration, for the profile review on the confirmation (#1512); ownership is still checked by sign-in.
        registrationId: result.registrationId,
        emailSent: registrantSent,
        notificationStatus: registrantCaptured
          ? "CAPTURED" as const
          : registrantSent
            ? "SENT" as const
            : registrantFailed
              ? "FAILED" as const
              : result.confirmation.notificationStatus,
      };
    } catch (error) {
      // Waited too long at the gate (SQLSTATE 55P03), or the transaction expired while queued (P2028): nothing was
      // written, so ask the family to submit again with their entries and idempotency key kept. Not retried here: another
      // full wait would not help (#920).
      if (!bulk && (isLockTimeoutError(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028"))) {
        throw new PublicRegistrationError("SUBMISSION_CONFLICT", submissionBusyMessage);
      }
      if (!retryableTransactionError(error)) throw error;
      if (attempt < submitAttempts - 1) await pauseBeforeRetry(attempt);
    }
  }
  throw new PublicRegistrationError("SUBMISSION_CONFLICT", "Another registration changed availability at the same time. Review the form and submit again.");
}

/**
 * Runs the whole public submit for `input` and rolls it back (#1510): the same validation, price windows, promo codes,
 * capacity and waitlist decision, in the same kind of Serializable transaction, and then nothing is kept. Nothing after the
 * commit runs (no PDF, notification, message processing or Sterling Volunteers match), because nothing commits. The caller
 * supplies a fresh random idempotency key, so a check never replays or is replayed.
 */
export async function checkPublicRegistration(
  eventSlug: string,
  formSlug: string,
  input: PublicRegistrationInput,
  now = new Date(),
): Promise<PublicRegistrationCheck> {
  const prisma = getPrisma();
  const notifications = { staffCopyEnabled: false, notifyApprovers: false, formNotificationsEnabled: false, existingClubIds: new Set<string>() };
  // The staff check never carries a draft token: drafts are not touched by a check.
  const { staffDraftToken: _ignored, ...checked } = input;
  void _ignored;
  for (let attempt = 0; attempt < submitAttempts; attempt += 1) {
    try {
      await prisma.$transaction(
        (tx) => createPublicRegistrationTransaction(tx, eventSlug, formSlug, checked, now, undefined, undefined, notifications, { checkOnly: true }),
        {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          timeout: Math.max(submissionGateTimeoutMs, lodgingTransactionTimeoutMs),
          maxWait: Math.max(submissionGateTimeoutMs, lodgingTransactionTimeoutMs),
        },
      );
      throw new Error("A check-only registration finished without rolling back.");
    } catch (error) {
      if (error instanceof CheckOnlyRollback) return error.result;
      if (isLockTimeoutError(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2028")) {
        throw new PublicRegistrationError("SUBMISSION_CONFLICT", submissionBusyMessage);
      }
      if (!retryableTransactionError(error)) throw error;
      if (attempt < submitAttempts - 1) await pauseBeforeRetry(attempt);
    }
  }
  throw new PublicRegistrationError("SUBMISSION_CONFLICT", "Another registration changed availability at the same time. Try the check again.");
}
