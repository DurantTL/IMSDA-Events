import { getPrisma } from "@/lib/prisma";
import { CLUB_EVENT_GATE } from "@/modules/club-registrations/event-gate";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { getTeamSettings } from "@/modules/club-teams/settings-repository";
import { teamAgeDate } from "@/modules/club-teams/rules";
import { getTestRegistrationExperience } from "@/modules/forms/public-repository";
import type { RegistrationFormDefinition } from "@/modules/forms/definition";
import {
  clubDirectoryPrefillResponses,
  clubFormProblem,
  lockedAttendeeFieldKeys,
  lockedClubDirectoryFieldKeys,
  attendeeAgeKey,
  clubAttendeeClientId,
  rosterCarryoverMismatches,
  rosterGenderPrefill,
  rosterOwnedResponses,
  rosterRolePrefill,
} from "@/modules/club-registrations/domain";
import { clubEventSelect, clubLocationSelect, clubLocationView, clubPhase, eventAsksNoMoney, locationSeatCounts, publishedClubForm } from "@/modules/club-registrations/repository";
import { getRegistrationHonorsCatalog } from "@/modules/honors/enrollment-repository";

/**
 * "See it as a club": what a director's registration screen is built from, for one draft or published form version, with a
 * made-up club and a made-up roster. Nothing about a real club is read (no roster, no director, no health or background
 * information). The event's own locations, seats and classes are real, so staff see what a club would be offered.
 */
export const SAMPLE_CLUB_NAME = "Sample Pathfinder Club";
export const SAMPLE_CHURCH_NAME = "Sample Church";

type SampleMember = {
  id: string;
  firstName: string;
  lastName: string;
  age: number | null;
  gender: "FEMALE" | "MALE";
  attendeeType: "YOUTH" | "STAFF" | "ADULT";
  classLevel: "FRIEND" | "EXPLORER" | "VOYAGER" | null;
  isTlt: boolean;
  role: string;
};

export const SAMPLE_ROSTER: readonly SampleMember[] = [
  { id: "sample-1", firstName: "Ava", lastName: "Sample", age: 10, gender: "FEMALE", attendeeType: "YOUTH", classLevel: "FRIEND", isTlt: false, role: "Pathfinder" },
  { id: "sample-2", firstName: "Ben", lastName: "Sample", age: 12, gender: "MALE", attendeeType: "YOUTH", classLevel: "EXPLORER", isTlt: false, role: "Pathfinder" },
  { id: "sample-3", firstName: "Cara", lastName: "Sample", age: 15, gender: "FEMALE", attendeeType: "YOUTH", classLevel: "VOYAGER", isTlt: true, role: "TLT" },
  { id: "sample-4", firstName: "Dan", lastName: "Sample", age: 41, gender: "MALE", attendeeType: "STAFF", classLevel: null, isTlt: false, role: "Staff" },
  // No age on file, so staff see the question a director gets for such a person.
  { id: "sample-5", firstName: "Eli", lastName: "Sample", age: null, gender: "MALE", attendeeType: "YOUTH", classLevel: null, isTlt: false, role: "Pathfinder" },
];

/** The made-up club is offered in the form's club and church lists, so its locked answer is a choice the form accepts. */
export function withSampleClubChoices(definition: RegistrationFormDefinition): RegistrationFormDefinition {
  return {
    ...definition,
    sections: definition.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => {
        const extra = field.optionSource === "CLUBS_DIRECTORY" ? SAMPLE_CLUB_NAME : field.optionSource === "CHURCHES_DIRECTORY" ? SAMPLE_CHURCH_NAME : null;
        return extra && !field.options.includes(extra) ? { ...field, options: [extra, ...field.options] } : field;
      }),
    })),
  };
}

export async function getClubTestPreview(eventId: string, formId: string, versionId: string, now = new Date()) {
  const prisma = getPrisma();
  // The club portal's gate without "published": staff test before the event goes live.
  const event = await prisma.event.findFirst({
    where: { id: eventId, audience: CLUB_EVENT_GATE.audience, billingMode: CLUB_EVENT_GATE.billingMode, archivedAt: null },
    select: clubEventSelect,
  });
  const loaded = event ? await getTestRegistrationExperience(eventId, formId, versionId) : null;
  if (!event || !loaded) return null;
  const experience = { ...loaded, form: { ...loaded.form, definition: withSampleClubChoices(loaded.form.definition) } };
  const definition = experience.form.definition;
  const problem = clubFormProblem(definition);
  const teamSettings = await getTeamSettings(eventId);
  const eventDate = calendarDateInEventTimeZone(event.startsAt, event.timezone);
  const eventLocations = await prisma.eventLocation.findMany({
    where: { eventId, isActive: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }, { name: "asc" }],
    select: clubLocationSelect,
  });
  const seats = eventLocations.length > 0 ? await locationSeatCounts(prisma, eventId) : new Map<string, number>();
  const identity = { clubName: SAMPLE_CLUB_NAME, churchName: SAMPLE_CHURCH_NAME };

  const roster = SAMPLE_ROSTER.map((member) => {
    const person = { firstName: member.firstName, lastName: member.lastName, ageOnEventDate: member.age, gender: member.gender };
    const rolePerson = { ...person, role: member.role, attendeeType: member.attendeeType };
    return {
      memberId: member.id,
      clientId: clubAttendeeClientId(member.id),
      countedWithAnotherTeam: false,
      firstName: member.firstName,
      lastName: member.lastName,
      ageOnEventDate: member.age,
      reportedAge: null,
      attendeeType: member.attendeeType,
      classLevel: member.classLevel,
      isTlt: member.isTlt,
      approvedDriverOn: null,
      role: member.role,
      ownedResponses: rosterOwnedResponses(definition, person),
      prefillResponses: { ...rosterGenderPrefill(definition, person), ...rosterRolePrefill(definition, rolePerson) },
      carryoverMismatches: rosterCarryoverMismatches(definition, rolePerson),
    };
  });

  // No organization: no club's seats and no one's honor records are read. Class levels come from the sample roster.
  const catalog = teamSettings?.allowMultipleTeams ? null : await getRegistrationHonorsCatalog(null, eventId);
  const honorsCatalog = catalog && catalog.offerings.length > 0
    ? { ...catalog, memberRequirements: Object.fromEntries(SAMPLE_ROSTER.map((member) => [member.id, { classLevel: member.classLevel, completedHonorIds: [] as string[] }])) }
    : null;

  // Clubs are shown only one form: the oldest published one (#720). Say so when this is not it.
  const clubForm = await publishedClubForm(eventId);
  const served = clubForm ? await prisma.registrationForm.findFirst({ where: { eventId, slug: clubForm.slug }, select: { id: true, name: true, createdAt: true } }) : null;
  const thisForm = await prisma.registrationForm.findFirst({ where: { id: formId, eventId }, select: { name: true, createdAt: true } });
  const otherForm = served && thisForm && served.id !== formId
    ? { name: served.name, replacedOnPublish: thisForm.createdAt < served.createdAt }
    : null;

  // What a club would meet today, said beside the test, which is always open.
  const phase = clubPhase(event, eventLocations, null, now);
  const fullLocations = eventLocations.filter((location) => clubLocationView(event, location, seats.get(location.id) ?? 0, now).full).map((location) => location.name);
  const closedToClubs = !event.isPublished
    ? "This event is not published, so clubs cannot see it yet."
    : phase === "OPEN" ? null : phase === "CLOSED" ? "Registration is closed, so clubs cannot register today." : "Registration is not open yet, so clubs cannot register today.";

  return {
    notices: [
      ...(closedToClubs ? [closedToClubs] : []),
      ...(fullLocations.length > 0 ? [`Full today: ${fullLocations.join(", ")}.`] : []),
    ],
    formName: thisForm?.name ?? "",
    otherForm,
    problem,
    honorsCatalog,
    contactPrefill: clubDirectoryPrefillResponses(definition, identity),
    workspace: {
      event: {
        id: event.id,
        name: event.name,
        startsAt: event.startsAt.toISOString(),
        endsAt: event.endsAt.toISOString(),
        timezone: event.timezone,
        eventDate,
        ageDate: teamAgeDate(teamSettings, eventDate),
        ageAsOf: teamSettings?.ageAsOf != null,
        noCost: teamSettings !== null && await eventAsksNoMoney(eventId, definition),
        phase: "OPEN" as const,
        ended: false,
        registrationClosesOn: event.registrationClosesOn,
        edit: { open: true as const },
      },
      // Every active location can be picked in a test, whether or not it is open (or full) for clubs today.
      locations: eventLocations.map((location) => ({
        ...clubLocationView(event, location, seats.get(location.id) ?? 0, now),
        phase: "OPEN" as const,
        open: true,
        full: false,
      })),
      problem,
      experience,
      lockedAttendeeFieldKeys: lockedAttendeeFieldKeys(definition),
      attendeeAgeKey: attendeeAgeKey(definition),
      directory: {
        lockedFieldKeys: lockedClubDirectoryFieldKeys(definition),
        prefillResponses: clubDirectoryPrefillResponses(definition, identity),
      },
      roster,
      teams: { multiple: teamSettings?.allowMultipleTeams === true, settings: teamSettings, registered: [], drafts: [] },
      registration: null,
      draft: null,
      clubKind: "PATHFINDER" as const,
      canStartRegistration: true,
    },
  };
}
