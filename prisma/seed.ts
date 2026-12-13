import {
  AnnouncementPriority,
  AnnouncementStatus,
  EventPermission,
  EventRole,
  EventTemplateStatus,
  Prisma,
  ImportRunStatus,
  MembershipStatus,
  PaymentMethod,
  PaymentStatus,
  PrismaClient,
  RefundStatus,
  InformationFormFillAccess,
  InformationFormScope,
  InformationFormStatus,
  InformationFormVersionStatus,
  RegistrationFormStatus,
  RegistrationStatus,
} from "@prisma/client";
import { normalizeOrganizationName } from "../modules/organizations/domain";
import { rolePermissions } from "../modules/access/permissions";
import { hashPassword } from "../modules/access/passwords";
import { formTemplates } from "../modules/forms/definition";
import { parseInformationFormDefinition } from "../modules/information-forms/definition";
import { starterDescription, starterEventTemplates, starterPayload } from "../modules/event-templates/starters";
import { assertLocalDatabase } from "../scripts/support/local-only-guard";

/**
 * Fictitious demo data for local work and CI. It writes fabricated events,
 * people, registrations, payments and a refund, and gives every account one
 * shared password that is published in the README — none of which belongs in a
 * real database. The guard below is modelled on `scripts/refresh-local-demo.ts`.
 *
 * The supported way to reach a first real administrator is `npm run admin:create`.
 */

assertLocalDatabase(process.env, "seed fictitious demo data");

const prisma = new PrismaClient();
const localPassword = "IMSDA-Local-2026!";

async function seedCredential(userId: string) {
  const passwordHash = await hashPassword(localPassword);
  await prisma.authCredential.upsert({
    where: { userId },
    update: { passwordHash, passwordUpdatedAt: new Date(), failedAttempts: 0, lockedUntil: null, disabledAt: null },
    create: { userId, passwordHash },
  });
}

/**
 * `HouseholdMember` no longer has a `(householdId, personId)` unique index —
 * a person can leave and later rejoin the same household, so the database
 * only rules out two *overlapping* memberships. This keeps seeding
 * idempotent without that index: it reuses (and updates) the still-open
 * membership if one exists, and otherwise opens a new one.
 */
async function upsertActiveHouseholdMember(
  householdId: string,
  personId: string,
  data: { relationship?: string; canManage?: boolean },
) {
  const existing = await prisma.householdMember.findFirst({
    where: { householdId, personId, effectiveTo: null },
  });
  if (existing) {
    return prisma.householdMember.update({
      where: { id: existing.id },
      data: { relationship: data.relationship ?? existing.relationship, canManage: data.canManage ?? existing.canManage },
    });
  }
  return prisma.householdMember.create({
    data: {
      householdId,
      personId,
      relationship: data.relationship,
      canManage: data.canManage ?? false,
      effectiveFrom: new Date(),
    },
  });
}

async function main() {
  // The sample site's branding (#2026), for development and CI only (the seed never runs in production). A conference's
  // own values are set in Platform settings. Older migrations still write the IMSDA values into the row on a fresh
  // database, so a new conference's setup step (part 4) clears them. Set on create and on update, because the row can
  // already exist by the time the seed runs.
  const sampleBranding = {
    organizationName: "Iowa-Missouri Conference of Seventh-day Adventists",
    shortName: "Iowa-Missouri Conference",
    productName: "IMAdventist",
    productDescriptor: "Events & Club Ministry",
    regionLine: "Iowa and Missouri",
    youthOfficeMailingAddress: "Youth Department, PO Box 65665, West Des Moines, IA 50265",
    conferenceAbbreviation: "IA-MO",
    publicWebsiteUrl: "https://imsda.org",
    clubHelpEmail: "youth@imsda.org",
    emailHelpEmail: "support@imsda.org",
    emailHelpPhone: "(515) 223-1197",
  };
  await prisma.platformSettings.upsert({
    where: { id: "platform" },
    update: sampleBranding,
    create: {
      id: "platform",
      defaultSenderName: "IMSDA Events",
      emailHeaderName: "IMSDA Events",
      emailClubHeaderName: "IMSDA Events",
      ...sampleBranding,
    },
  });

  // Health record retention periods (#2139): the defaults the code has always used; a system administrator edits them.
  await prisma.healthRetentionSettings.upsert({ where: { id: "health-retention" }, update: {}, create: { id: "health-retention" } });

  const admin = await prisma.user.upsert({
    where: { email: "admin@imsda-events.test" },
    update: { displayName: "Morgan Event Admin" },
    create: {
      id: "usr_event_admin",
      email: "admin@imsda-events.test",
      displayName: "Morgan Event Admin",
    },
  });

  const systemAdmin = await prisma.user.upsert({
    where: { email: "system@imsda-events.test" },
    update: { displayName: "Casey System Admin", globalRole: "SYSTEM_ADMIN" },
    create: {
      id: "usr_system_admin",
      email: "system@imsda-events.test",
      displayName: "Casey System Admin",
      globalRole: "SYSTEM_ADMIN",
    },
  });

  const staffDefinitions: Array<{ id: string; email: string; displayName: string; role: EventRole }> = [
    { id: "usr_registration_manager", email: "registration@imsda-events.test", displayName: "Riley Registration", role: EventRole.REGISTRATION_MANAGER },
    { id: "usr_finance_manager", email: "finance@imsda-events.test", displayName: "Finley Finance", role: EventRole.FINANCE_MANAGER },
    { id: "usr_communications_manager", email: "communications@imsda-events.test", displayName: "Cameron Communications", role: EventRole.COMMUNICATIONS_MANAGER },
    { id: "usr_checkin_staff", email: "checkin@imsda-events.test", displayName: "Charlie Check-in", role: EventRole.CHECK_IN_STAFF },
    { id: "usr_readonly_staff", email: "readonly@imsda-events.test", displayName: "Robin Read-only", role: EventRole.READ_ONLY_STAFF },
  ];
  const staffUsers = await Promise.all(staffDefinitions.map(async ({ id, email, displayName, role }) => ({
    user: await prisma.user.upsert({
      where: { email },
      update: { displayName },
      create: { id, email, displayName },
    }),
    role,
  })));

  const events = await Promise.all([
    prisma.event.upsert({
      where: { slug: "womens-retreat-2026" },
      update: {
        publicInfoUrl: "https://imsda.org/event/womens-retreat-3/",
        supportContact: "communication@imsda.org",
        registrationOpensOn: "2026-06-04",
        registrationClosesOn: "2026-09-17",
        waitlistEnabled: true,
        autoPromoteWaitlist: true,
        hotelName: "Holiday Inn Des Moines – Airport Conference Center",
        hotelBookingUrl: "https://www.ihg.com/holidayinn/hotels/us/en/des-moines/dsmap/hoteldetail",
        hotelPhone: "(515) 287-2400",
        hotelGroupName: "IA-MO Conference of Seventh-day Adventists Women’s Retreat",
        hotelRate: "$120 per night plus tax",
        hotelInstructions: "Pro tip: share a room with a friend and split the cost.",
      },
      create: {
        id: "evt_wr26",
        slug: "womens-retreat-2026",
        name: "Women’s Retreat 2026",
        startsAt: new Date("2026-10-09T21:00:00.000Z"),
        endsAt: new Date("2026-10-11T17:00:00.000Z"),
        location: "Des Moines, Iowa",
        capacity: 350,
        publicInfoUrl: "https://imsda.org/event/womens-retreat-3/",
        supportContact: "communication@imsda.org",
        registrationOpensOn: "2026-06-04",
        registrationClosesOn: "2026-09-17",
        waitlistEnabled: true,
        autoPromoteWaitlist: true,
        isPublished: true,
        hotelName: "Holiday Inn Des Moines – Airport Conference Center",
        hotelBookingUrl: "https://www.ihg.com/holidayinn/hotels/us/en/des-moines/dsmap/hoteldetail",
        hotelPhone: "(515) 287-2400",
        hotelGroupName: "IA-MO Conference of Seventh-day Adventists Women’s Retreat",
        hotelRate: "$120 per night plus tax",
        hotelInstructions: "Pro tip: share a room with a friend and split the cost.",
      },
    }),
    prisma.event.upsert({
      where: { slug: "camp-meeting-2027" },
      update: {},
      create: {
        id: "evt_cm27",
        slug: "camp-meeting-2027",
        name: "Camp Meeting 2027",
        startsAt: new Date("2027-06-04T14:00:00.000Z"),
        endsAt: new Date("2027-06-12T17:00:00.000Z"),
        location: "Nevada, Iowa",
        capacity: 800,
      },
    }),
    prisma.event.upsert({
      where: { slug: "mens-convention-2027" },
      update: {},
      create: {
        id: "evt_mc27",
        slug: "mens-convention-2027",
        name: "Men’s Convention 2027",
        startsAt: new Date("2027-03-12T22:00:00.000Z"),
        endsAt: new Date("2027-03-14T17:00:00.000Z"),
        location: "West Des Moines, Iowa",
        capacity: 250,
      },
    }),
  ]);

  // Attendee types with age ranges (#1403): age class comes only from these, so without them scheduled email treats every
  // attendee as an unknown age. Women's Retreat asks Adult, Teen or Child; the others ask an "Age group".
  const retreatTypes = [
    { code: "ADULT", label: "Adult", sortOrder: 0, minimumAge: 18, maximumAge: null },
    { code: "TEEN", label: "Teen", sortOrder: 1, minimumAge: 13, maximumAge: 17 },
    { code: "CHILD", label: "Child", sortOrder: 2, minimumAge: null, maximumAge: 12 },
  ];
  const ageGroupTypes = [
    { code: "ADULT", label: "Adult", sortOrder: 0, minimumAge: 18, maximumAge: null },
    { code: "YOUTH", label: "Youth", sortOrder: 1, minimumAge: 13, maximumAge: 17 },
    { code: "CHILD", label: "Child", sortOrder: 2, minimumAge: null, maximumAge: 12 },
  ];
  const seededTypes: Record<string, typeof retreatTypes> = { evt_wr26: retreatTypes, evt_cm27: ageGroupTypes, evt_mc27: ageGroupTypes };
  for (const event of events) {
    for (const type of seededTypes[event.id] ?? []) {
      await prisma.eventAttendeeType.upsert({
        where: { eventId_code: { eventId: event.id, code: type.code } },
        update: { label: type.label, sortOrder: type.sortOrder, minimumAge: type.minimumAge, maximumAge: type.maximumAge, isActive: true },
        create: { eventId: event.id, ...type },
      });
    }
  }

  for (const event of events) {
    await prisma.eventMembership.upsert({
      where: { eventId_userId: { eventId: event.id, userId: admin.id } },
      update: { status: MembershipStatus.ACTIVE },
      create: {
        eventId: event.id,
        userId: admin.id,
        role: event.id === "evt_wr26" ? EventRole.EVENT_ADMIN : EventRole.READ_ONLY_STAFF,
        status: MembershipStatus.ACTIVE,
        // The Event Admin role's own set: the seed never grants health information access (#658).
        permissions: event.id === "evt_wr26" ? [...rolePermissions.EVENT_ADMIN] : [EventPermission.VIEW_EVENT],
      },
    });
  }


  for (const { user, role } of staffUsers) {
    await prisma.eventMembership.upsert({
      where: { eventId_userId: { eventId: "evt_wr26", userId: user.id } },
      update: { role, status: MembershipStatus.ACTIVE, permissions: [] },
      create: { eventId: "evt_wr26", userId: user.id, role, status: MembershipStatus.ACTIVE },
    });
  }

  for (const user of [admin, systemAdmin, ...staffUsers.map((entry) => entry.user)]) {
    await seedCredential(user.id);
  }

  const people = await Promise.all([
    prisma.person.upsert({
      where: { normalizedEmail: "alicia@example.test" },
      update: {},
      create: { id: "per_alicia", firstName: "Alicia", lastName: "Smith", normalizedEmail: "alicia@example.test", phone: "+1 515-555-0101" },
    }),
    prisma.person.upsert({
      where: { normalizedEmail: "jennifer@example.test" },
      update: {},
      create: { id: "per_jennifer", firstName: "Jennifer", lastName: "Miller", normalizedEmail: "jennifer@example.test", phone: "+1 515-555-0102" },
    }),
    prisma.person.upsert({
      where: { normalizedEmail: "taylor@example.test" },
      update: {},
      create: { id: "per_taylor", firstName: "Taylor", lastName: "Worker", normalizedEmail: "taylor@example.test", phone: "+1 515-555-0103" },
    }),
  ]);

  const household = await prisma.household.upsert({
    where: { id: "hh_miller" },
    update: {},
    create: { id: "hh_miller", name: "Miller household" },
  });
  await upsertActiveHouseholdMember(household.id, people[1].id, {
    relationship: "Account holder",
    canManage: true,
  });

  const wr26 = events[0];
  const existingLocalPromo = await prisma.promoCode.findUnique({
    where: {
      eventId_normalizedCode: {
        eventId: wr26.id,
        normalizedCode: "LOCAL10",
      },
    },
    select: { redeemedCount: true },
  });
  const localPromoMaximumUses =
    (existingLocalPromo?.redeemedCount ?? 0) + 25;
  await prisma.promoCode.upsert({
    where: {
      eventId_normalizedCode: {
        eventId: wr26.id,
        normalizedCode: "LOCAL10",
      },
    },
    update: {
      code: "LOCAL10",
      isActive: true,
      discountType: "PERCENT_BPS",
      discountValue: 1000,
      startsOn: null,
      endsOn: null,
      minimumSubtotalCents: 10000,
      maximumUses: localPromoMaximumUses,
      maximumDiscountCents: 5000,
    },
    create: {
      id: "promo_wr26_local10",
      eventId: wr26.id,
      code: "LOCAL10",
      normalizedCode: "LOCAL10",
      isActive: true,
      discountType: "PERCENT_BPS",
      discountValue: 1000,
      minimumSubtotalCents: 10000,
      maximumUses: localPromoMaximumUses,
      maximumDiscountCents: 5000,
    },
  });
  const registrations = await Promise.all([
    prisma.registration.upsert({
      where: { eventId_confirmationCode: { eventId: wr26.id, confirmationCode: "TEST-1001" } },
      update: {},
      create: { id: "reg_test_1001", eventId: wr26.id, accountHolderPersonId: people[0].id, confirmationCode: "TEST-1001", status: RegistrationStatus.CONFIRMED, totalAmount: 175, submittedAt: new Date("2026-07-20T15:00:00.000Z") },
    }),
    prisma.registration.upsert({
      where: { eventId_confirmationCode: { eventId: wr26.id, confirmationCode: "TEST-1002" } },
      update: {},
      create: { id: "reg_test_1002", eventId: wr26.id, accountHolderPersonId: people[1].id, householdId: household.id, confirmationCode: "TEST-1002", status: RegistrationStatus.SUBMITTED, totalAmount: 525, submittedAt: new Date("2026-07-21T16:00:00.000Z") },
    }),
    prisma.registration.upsert({
      where: { eventId_confirmationCode: { eventId: wr26.id, confirmationCode: "TEST-1003" } },
      update: {},
      create: { id: "reg_test_1003", eventId: wr26.id, accountHolderPersonId: people[2].id, confirmationCode: "TEST-1003", status: RegistrationStatus.CONFIRMED, totalAmount: 0, submittedAt: new Date("2026-07-22T14:00:00.000Z") },
    }),
  ]);

  const attendeeTypes = ["ATTENDEE", "ATTENDEE", "WORKER"];
  // The seeded attendees are synthetic adults, so they carry the Adult type (#1403).
  const adultType = await prisma.eventAttendeeType.findUniqueOrThrow({ where: { eventId_code: { eventId: wr26.id, code: "ADULT" } }, select: { id: true } });
  for (let index = 0; index < registrations.length; index += 1) {
    await prisma.registrationAttendee.upsert({
      where: { registrationId_personId: { registrationId: registrations[index].id, personId: people[index].id } },
      update: { attendeeTypeDefinitionId: adultType.id },
      create: {
        id: `attendee_test_${index + 1}`,
        eventId: wr26.id,
        registrationId: registrations[index].id,
        personId: people[index].id,
        attendeeType: attendeeTypes[index],
        attendeeTypeDefinitionId: adultType.id,
        profileSnapshot: { firstName: people[index].firstName, lastName: people[index].lastName, email: people[index].normalizedEmail },
      },
    });
  }

  const partyMembers = await Promise.all([
    prisma.person.upsert({
      where: { normalizedEmail: "jordan.miller@example.test" },
      update: {},
      create: { id: "per_jordan_miller", firstName: "Jordan", lastName: "Miller", normalizedEmail: "jordan.miller@example.test", phone: "+1 515-555-0104" },
    }),
    prisma.person.upsert({
      where: { normalizedEmail: "avery.miller@example.test" },
      update: {},
      create: { id: "per_avery_miller", firstName: "Avery", lastName: "Miller", normalizedEmail: "avery.miller@example.test" },
    }),
  ]);

  for (const [index, person] of partyMembers.entries()) {
    await upsertActiveHouseholdMember(household.id, person.id, {
      relationship: index === 0 ? "Adult" : "Child",
    });
    await prisma.registrationAttendee.upsert({
      where: { registrationId_personId: { registrationId: registrations[1].id, personId: person.id } },
      update: {},
      create: {
        id: `attendee_miller_${index + 2}`,
        eventId: wr26.id,
        registrationId: registrations[1].id,
        personId: person.id,
        attendeeType: index === 0 ? "ATTENDEE" : "CHILD",
        profileSnapshot: { firstName: person.firstName, lastName: person.lastName, email: person.normalizedEmail },
      },
    });
  }

  await prisma.payment.upsert({
    where: { id: "pay_test_1001" },
    update: {},
    create: { id: "pay_test_1001", eventId: wr26.id, registrationId: registrations[0].id, amount: 175, status: PaymentStatus.SUCCEEDED, method: PaymentMethod.MANUAL, externalReference: "TEST-PAYMENT-ONLY", receivedAt: new Date("2026-07-20T15:05:00.000Z") },
  });

  const millerPayment = await prisma.payment.upsert({
    where: { id: "pay_test_1002" },
    update: {},
    create: { id: "pay_test_1002", eventId: wr26.id, registrationId: registrations[1].id, amount: 200, status: PaymentStatus.SUCCEEDED, method: PaymentMethod.CHECK, externalReference: "TEST-CHECK-2042", receivedAt: new Date("2026-07-21T16:10:00.000Z") },
  });

  await prisma.refund.upsert({
    where: { id: "refund_test_1002" },
    update: {},
    create: { id: "refund_test_1002", eventId: wr26.id, paymentId: millerPayment.id, amount: 25, status: RefundStatus.SUCCEEDED, reason: "Fictitious lodging adjustment" },
  });

  await prisma.announcement.upsert({
    where: { id: "ann_test_welcome" },
    update: {},
    create: { id: "ann_test_welcome", eventId: wr26.id, createdByUserId: admin.id, title: "Friday arrival information", body: "Use the south entrance for event check-in. Parking volunteers will direct you.", audience: { type: "ALL_ATTENDEES" }, placement: "HOME_BANNER", status: AnnouncementStatus.PUBLISHED, priority: AnnouncementPriority.IMPORTANT, publishedAt: new Date("2026-07-22T13:30:00.000Z") },
  });

  await prisma.auditLog.upsert({
    where: { id: "audit_seed_complete" },
    update: {},
    create: { id: "audit_seed_complete", eventId: wr26.id, actorUserId: admin.id, action: "SEED_COMPLETED", entityType: "Event", entityId: wr26.id, correlationId: "seed-foundation-v1", summary: "Created fictitious foundation preview data." },
  });

  await prisma.importRun.upsert({
    where: { sourceSystem_sourceRunKey: { sourceSystem: "SANDBOX_FIXTURE", sourceRunKey: "foundation-v1" } },
    update: { fileName: "foundation-fixture.csv", sourceChecksum: "seed-foundation-v1" },
    create: { id: "import_sandbox_fixture", eventId: wr26.id, startedByUserId: admin.id, sourceSystem: "SANDBOX_FIXTURE", sourceRunKey: "foundation-v1", fileName: "foundation-fixture.csv", sourceChecksum: "seed-foundation-v1", status: ImportRunStatus.COMPLETED, recordsCreated: 3, completedAt: new Date("2026-07-22T14:30:00.000Z"), summary: { productionSource: false, fictitiousOnly: true } },
  });

  const retreatDefinition = formTemplates.find((template) => template.key === "womens_retreat_export")!.definition;
  const retreatForm = await prisma.registrationForm.upsert({
    where: { eventId_slug: { eventId: wr26.id, slug: "womens-retreat-registration" } },
    update: {},
    create: {
      id: "form_wr26_registration",
      eventId: wr26.id,
      createdByUserId: admin.id,
      name: retreatDefinition.title,
      slug: "womens-retreat-registration",
      status: RegistrationFormStatus.DRAFT,
    },
  });
  await prisma.registrationFormVersion.upsert({
    where: { formId_versionNumber: { formId: retreatForm.id, versionNumber: 1 } },
    update: {},
    create: {
      id: "formver_wr26_registration_1",
      formId: retreatForm.id,
      createdByUserId: admin.id,
      versionNumber: 1,
      status: RegistrationFormStatus.DRAFT,
      definition: retreatDefinition,
    },
  });

  // One fictional church and one club it sponsors (#1411), so a church question has an answer and "Find a club" and
  // the club portal have something to show on a fresh copy. Fixed ids and upserts keep a re-seed from duplicating them.
  const seededChurch = await prisma.organization.upsert({
    where: { id: "org_seed_church_maple_grove" },
    update: {},
    create: {
      id: "org_seed_church_maple_grove",
      type: "CHURCH",
      name: "Maple Grove Seventh-day Adventist Church (synthetic)",
      normalizedName: normalizeOrganizationName("Maple Grove Seventh-day Adventist Church (synthetic)"),
      streetAddress: "100 Example Street",
      city: "Des Moines",
      state: "IA",
      postalCode: "50309",
      officePhone: "(515) 555-0100",
    },
  });
  await prisma.churchLocation.upsert({
    where: { organizationId: seededChurch.id },
    update: {},
    create: { organizationId: seededChurch.id, city: "Des Moines", state: "IA", zip: "50309", latitude: 41.5868, longitude: -93.625, source: "MANUAL" },
  });
  // Synthetic map locations (#1212), so the calendar map and Find a club show pins locally. A second fictional church in Missouri
  // hosts another event. Coordinates are only filled in where none is set, so a hand-set location is never overwritten.
  await prisma.churchLocation.updateMany({
    where: { organizationId: seededChurch.id, latitude: null, longitude: null },
    data: { latitude: 41.5868, longitude: -93.625 },
  });
  const seededMissouriChurch = await prisma.organization.upsert({
    where: { id: "org_seed_church_riverside" },
    update: {},
    create: {
      id: "org_seed_church_riverside",
      type: "CHURCH",
      name: "Riverside Seventh-day Adventist Church (synthetic)",
      normalizedName: normalizeOrganizationName("Riverside Seventh-day Adventist Church (synthetic)"),
      city: "Columbia",
      state: "MO",
      postalCode: "65201",
    },
  });
  await prisma.churchLocation.upsert({
    where: { organizationId: seededMissouriChurch.id },
    update: {},
    create: { organizationId: seededMissouriChurch.id, city: "Columbia", state: "MO", zip: "65201", latitude: 38.9517, longitude: -92.3341, source: "MANUAL" },
  });
  // Host sites for the seeded events; an event already pointed somewhere else is left alone.
  for (const [slug, siteId] of [
    ["womens-retreat-2026", seededChurch.id],
    ["camp-meeting-2027", seededMissouriChurch.id],
    ["mens-convention-2027", seededChurch.id],
  ] as const) {
    await prisma.event.updateMany({ where: { slug, mapSiteOrganizationId: null }, data: { mapSiteOrganizationId: siteId } });
  }
  const seededClub = await prisma.organization.upsert({
    where: { id: "org_seed_club_maple_grove_pathfinders" },
    update: {},
    create: {
      id: "org_seed_club_maple_grove_pathfinders",
      type: "CLUB",
      name: "Maple Grove Pathfinders (synthetic)",
      normalizedName: normalizeOrganizationName("Maple Grove Pathfinders (synthetic)"),
      parentOrganizationId: seededChurch.id,
    },
  });
  await prisma.clubProfile.upsert({
    where: { organizationId: seededClub.id },
    update: {},
    create: {
      organizationId: seededClub.id,
      meetingPlace: "Maple Grove church hall",
      meetingSchedule: "Sundays, 10:00 AM",
      contactEmail: "pathfinders@example.test",
      contactPhone: "(515) 555-0100",
      publicDescription: "A fictional club for local development.",
      listPublicly: true,
    },
  });

  // Information forms (#1148): one synthetic GENERAL survey and one EVENT post-event survey, both published and open.
  // They hold no personal data; a re-seed leaves any later edits alone.
  const surveyDefinition = (title: string, fields: Array<Record<string, unknown>>) => parseInformationFormDefinition({
    title,
    description: "A short synthetic survey for local development.",
    confirmationMessage: "Thank you. Your answers have been received.",
    sections: [{ id: "section_survey", title: "Survey", description: "", fields }],
  });
  const informationForms = [
    {
      formId: "infoform_general_interest", versionId: "infoformver_general_interest_1", scope: InformationFormScope.GENERAL, eventId: null, scopeKey: "GENERAL",
      name: "Camp interest survey (synthetic)", slug: "camp-interest-survey", fillAccess: InformationFormFillAccess.ANYONE_WITH_LINK,
      definition: surveyDefinition("Camp interest survey (synthetic)", [
        { id: "field_interest_level", key: "interest_level", label: "How interested are you in a summer camp?", helpText: "", type: "RADIO", scope: "REGISTRATION", required: true, options: ["Very interested", "Somewhat interested", "Not interested"] },
        { id: "field_interest_ideas", key: "ideas", label: "What would you like to see offered?", helpText: "", type: "LONG_TEXT", scope: "REGISTRATION", required: false, options: [] },
      ]),
    },
    {
      formId: "infoform_wr26_post_event", versionId: "infoformver_wr26_post_event_1", scope: InformationFormScope.EVENT, eventId: wr26.id, scopeKey: wr26.id,
      name: "Post-event survey (synthetic)", slug: "post-event-survey", fillAccess: InformationFormFillAccess.SIGNED_IN,
      definition: surveyDefinition("Post-event survey (synthetic)", [
        { id: "field_post_rating", key: "overall_rating", label: "How would you rate the event overall?", helpText: "", type: "SELECT", scope: "REGISTRATION", required: true, options: ["Excellent", "Good", "Fair", "Poor"] },
        { id: "field_post_comments", key: "comments", label: "Any other comments?", helpText: "", type: "LONG_TEXT", scope: "REGISTRATION", required: false, options: [] },
      ]),
    },
  ];
  for (const seed of informationForms) {
    const seededForm = await prisma.informationForm.upsert({
      where: { scopeKey_slug: { scopeKey: seed.scopeKey, slug: seed.slug } },
      update: {},
      create: {
        id: seed.formId, scope: seed.scope, eventId: seed.eventId, scopeKey: seed.scopeKey, name: seed.name, slug: seed.slug,
        status: InformationFormStatus.OPEN, fillAccess: seed.fillAccess, createdByUserId: admin.id,
      },
    });
    await prisma.informationFormVersion.upsert({
      where: { formId_versionNumber: { formId: seededForm.id, versionNumber: 1 } },
      update: {},
      create: {
        id: seed.versionId, formId: seededForm.id, createdByUserId: admin.id, versionNumber: 1,
        status: InformationFormVersionStatus.PUBLISHED, publishedAt: new Date("2026-07-01T12:00:00.000Z"), definition: seed.definition as Prisma.InputJsonValue,
      },
    });
  }

  // Published starter event templates (#546), so "Start from template" works
  // on a fresh dev database. A starter that already exists in any state
  // (including one staff edited or archived) is never touched.
  // Under the same advisory lock "Add starter templates" takes, so a seed
  // racing a click cannot create a starter twice.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('event-template-starters'))`;
    for (const starter of starterEventTemplates) {
      const existing = await tx.eventTemplate.findFirst({
        where: { versions: { some: { payload: { path: ["starterKey"], equals: starter.starterKey } } } },
        select: { id: true },
      });
      if (existing) continue;
      await tx.eventTemplate.create({
        data: {
          name: starter.name,
          description: starterDescription(starter),
          status: EventTemplateStatus.PUBLISHED,
          createdByUserId: systemAdmin.id,
          versions: {
            create: {
              createdByUserId: systemAdmin.id,
              versionNumber: 1,
              status: EventTemplateStatus.PUBLISHED,
              publishedAt: new Date(),
              payload: starterPayload(starter) as unknown as Prisma.InputJsonValue,
            },
          },
        },
      });
    }
  });
}

main()
  .then(async () => prisma.$disconnect())
  .catch(async (error) => {
    console.error(error);
    await prisma.$disconnect();
    process.exit(1);
  });
