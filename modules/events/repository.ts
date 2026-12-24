import { eventBillsSponsoredPromoCodes } from "@/modules/promo-codes/church-sponsored";
import { sumChurchSponsoredPromoCents } from "@/modules/promo-codes/church-sponsored-repository";
import type { MembershipRecord } from "@/modules/access/authorization";
import { hasActiveUnionAdministratorGrant } from "@/modules/access/union-copy";
import { campHeritageEventWhere, findEffectiveMembership, hasActiveClubsAdministratorGrant, hasActiveYouthAdministratorGrant } from "@/modules/access/club-event-access";
import { Prisma } from "@prisma/client";
import { isLockTimeoutError } from "@/lib/prisma-errors";
import { getPrisma } from "@/lib/prisma";
import {
  activeRegistrationStatuses,
  calendarDateInEventTimeZone,
  evaluateEventRegistrationPhase,
  remainingEventCapacity,
} from "@/modules/events/lifecycle";
import { CLUB_EVENT_BILLING_MESSAGE, getEventPublishReadiness } from "@/modules/events/readiness";
import { loadRecommendedReadinessInputs, loadRequiredReadinessInputs } from "@/modules/events/readiness-inputs";
import { EventOperationError } from "@/modules/events/operation-error";
import { EventLifecycleError, transitionEventLifecycle } from "@/modules/events/lifecycle-repository";
import { isPublicState, type EventLifecycleStateName } from "@/modules/events/lifecycle-state";
import { collectEventReadinessWarnings } from "@/modules/events/readiness-warnings";
import type { EventSettingsInput } from "@/modules/events/schemas";
import { writeCreationModules, writeDefaultModules } from "@/modules/event-modules/defaults";
import { afterCreationModules, reprojectDebriefBatches } from "@/modules/event-debriefs/lifecycle";
import { assertMapSiteUsable } from "@/modules/events/map-site";
import { eventInstant, keepClockTime } from "@/modules/events/event-times";
import { creationModuleKeys, type EventModuleKey } from "@/modules/event-modules/catalog";
import { linkNewEventToCalendarEntry } from "@/modules/calendar/event-links";

export { EventOperationError } from "@/modules/events/operation-error";


export async function findActiveMembership(
  userId: string,
  eventId: string,
): Promise<MembershipRecord | null> {
  // The one membership lookup every event route and page hands to `requirePermission`. An active Clubs Administrator
  // holds EVENT_ADMIN on a club event here (#1643); see `modules/access/club-event-access.ts`.
  return findEffectiveMembership(getPrisma(), userId, eventId);
}

/** Where the account's own staff assignments and, for an active Clubs Administrator, every club event, put an event in a list (#1643). */
export async function eventAccessFilter(userId: string, isSystemAdmin: boolean, clubEvents: "include" | "exclude") {
  if (isSystemAdmin) return {};
  // A Union Admin (#2365) gets every event; like the others, not in the "own staff events only" list.
  if (clubEvents === "include" && await hasActiveUnionAdministratorGrant(userId)) return { isBillingContainer: false };
  const own = { memberships: { some: { userId, status: "ACTIVE" as const } } };
  const clubAdministrator = clubEvents === "include" && await hasActiveClubsAdministratorGrant(userId);
  // A Youth Admin also gets every event held at Camp Heritage; like club events, they stay out of the "own staff events only" list.
  const youthAdministrator = clubEvents === "include" && await hasActiveYouthAdministratorGrant(userId);
  if (!clubAdministrator && !youthAdministrator) return own;
  return { OR: [own, ...(clubAdministrator ? [{ audience: "CLUB" as const }] : []), ...(youthAdministrator ? [campHeritageEventWhere] : [])] };
}

/**
 * The events an account may open. Archived events (#635) are left out unless
 * `archived: "include"` asks for them: every picker, switcher, default choice
 * and listing calls this with the default, so an archived event can only come
 * back through an explicit choice (the Archived events list, or a direct link
 * to the event that `resolveEventContext` resolves).
 *
 * An active Clubs Administrator also gets every club event (#1643). `clubEvents: "exclude"` leaves those out, for the one
 * caller that wants only the account's own staff assignments: where sign-in lands (their home stays Club administration).
 */
export async function listEventsForUser(
  userId: string,
  isSystemAdmin: boolean,
  options: { archived?: "exclude" | "include"; clubEvents?: "include" | "exclude" } = {},
) {
  const membershipFilter = await eventAccessFilter(userId, isSystemAdmin, options.clubEvents ?? "include");
  return getPrisma().event.findMany({
    where: options.archived === "include" ? membershipFilter : { ...membershipFilter, archivedAt: null },
    orderBy: { startsAt: "asc" },
    select: {
      id: true,
      archivedAt: true,
      /** The hidden Conference club orders billing event (#1688): pickers that list archived events leave it out. */
      isBillingContainer: true,
      lifecycleState: true,
      slug: true,
      name: true,
      startsAt: true,
      endsAt: true,
      timezone: true,
      location: true,
      capacity: true,
      isPublished: true,
      registrationOpensOn: true,
      registrationClosesOn: true,
      waitlistEnabled: true,
      collectsShirtSizes: true,
      checksAdultBackgrounds: true,
      hostedPaymentLinkEnabled: true,
      attendeeEditPolicy: true,
      billingMode: true,
      audience: true,
      seminarPreferenceClosesOn: true,
      seminarPreferenceSelfServiceLocked: true,
      autoPromoteWaitlist: true,
      publicInfoUrl: true,
      supportContact: true,
    },
  });
}

/**
 * Lodging fields are optional on the wire, and the two callers need opposite
 * readings of an omission.
 *
 * On create there is nothing to preserve, so an absent field is stored as "this
 * event books no rooms". On update an absent field must be left untouched: a
 * stale browser tab or an older API client saving an unrelated setting would
 * otherwise erase lodging it never knew existed. Prisma skips `undefined`
 * fields, so omitting the key entirely is what preserves the stored value —
 * whereas an explicit `null`, which staff clearing the input produces, still
 * writes the clear.
 */
type EventLodgingInput = Pick<
  EventSettingsInput,
  | "hotelName"
  | "hotelBookingUrl"
  | "hotelPhone"
  | "hotelGroupName"
  | "hotelRate"
  | "hotelInstructions"
>;

const LODGING_FIELDS = [
  "hotelName",
  "hotelBookingUrl",
  "hotelPhone",
  "hotelGroupName",
  "hotelRate",
  "hotelInstructions",
] as const satisfies readonly (keyof EventLodgingInput)[];

function lodgingCreateData(input: EventLodgingInput) {
  return Object.fromEntries(
    LODGING_FIELDS.map((field) => [field, input[field] ?? null]),
  ) as Record<keyof EventLodgingInput, string | null>;
}

function lodgingUpdateData(input: EventLodgingInput) {
  return Object.fromEntries(
    LODGING_FIELDS
      .filter((field) => input[field] !== undefined)
      .map((field) => [field, input[field] ?? null]),
  ) as Partial<Record<keyof EventLodgingInput, string | null>>;
}

/** The featured columns a save changes (#1218); a field the request leaves out keeps its stored value. */
function featuredUpdateData(input: Pick<EventSettingsInput, "featured" | "featuredOrder" | "featureUntil">) {
  return {
    ...(input.featured !== undefined ? { featured: input.featured } : {}),
    ...(input.featuredOrder !== undefined ? { featuredOrder: input.featuredOrder } : {}),
    ...(input.featureUntil !== undefined ? { featureUntil: input.featureUntil } : {}),
  };
}

export async function getEventSettings(eventId: string) {
  const prisma = getPrisma();
  const [event, publishedForms, paymentInstructions] = await Promise.all([
    prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        slug: true,
        startsAt: true,
        endsAt: true,
        timezone: true,
        location: true,
        mapSiteOrganizationId: true,
        capacity: true,
        publicInfoUrl: true,
        supportContact: true,
        tagline: true,
        subtitle: true,
        helpEmail: true,
        hubTitle: true,
        hubIntro: true,
        refundPolicy: true,
        hotelName: true,
        hotelBookingUrl: true,
        hotelPhone: true,
        hotelGroupName: true,
        hotelRate: true,
        hotelInstructions: true,
        isPublished: true,
        archivedAt: true,
        showOnCalendar: true,
        registrationOpensOn: true,
        registrationClosesOn: true,
        paymentDueOn: true,
        waitlistEnabled: true,
        collectsShirtSizes: true,
        checksAdultBackgrounds: true,
        hostedPaymentLinkEnabled: true,
        attendeeEditPolicy: true,
        billingMode: true,
        audience: true,
        seminarPreferenceClosesOn: true,
        seminarPreferenceSelfServiceLocked: true,
        autoPromoteWaitlist: true,
        featured: true,
        featuredOrder: true,
        featureUntil: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.registrationForm.findMany({
      where: {
        eventId,
        versions: { some: { status: "PUBLISHED" } },
      },
      orderBy: [{ name: "asc" }, { createdAt: "asc" }],
      select: {
        id: true,
        name: true,
        slug: true,
      },
    }),
    prisma.eventPaymentInstructionVersion.findFirst({
      where: { eventId },
      orderBy: { versionNumber: "desc" },
      select: { instructions: true, versionNumber: true },
    }),
  ]);
  if (!event) return null;
  const publishedFormCount = publishedForms.length;
  // The required items' data (#1408): the saved central sender and the attendee types, loaded by the same code the
  // publish gate uses, plus whether a cancellation policy is in effect (the rule attendees see).
  const [requiredInputs, recommendedInputs] = await Promise.all([
    loadRequiredReadinessInputs(prisma, eventId),
    loadRecommendedReadinessInputs(prisma, eventId),
  ]);
  const view = {
    id: event.id,
    name: event.name,
    slug: event.slug,
    startsOn: calendarDateInEventTimeZone(event.startsAt, event.timezone),
    endsOn: calendarDateInEventTimeZone(event.endsAt, event.timezone),
    timezone: event.timezone,
    location: event.location,
    mapSiteOrganizationId: event.mapSiteOrganizationId,
    capacity: event.capacity,
    publicInfoUrl: event.publicInfoUrl,
    supportContact: event.supportContact,
    tagline: event.tagline,
    subtitle: event.subtitle,
    helpEmail: event.helpEmail,
    hubTitle: event.hubTitle,
    hubIntro: event.hubIntro,
    refundPolicy: event.refundPolicy,
    hotelName: event.hotelName,
    hotelBookingUrl: event.hotelBookingUrl,
    hotelPhone: event.hotelPhone,
    hotelGroupName: event.hotelGroupName,
    hotelRate: event.hotelRate,
    hotelInstructions: event.hotelInstructions,
    approvedPaymentInstructions: paymentInstructions?.instructions ?? null,
    isPublished: event.isPublished,
    archivedAt: event.archivedAt?.toISOString() ?? null,
    showOnCalendar: event.showOnCalendar,
    registrationOpensOn: event.registrationOpensOn,
    registrationClosesOn: event.registrationClosesOn,
    paymentDueOn: event.paymentDueOn,
    waitlistEnabled: event.waitlistEnabled,
    collectsShirtSizes: event.collectsShirtSizes,
    checksAdultBackgrounds: event.checksAdultBackgrounds,
    hostedPaymentLinkEnabled: event.hostedPaymentLinkEnabled,
    attendeeEditPolicy: event.attendeeEditPolicy,
    billingMode: event.billingMode,
    audience: event.audience,
    seminarPreferenceClosesOn: event.seminarPreferenceClosesOn,
    seminarPreferenceSelfServiceLocked:
      event.seminarPreferenceSelfServiceLocked,
    autoPromoteWaitlist: event.autoPromoteWaitlist,
    featured: event.featured,
    featuredOrder: event.featuredOrder,
    featureUntil: event.featureUntil,
    publishedFormCount,
    publishedForms,
    ...requiredInputs,
    ...recommendedInputs,
    createdAt: event.createdAt.toISOString(),
    updatedAt: event.updatedAt.toISOString(),
  };
  return {
    ...view,
    readiness: getEventPublishReadiness(view, publishedFormCount),
    warnings: await collectEventReadinessWarnings(prisma, eventId, event.billingMode),
  };
}

type EventSettingsView = NonNullable<Awaited<ReturnType<typeof getEventSettings>>>;
/** The settings record; `mapSiteOrganizationId` (#1212) is optional on the type so a record without a map pin reads as none. */
export type EventSettingsRecord = Omit<EventSettingsView, "mapSiteOrganizationId"> & { mapSiteOrganizationId?: string | null };

export async function createEvent(
  input: EventSettingsInput,
  actorUserId: string,
  /** Set when the event is set up from a calendar item (#445): the item is linked and its description carried over. */
  options: {
    calendarEntryId?: string;
    /** The modules chosen on the features step (#965); absent is the step skipped, so the audience's defaults. */
    modules?: readonly EventModuleKey[];
    /** The calendar choice from the features step (#965); absent keeps the column's default (on). */
    showOnCalendar?: boolean;
  } = {},
) {
  const audience = input.audience ?? "GENERAL";
  const eventId = await getPrisma().$transaction(async (tx) => {
    const platform = await tx.platformSettings.upsert({
      where: { id: "platform" },
      update: {},
      create: { id: "platform" },
      select: { defaultAttendeeEditPolicy: true },
    });
    await assertMapSiteUsable(tx, input.mapSiteOrganizationId);
    const event = await tx.event.create({
      data: {
        name: input.name,
        slug: input.slug,
        startsAt: eventInstant(input.startsOn, input.startTime, input.timezone),
        endsAt: eventInstant(input.endsOn, input.endTime, input.timezone),
        timezone: input.timezone,
        location: input.location,
        mapSiteOrganizationId: input.mapSiteOrganizationId ?? null,
        capacity: input.capacity,
        publicInfoUrl: input.publicInfoUrl,
        supportContact: input.supportContact,
        tagline: input.tagline ?? null,
        subtitle: input.subtitle ?? null,
        helpEmail: input.helpEmail ?? null,
        hubTitle: input.hubTitle ?? null,
        hubIntro: input.hubIntro ?? null,
        refundPolicy: input.refundPolicy ?? null,
        ...lodgingCreateData(input),
        // Every new event starts as a draft (#471); only `publishEvent` publishes.
        isPublished: false,
        registrationOpensOn: input.registrationOpensOn,
        registrationClosesOn: input.registrationClosesOn,
        paymentDueOn: input.paymentDueOn ?? null,
        waitlistEnabled: input.waitlistEnabled,
        collectsShirtSizes: input.collectsShirtSizes,
        checksAdultBackgrounds: input.checksAdultBackgrounds,
        hostedPaymentLinkEnabled: input.hostedPaymentLinkEnabled,
        attendeeEditPolicy: platform.defaultAttendeeEditPolicy,
        ...(input.ageOfMajority !== undefined ? { ageOfMajority: input.ageOfMajority } : {}),
        billingMode: input.billingMode,
        audience,
        seminarPreferenceClosesOn: input.seminarPreferenceClosesOn,
        seminarPreferenceSelfServiceLocked:
          input.seminarPreferenceSelfServiceLocked,
        autoPromoteWaitlist: input.autoPromoteWaitlist,
        ...(options.showOnCalendar === undefined ? {} : { showOnCalendar: options.showOnCalendar }),
      },
    });
    await tx.eventMembership.create({
      data: {
        eventId: event.id,
        userId: actorUserId,
        role: "EVENT_ADMIN",
        status: "ACTIVE",
      },
    });
    // The chosen modules are written in the creating transaction (#965), so the event and its switches exist together or not at all.
    await writeCreationModules(tx, event.id, audience, options.modules);
    await afterCreationModules(tx, { eventId: event.id, moduleKeys: creationModuleKeys(audience, options.modules), actorUserId });
    // In the same transaction: an item that can't be linked any more fails the whole creation, leaving no event behind.
    if (options.calendarEntryId) {
      await linkNewEventToCalendarEntry(tx, { entryId: options.calendarEntryId, eventId: event.id, actorUserId });
    }
    if (input.approvedPaymentInstructions) {
      await tx.eventPaymentInstructionVersion.create({
        data: {
          eventId: event.id,
          versionNumber: 1,
          instructions: input.approvedPaymentInstructions,
          approvedByUserId: actorUserId,
        },
      });
    }
    await tx.auditLog.create({
      data: {
        eventId: event.id,
        actorUserId,
        action: "EVENT_CREATED",
        entityType: "Event",
        entityId: event.id,
        correlationId: crypto.randomUUID(),
        summary: `Created event draft: ${event.name}.`,
        // The initial audience (#481) is recorded, since it decides whether
        // the event gets club features at all.
        metadata: {
          slug: event.slug,
          audience: event.audience,
          ...(options.calendarEntryId ? { calendarEntryId: options.calendarEntryId } : {}),
          // The features the event started with (#965): module keys and the calendar choice, no personal data.
          featuresChosen: options.modules !== undefined,
          modules: creationModuleKeys(audience, options.modules),
          showOnCalendar: event.showOnCalendar,
        },
      },
    });
    return event.id;
  });
  return getEventSettings(eventId);
}

/**
 * Publishing and unpublishing are their own actions (#471), never a side
 * effect of this save: `isPublished` is not part of the settings input and
 * is deliberately left out of the update below, so a save that races a
 * publish or unpublish can never write a stale value back over it. Toggling
 * it requires `publishEvent` or `unpublishEvent` below, each with its own
 * readiness check (publish) and audit entry.
 */
export async function updateEventSettings(
  eventId: string,
  input: EventSettingsInput,
  actorUserId: string,
  /**
   * The first and last day the form was loaded with. When given and the stored dates differ (they were updated from the
   * calendar banner while the form was open), nothing is saved. Only the dates are guarded: other writes to the event
   * (the general registration link, a calendar setting, and so on) never conflict with a settings save.
   */
  options: { expectedStartsOn?: string; expectedEndsOn?: string } = {},
) {
  const prisma = getPrisma();
  try {
  await prisma.$transaction(async (tx) => {
    // Same lock a church-sponsor link takes (#545), so a link and a billing
    // or audience change cannot both pass their checks. NO KEY UPDATE does
    // not conflict with the FOR KEY SHARE lock registration and adjustment
    // inserts take on the event, so a save cannot stall registrations or
    // deadlock with a promo claim. Only the lock wait is bounded.
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
    await tx.$queryRaw`SELECT "id" FROM "Event" WHERE "id" = ${eventId} FOR NO KEY UPDATE`;
    await tx.$executeRawUnsafe("SET LOCAL lock_timeout = 0");
    const [current, currentPaymentInstructions] = await Promise.all([
      tx.event.findUnique({
        where: { id: eventId },
        select: {
          name: true,
          slug: true,
          startsAt: true,
          endsAt: true,
          timezone: true,
          location: true,
          mapSiteOrganizationId: true,
          capacity: true,
          publicInfoUrl: true,
          supportContact: true,
          tagline: true,
          subtitle: true,
          helpEmail: true,
          hubTitle: true,
          hubIntro: true,
          refundPolicy: true,
          hotelName: true,
          hotelBookingUrl: true,
          hotelPhone: true,
          hotelGroupName: true,
          hotelRate: true,
          hotelInstructions: true,
          isPublished: true,
          registrationOpensOn: true,
          registrationClosesOn: true,
          paymentDueOn: true,
          waitlistEnabled: true,
          collectsShirtSizes: true,
          checksAdultBackgrounds: true,
          hostedPaymentLinkEnabled: true,
          attendeeEditPolicy: true,
          billingMode: true,
          audience: true,
          seminarPreferenceClosesOn: true,
          seminarPreferenceSelfServiceLocked: true,
          autoPromoteWaitlist: true,
          featured: true,
          featuredOrder: true,
          featureUntil: true,
        },
      }),
      tx.eventPaymentInstructionVersion.findFirst({
        where: { eventId },
        orderBy: { versionNumber: "desc" },
        select: { instructions: true, versionNumber: true },
      }),
    ]);
    if (!current) {
      throw new EventOperationError("EVENT_NOT_FOUND", "That event no longer exists.");
    }
    // Stale-write guard (#445): the form carries the dates it was loaded with. If they changed since (updated from the
    // calendar banner), saving would write the old dates back over the new ones. Checked under the row lock above.
    if (
      (options.expectedStartsOn !== undefined && options.expectedStartsOn !== calendarDateInEventTimeZone(current.startsAt, current.timezone))
      || (options.expectedEndsOn !== undefined && options.expectedEndsOn !== calendarDateInEventTimeZone(current.endsAt, current.timezone))
    ) {
      throw new EventOperationError(
        "EVENT_CHANGED",
        "This event's dates changed after you opened the page (for example, they were updated from the calendar). Nothing was saved. Reload the page to see the current dates, then make your change again.",
      );
    }
    // An update without an audience keeps the stored one (#481 review), so a
    // stale client can't silently reset a CLUB event to GENERAL.
    const audience = input.audience ?? current.audience;
    // Only a changed pin is checked, so an event whose old site has since been deactivated can still save its other settings (#1212).
    if (input.mapSiteOrganizationId !== undefined && input.mapSiteOrganizationId !== current.mapSiteOrganizationId) {
      await assertMapSiteUsable(tx, input.mapSiteOrganizationId);
    }
    // A church is billed for sponsored promo codes only on a GENERAL,
    // attendee-paid event (#545). Leaving that would bill it twice or strand
    // its lines, so the sponsors must be unlinked first.
    if (!eventBillsSponsoredPromoCodes({ audience, billingMode: input.billingMode })) {
      const sponsored = await tx.promoCode.count({
        where: { eventId, sponsoringOrganizationId: { not: null } },
      });
      if (sponsored > 0) {
        throw new EventOperationError(
          "EVENT_HAS_SPONSORED_PROMO_CODES",
          "Unlink the church sponsors from this event's promo codes first. A church can sponsor codes only on a general event paid by attendees, and a sponsored code that has been used can't be unlinked, so an event with used sponsored codes stays general and attendee-paid.",
        );
      }
    }
    // A published event can't be switched into CLUB + attendee-pay (#565):
    // directors would lose it. Legacy mismatches are left as they are, and an
    // unpublished event may be saved with the mix (publishing is what blocks).
    if (
      current.isPublished &&
      audience === "CLUB" &&
      input.billingMode === "ATTENDEE_PAY" &&
      (audience !== current.audience || input.billingMode !== current.billingMode)
    ) {
      throw new EventOperationError("EVENT_NOT_READY", CLUB_EVENT_BILLING_MESSAGE);
    }
    await tx.event.update({
      where: { id: eventId },
      data: {
        name: input.name,
        slug: input.slug,
        // Dates move, the clock time stays (#1406).
        startsAt: keepClockTime(current.startsAt, current.timezone, input.startsOn, input.timezone),
        endsAt: keepClockTime(current.endsAt, current.timezone, input.endsOn, input.timezone),
        timezone: input.timezone,
        location: input.location,
        // Absent keeps the stored site; null removes the pin (#1212).
        ...(input.mapSiteOrganizationId !== undefined ? { mapSiteOrganizationId: input.mapSiteOrganizationId } : {}),
        capacity: input.capacity,
        publicInfoUrl: input.publicInfoUrl,
        supportContact: input.supportContact,
        // Absent keeps the stored value; an explicit null clears it.
        tagline: input.tagline,
        subtitle: input.subtitle,
        helpEmail: input.helpEmail,
        hubTitle: input.hubTitle,
        hubIntro: input.hubIntro,
        refundPolicy: input.refundPolicy,
        ...lodgingUpdateData(input),
        // No `isPublished` here, on purpose (#471): see the function doc above.
        registrationOpensOn: input.registrationOpensOn,
        registrationClosesOn: input.registrationClosesOn,
        ...(input.paymentDueOn !== undefined ? { paymentDueOn: input.paymentDueOn } : {}),
        waitlistEnabled: input.waitlistEnabled,
        collectsShirtSizes: input.collectsShirtSizes,
        checksAdultBackgrounds: input.checksAdultBackgrounds,
        hostedPaymentLinkEnabled: input.hostedPaymentLinkEnabled,
        attendeeEditPolicy: input.attendeeEditPolicy,
        ...(input.ageOfMajority !== undefined ? { ageOfMajority: input.ageOfMajority } : {}),
        billingMode: input.billingMode,
        audience,
        seminarPreferenceClosesOn: input.seminarPreferenceClosesOn,
        seminarPreferenceSelfServiceLocked:
          input.seminarPreferenceSelfServiceLocked,
        autoPromoteWaitlist: input.autoPromoteWaitlist,
        ...featuredUpdateData(input),
      },
    });
    // Switching an event to CLUB is a deliberate act (#741): it gets the club
    // modules, even one a system administrator had switched off. Switching away
    // from CLUB removes nothing.
    if (audience === "CLUB" && current.audience !== "CLUB") await writeDefaultModules(tx, eventId, "CLUB");
    // The debrief's emails follow the event's end date and zone (#1679); nothing is read unless one of them moved.
    if (input.timezone !== current.timezone || keepClockTime(current.endsAt, current.timezone, input.endsOn, input.timezone).getTime() !== current.endsAt.getTime()) {
      await reprojectDebriefBatches(tx, eventId);
    }
    const requestedInstructions = input.approvedPaymentInstructions;
    const previousInstructions = currentPaymentInstructions?.instructions ?? null;
    if (requestedInstructions !== undefined && requestedInstructions !== previousInstructions) {
      await tx.eventPaymentInstructionVersion.create({
        data: {
          eventId,
          versionNumber: (currentPaymentInstructions?.versionNumber ?? 0) + 1,
          instructions: requestedInstructions,
          approvedByUserId: actorUserId,
        },
      });
    }
    const featuredBefore = { featured: current.featured, featuredOrder: current.featuredOrder, featureUntil: current.featureUntil };
    const featuredAfter = { ...featuredBefore, ...featuredUpdateData(input) };
    if (JSON.stringify(featuredBefore) !== JSON.stringify(featuredAfter)) {
      // Its own entry (#1218), so "who featured this and when" is one filter, with the old and new values beside it.
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId,
          action: "EVENT_FEATURED_CHANGED",
          entityType: "Event",
          entityId: eventId,
          correlationId: crypto.randomUUID(),
          summary: featuredAfter.featured === featuredBefore.featured
            ? `Changed how ${input.name} is featured on the public site.`
            : featuredAfter.featured ? `Featured ${input.name} on the public site.` : `Stopped featuring ${input.name} on the public site.`,
          metadata: { before: featuredBefore, after: featuredAfter },
        },
      });
    }
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "EVENT_SETTINGS_UPDATED",
        entityType: "Event",
        entityId: eventId,
        correlationId: crypto.randomUUID(),
        summary: `Updated event settings: ${input.name}.`,
        metadata: { before: current, after: { ...input, audience } },
      },
    });
  });
  } catch (error) {
    if (isLockTimeoutError(error) || (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034")) {
      throw new EventOperationError(
        "EVENT_BUSY",
        "This event is being changed by someone else right now. Nothing was saved; try again in a moment.",
      );
    }
    throw error;
  }
  return getEventSettings(eventId);
}

/**
 * Publishing is its own action (#471), gated by the same readiness checklist
 * the settings form always showed (checked against the saved event), but no
 * longer reachable by saving that form. It is a lifecycle transition to
 * PUBLISHED (#156), so the stored state and `isPublished` move together.
 * Idempotent under concurrency: the event row is locked, an event that is
 * already public (in any public state) is left alone, and the audit entry is
 * written only by the one request that actually changed it, so a doubled
 * click or a race with another tab never errors or double-audits. Callers
 * have already required CONFIGURE_EVENT.
 */
export async function publishEvent(eventId: string, actorUserId: string) {
  await runLegacyTransition({ eventId, actorUserId, toState: "PUBLISHED", alreadyDone: isPublicState });
  return getEventSettings(eventId);
}

/**
 * Unpublish is its own action (#471), confirmed in-page rather than folded
 * into a settings save: it names the event and warns that every public
 * registration form closes immediately, since that's the whole effect.
 * Idempotent under concurrency the same way as `publishEvent`. An event that is in
 * progress, complete, in financial reconciliation or closed is refused
 * with a 409 instead of being taken off the public site.
 */
export async function unpublishEvent(eventId: string, actorUserId: string) {
  await runLegacyTransition({ eventId, actorUserId, toState: "DRAFT", alreadyDone: (state) => !isPublicState(state) });
  return getEventSettings(eventId);
}

async function runLegacyTransition(input: {
  eventId: string;
  actorUserId: string;
  toState: EventLifecycleStateName;
  alreadyDone: (state: EventLifecycleStateName) => boolean;
}) {
  try {
    await transitionEventLifecycle({
      eventId: input.eventId,
      toState: input.toState,
      // The routes require CONFIGURE_EVENT before calling, which is the permission these transitions declare.
      actor: { userId: input.actorUserId, permissions: ["CONFIGURE_EVENT"] },
      legacy: { alreadyDone: input.alreadyDone },
    });
  } catch (error) {
    if (error instanceof EventLifecycleError) throw new EventOperationError("EVENT_LIFECYCLE_REFUSED", error.message);
    throw error;
  }
}

export async function getEventOverview(eventId: string) {
  const prisma = getPrisma();
  const [event, registrations, attendeeCount, checkedInCount] = await Promise.all([
    prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        slug: true,
        name: true,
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
        collectsShirtSizes: true,
        checksAdultBackgrounds: true,
        autoPromoteWaitlist: true,
        billingMode: true,
      },
    }),
    prisma.registration.findMany({
      where: { eventId, status: { in: [...activeRegistrationStatuses] } },
      select: {
        totalAmount: true,
        groupRegistration: { select: { id: true } },
        payments: {
          where: { status: "SUCCEEDED" },
          select: { amount: true, refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } } },
        },
      },
    }),
    prisma.registrationAttendee.count({
      where: {
        eventId,
        registration: { status: { in: [...activeRegistrationStatuses] } },
        countsForEvent: true,
      },
    }),
    prisma.checkIn.count({
      where: {
        eventId,
        undoneAt: null,
        attendee: { registration: { status: { in: [...activeRegistrationStatuses] } } },
      },
    }),
  ]);

  if (!event) return null;

  // A church-billed event (#409) never has attendee balances: its recorded
  // totals are what churches owe, billed after the event, so they count as
  // billed to churches rather than as outstanding or pending payment.
  const isDeferredOrganizationBilling = event.billingMode === "DEFERRED_ORGANIZATION_INVOICE";
  let outstandingCents = 0;
  let pendingPaymentCount = 0;
  let churchBilledCents = 0;
  // Group registrations (#650) are billed to their contact, never to a church,
  // so their totals stay out of churchBilledCents.
  let groupBilledCents = 0;
  for (const registration of registrations) {
    if (isDeferredOrganizationBilling) {
      const cents = Math.max(Math.round(Number(registration.totalAmount) * 100), 0);
      if (registration.groupRegistration) groupBilledCents += cents;
      else churchBilledCents += cents;
      continue;
    }
    const paid = registration.payments.reduce((paymentTotal, payment) => {
      const refunded = payment.refunds.reduce(
        (refundTotal, refund) => refundTotal + Math.round(Number(refund.amount) * 100),
        0,
      );
      return paymentTotal + Math.round(Number(payment.amount) * 100) - refunded;
    }, 0);
    const balance = Math.max(Math.round(Number(registration.totalAmount) * 100) - paid, 0);
    outstandingCents += balance;
    if (balance > 0) pendingPaymentCount += 1;
  }

  return {
    event,
    metrics: {
      registrations: registrations.length,
      people: attendeeCount,
      checkedIn: checkedInCount,
      expected: Math.max(attendeeCount - checkedInCount, 0),
      pendingPaymentCount,
      outstandingCents,
      isDeferredOrganizationBilling,
      churchBilledCents,
      groupBilledCents,
      // Discounts from church-sponsored promo codes billed to churches on a
      // GENERAL attendee-paid event (#545); 0 on any event that already bills
      // churches, so a church is never billed twice.
      churchSponsoredCents: await sumChurchSponsoredPromoCents(eventId, prisma),
      waitlistedRegistrations: await prisma.registrationWaitlistEntry.count({
        where: { eventId, status: "WAITING" },
      }),
    },
    lifecycle: {
      phase: evaluateEventRegistrationPhase(event),
      remainingSpots: remainingEventCapacity(event.capacity, attendeeCount),
    },
  };
}

export async function getEventLifecycle(eventId: string, now = new Date()) {
  const prisma = getPrisma();
  const [event, occupied, waiting] = await Promise.all([
    prisma.event.findUnique({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        timezone: true,
        capacity: true,
        isPublished: true,
        archivedAt: true,
        lifecycleState: true,
        registrationOpensOn: true,
        registrationClosesOn: true,
        waitlistEnabled: true,
        collectsShirtSizes: true,
        checksAdultBackgrounds: true,
        autoPromoteWaitlist: true,
      },
    }),
    prisma.registrationAttendee.count({
      where: {
        eventId,
        registration: { status: { in: [...activeRegistrationStatuses] } },
        countsForEvent: true,
      },
    }),
    prisma.registrationWaitlistEntry.count({ where: { eventId, status: "WAITING" } }),
  ]);
  if (!event) return null;
  return {
    ...event,
    phase: evaluateEventRegistrationPhase(event, now),
    occupied,
    remainingSpots: remainingEventCapacity(event.capacity, occupied),
    waiting,
  };
}

/** Just the slug, for callers that only need a file name. Null when the event does not exist. */
export async function findEventSlug(eventId: string) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { slug: true },
  });
  return event?.slug ?? null;
}

/**
 * Whether the event's registrations are billed after the event (#2017, #2031): a club event, or a general event billed to
 * a church or school (`DEFERRED_ORGANIZATION_INVOICE`, such as Outdoor School or the Music Festival). Nothing is paid
 * when they register, so their registrations stay Submitted, and the Attendee list, its exports and the kitchen report
 * start with Submitted and Confirmed. Only the default statuses read this; access rules still ask `isClubAudienceEvent`.
 */
export async function isBilledLaterEvent(eventId: string) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { audience: true, billingMode: true },
  });
  return event?.audience === "CLUB" || event?.billingMode === "DEFERRED_ORGANIZATION_INVOICE";
}

/** Whether the event is for clubs (CLUB audience). Unknown events read as not a club event. */
export async function isClubAudienceEvent(eventId: string) {
  const event = await getPrisma().event.findUnique({
    where: { id: eventId },
    select: { audience: true },
  });
  return event?.audience === "CLUB";
}
