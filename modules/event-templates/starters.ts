import { getFormTemplate, isBlankFormTemplateKey } from "@/modules/forms/definition";
import { unpricedFeeFieldLabels } from "@/modules/events/readiness";
import { eventTemplatePayloadSchema, type EventTemplatePayload, type TemplateLocation } from "@/modules/event-templates/domain";
import type { TemplateAttendeeType } from "@/modules/event-templates/domain";
import type { TeamSettingsInputValues } from "@/modules/club-teams/domain";

/**
 * The starter event templates (#546): one per real conference event that already
 * has a built-in registration form template. Pure data, so the admin action,
 * the dev seed, and the tests all read one definition.
 *
 * Deliberately absent: pricing and capacity (human gates in AGENTS.md; the
 * form templates carry their own legacy prices, which staff review), waitlist
 * switches (they only mean something with a capacity), and message template
 * defaults (event message templates are generic in code, none is specific to
 * one event). Module switches are set only where the form or the legacy
 * document clearly implies them: shirt sizes when the form asks for a shirt
 * size, adult Sterling Volunteers for the club events.
 */
export type StarterEventTemplate = {
  starterKey: string;
  name: string;
  formTemplateKey: string;
  audience: "GENERAL" | "CLUB";
  /** CLUB starters are church-billed (#565): the director routes only show deferred-billing club events. */
  billingMode: "ATTENDEE_PAY" | "DEFERRED_ORGANIZATION_INVOICE";
  collectsShirtSizes: boolean;
  checksAdultBackgrounds: boolean;
  /** Offers "Pay on Square" beside the card form (#327): the attendee-paid events. */
  hostedPaymentLink?: boolean;
  /** Locations created on the new event (#593); dates are day offsets from its first day. */
  locations?: readonly TemplateLocation[];
  /** Extra sentence for the starter's description: what staff must check on the draft (#606). */
  note?: string;
  /** Team rules for the new event (#809), and its registration deadline: for the one-year Pathfinder Bible Experience starter. */
  teamSettings?: TeamSettingsInputValues;
  registrationClosesOn?: string;
  /** Turns on the general registration link (#931): directors with no account register a team through one public link. */
  generalRegistrationLink?: boolean;
  /** Attendee types created on the new event, with the age ranges messaging needs (#1403). GENERAL starters only. */
  attendeeTypes?: readonly TemplateAttendeeType[];
  /** Replaces the generated description, for a starter whose set-up the generic text does not describe; it must then name any prices the form carries itself. */
  description?: string;
};


/**
 * Attendee types for the general events (#1403). Age class comes only from a type's age range (ADR 0005 Addendum A), so a
 * type with no range leaves every attendee's age unknown and scheduled email refuses them. Labels match the Women's Retreat
 * form's own Adult, Teen and Child answers exactly, which is how a registration's answer is linked to its type.
 */
const womensRetreatAttendeeTypes: readonly TemplateAttendeeType[] = [
  { code: "ADULT", label: "Adult", description: "", sortOrder: 0, isActive: true, minimumAge: 18, maximumAge: null },
  { code: "TEEN", label: "Teen", description: "", sortOrder: 1, isActive: true, minimumAge: 13, maximumAge: 17 },
  { code: "CHILD", label: "Child", description: "", sortOrder: 2, isActive: true, minimumAge: null, maximumAge: 12 },
];

/** Camp Meeting and Man Camp ask an "Age group" question that selects one of these. */
const ageGroupAttendeeTypes: readonly TemplateAttendeeType[] = [
  { code: "ADULT", label: "Adult", description: "", sortOrder: 0, isActive: true, minimumAge: 18, maximumAge: null },
  { code: "YOUTH", label: "Youth", description: "", sortOrder: 1, isActive: true, minimumAge: 13, maximumAge: 17 },
  { code: "CHILD", label: "Child", description: "", sortOrder: 2, isActive: true, minimumAge: null, maximumAge: 12 },
];

/**
 * The Music Festival (#2031) prices and shows questions by these types. Teacher / sponsor is 18 and up so the event has the
 * adult type publishing requires (#2040) and teachers get scheduled email; student ages vary, so students have no range and
 * stay "age unknown", which scheduled email treats like minors.
 */
const musicFestivalAttendeeTypes: readonly TemplateAttendeeType[] = [
  { code: "STUDENT_DORM", label: "Student, staying on campus", description: "", sortOrder: 0, isActive: true, minimumAge: null, maximumAge: null },
  { code: "STUDENT_DAY", label: "Student, not staying in the dorm", description: "", sortOrder: 1, isActive: true, minimumAge: null, maximumAge: null },
  { code: "TEACHER_SPONSOR", label: "Teacher / sponsor", description: "", sortOrder: 2, isActive: true, minimumAge: 18, maximumAge: null },
];

/**
 * Fall Camporee always runs at two sites with different dates (#593). Staff
 * name the sites and fill in the dates under Event settings > Locations, so
 * both start with no dates. They are created active on purpose: with active
 * locations every new club registration must pick one, and an inactive one
 * would leave the event with no site to choose.
 */
const fallCamporeeLocations: readonly TemplateLocation[] = [
  { name: "Iowa", address: null, capacity: null, firstDayOffset: null, lastDayOffset: null, registrationClosesOffset: null },
  { name: "Missouri", address: null, capacity: null, firstDayOffset: null, lastDayOffset: null, registrationClosesOffset: null },
];

/**
 * The Pathfinder Bible Experience (#809) runs at two Area sites on the same day; the venues are announced later, so both
 * start with no address or dates, active so every team must pick one. The 2026–27 rules and dates are Caleb's (Oct 6, 2026).
 */
const pbeLocations: readonly TemplateLocation[] = [
  { name: "Missouri", address: null, capacity: null, firstDayOffset: null, lastDayOffset: null, registrationClosesOffset: null },
  { name: "Iowa", address: null, capacity: null, firstDayOffset: null, lastDayOffset: null, registrationClosesOffset: null },
];

const pbeTeamSettings: TeamSettingsInputValues = {
  allowMultipleTeams: true,
  minTeamMembers: 2,
  maxTeamMembers: 7,
  maxAlternates: 1,
  ageAsOf: "2026-01-01",
  maxMemberAge: 19,
  booksLine: "The Book of Mark, 1-2 Peter, 1-3 John & Commentary",
  levelInfo: [
    { level: "CONFERENCE", date: "2027-02-20", place: "TBA" },
    { level: "UNION", date: "2027-03-27", place: "Lincoln, NE" },
  ],
};

export const starterEventTemplates: readonly StarterEventTemplate[] = [
  { starterKey: "blank_event", name: "Blank event", formTemplateKey: "blank_form", audience: "GENERAL", billingMode: "ATTENDEE_PAY", collectsShirtSizes: false, checksAdultBackgrounds: false },
  { starterKey: "blank_club_event", name: "Blank club event", formTemplateKey: "blank_club_form", audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: true },
  { starterKey: "womens_retreat", name: "Women's Retreat", formTemplateKey: "womens_retreat_export", audience: "GENERAL", billingMode: "ATTENDEE_PAY", collectsShirtSizes: true, checksAdultBackgrounds: false, hostedPaymentLink: true, attendeeTypes: womensRetreatAttendeeTypes },
  { starterKey: "man_camp", name: "Man Camp", formTemplateKey: "man_camp_export", audience: "GENERAL", billingMode: "ATTENDEE_PAY", collectsShirtSizes: true, checksAdultBackgrounds: false, hostedPaymentLink: true, attendeeTypes: ageGroupAttendeeTypes },
  { starterKey: "spring_camporee", name: "Spring Camporee", formTemplateKey: "spring_camporee_export", audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: true },
  { starterKey: "fall_camporee", name: "Fall Camporee", formTemplateKey: "fall_camporee", audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: true, locations: fallCamporeeLocations },
  { starterKey: "camp_meeting", name: "Camp Meeting", formTemplateKey: "camp_meeting_export", audience: "GENERAL", billingMode: "ATTENDEE_PAY", collectsShirtSizes: false, checksAdultBackgrounds: false, hostedPaymentLink: true, attendeeTypes: ageGroupAttendeeTypes },
  {
    starterKey: "pathfinder_bible_experience", name: "Pathfinder Bible Experience", formTemplateKey: "pbe_registration", audience: "CLUB",
    billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: true,
    locations: pbeLocations, teamSettings: pbeTeamSettings, registrationClosesOn: "2026-12-18", generalRegistrationLink: true,
    description: "Starter set: created from the built-in \"Pathfinder Bible Experience\" form (pbe_registration) for the 2026–27 Pathfinder Bible Experience, a free club event where a club registers more than one named team, each with 2 to 7 team members (the 7th is the alternate), one team coordinator as the team's adult contact (no coaches or TLTs on the roster), a photo and video release shown as a notice, and no team member older than 19 on January 1, 2026. It creates the Missouri and Iowa Area sites with no venue or dates, sets registration to close December 18, 2026, and carries the books line and the Conference (February 20, 2027) and Union (March 27, 2027, Lincoln, NE) dates for the printed form. Choose January 17, 2027 as the event date when you create the event. It turns on the general registration link, so club directors with no account can register a team and have it matched to their club; staff copy the link from Event settings. Staff create the live event from this template; nothing is created until they do. No prices or capacity are set.",
  },
  { starterKey: "honors_weekend", name: "Honors Weekend", formTemplateKey: "honors_weekend", audience: "CLUB", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: true },
  // #606. Individuals register (GENERAL) and the church or school is billed later: the platform allows
  // church billing on a GENERAL event, and only the club portal needs CLUB. These forms take no online payment.
  {
    starterKey: "leadership_weekend", name: "Pathfinder Leadership Weekend", formTemplateKey: "leadership_weekend", audience: "GENERAL", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: false,
    note: "Each leader registers as an individual and their church is billed after the event, so nothing is paid online. The August 24 early-bird date is the 2026 one.",
  },
  {
    starterKey: "tlt_retreat", name: "TLT Retreat", formTemplateKey: "tlt_retreat", audience: "GENERAL", billingMode: "ATTENDEE_PAY", collectsShirtSizes: false, checksAdultBackgrounds: false,
    note: "The retreat is free. The form serves the spring and fall retreats: remove the recommendation-forms question for the fall retreat.",
  },
  {
    starterKey: "outdoor_school", name: "Outdoor School", formTemplateKey: "outdoor_school", audience: "GENERAL", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: false,
    note: "A school registers its students and is billed after the event, so nothing is paid online.",
  },
  {
    starterKey: "music_festival", name: "Iowa-Missouri Music Festival", formTemplateKey: "music_festival", audience: "GENERAL", billingMode: "DEFERRED_ORGANIZATION_INVOICE", collectsShirtSizes: false, checksAdultBackgrounds: false,
    attendeeTypes: musicFestivalAttendeeTypes,
    description: "Starter set: created from the built-in \"Iowa-Missouri Music Festival\" form (music_festival). Adventist schools register their students and teachers or sponsors, and public or home school families register their students. Everyone is billed after the event by the Education Department, so nothing is paid online. For Adventist schools the form prices each person by attendee type (public and home school students are shown no price): $50 for a student staying on campus, $40 for a student not staying in the dorm and $0 for a teacher or sponsor. Review those prices before publishing. Choose Thursday, April 8 to Saturday, April 10, 2027 as the event dates and enter Sunnydale Academy as the location when you create the event. No registration deadline is set. Teacher / sponsor is set as 18 and up, so teachers and sponsors get scheduled email; the student types have no age range and are not emailed directly. This template sets no capacity.",
  },
  {
    starterKey: "hispanic_institute", name: "Hispanic Institute of Evangelism", formTemplateKey: "hispanic_institute", audience: "GENERAL", billingMode: "ATTENDEE_PAY", collectsShirtSizes: false, checksAdultBackgrounds: false, hostedPaymentLink: true,
    note: "The $50 semester registration is the 2026 price. Card payments use the platform's card-fee setting.",
  },
];

/** Real events with no form template yet: listed, never created. None are pending now that Fall Camporee has a starter (#593). */
export const pendingStarterEvents: readonly { starterKey: string; name: string; note: string }[] = [];

/** Which price features a built-in form template carries: prices, late pricing, choice limits. */
function formPriceFeatures(formTemplateKey: string) {
  const form = getFormTemplate(formTemplateKey);
  const json = form ? JSON.stringify(form.definition) : "";
  return {
    prices: /"(priceCents|choicePricesCents|creditCentsPerUnit)"/.test(json),
    latePricing: /"(latePricing|pricingWindows)"/.test(json),
    choiceLimits: /"choiceLimits"/.test(json),
  };
}

/** Whether a built-in form template carries prices, late pricing or choice limits of its own. */
function formCarriesPrices(formTemplateKey: string) {
  const features = formPriceFeatures(formTemplateKey);
  return features.prices || features.latePricing || features.choiceLimits;
}

export function starterDescription(starter: StarterEventTemplate) {
  if (starter.description) return starter.description;
  const form = getFormTemplate(starter.formTemplateKey);
  if (isBlankFormTemplateKey(starter.formTemplateKey)) {
    return `Starter set: a blank ${starter.audience === "CLUB" ? "club " : ""}event created from the built-in "${form?.name ?? "Blank form"}" form (${starter.formTemplateKey}). It has a contact${starter.audience === "CLUB" ? " and club roster" : ""} section and no prices or capacity. Add your own questions on the draft event.`;
  }
  if (starter.locations?.length) {
    const names = starter.locations.map((location) => location.name).join(" and ");
    return `Starter set: created from the built-in "${form?.name ?? starter.name}" form (${starter.formTemplateKey}) with church billing and the adult Sterling Volunteers requirement on. It creates two locations, ${names}, with no dates. Fill in the sites and dates under Event settings > Locations. This template sets no prices or capacity: set the Fall Camporee fee on the draft event before publishing.`;
  }
  const source = form ? `the built-in "${form.name}" form (${starter.formTemplateKey})` : `the ${starter.formTemplateKey} form`;
  const features = formPriceFeatures(starter.formTemplateKey);
  const kept = ["prices", ...(features.latePricing ? ["late-price dates"] : []), ...(features.choiceLimits ? ["choice limits"] : [])];
  const keptText = kept.length > 1 ? `${kept.slice(0, -1).join(", ")} and ${kept[kept.length - 1]}` : kept[0];
  const unsetFees = unpricedFeeFieldLabels(form?.definition ?? { sections: [] });
  // One price sentence, said once: kept prices, an unset fee, or no fee at all. The template itself never sets capacity.
  const priceNote = formCarriesPrices(starter.formTemplateKey)
    ? `The form keeps last year's ${keptText}. Review them on the draft event before publishing.`
    : unsetFees.length > 0
      ? `The form has no prices set: set the ${unsetFees.join(" and the ")} on the draft event before publishing.`
      : "The form has no fees.";
  return `Starter set: created from ${source}. ${priceNote} This template sets no capacity.${starter.note ? ` ${starter.note}` : ""}`;
}

export function starterPayload(starter: StarterEventTemplate): EventTemplatePayload {
  return eventTemplatePayloadSchema.parse({
    starterKey: starter.starterKey,
    audience: starter.audience,
    billingMode: starter.billingMode,
    formTemplateKeys: [starter.formTemplateKey],
    ...(starter.attendeeTypes ? { attendeeTypes: starter.attendeeTypes.map((type) => ({ ...type })) } : {}),
    moduleEnablement: {
      collectsShirtSizes: starter.collectsShirtSizes,
      checksAdultBackgrounds: starter.checksAdultBackgrounds,
      hostedPaymentLinkEnabled: starter.hostedPaymentLink ?? false,
    },
    ...(starter.locations ? { locations: starter.locations.map((location) => ({ ...location })) } : {}),
    ...(starter.teamSettings ? { teamSettings: starter.teamSettings } : {}),
    ...(starter.registrationClosesOn ? { registrationClosesOn: starter.registrationClosesOn } : {}),
    ...(starter.generalRegistrationLink ? { generalRegistrationLink: true } : {}),
  });
}
