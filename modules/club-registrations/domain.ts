import { clubMemberWording, normalizeClubKind } from "@/modules/organizations/club-kind";
import { z } from "zod";
import { EMAIL_FIELD_MESSAGE } from "@/lib/field-validation";
import { DIRECTORY_NOT_LISTED_VALUE, isAgeFieldKey, notListedCompanions, type RegistrationFormDefinition, type RegistrationFormField } from "@/modules/forms/definition";
import { registrationClosedMessage } from "@/modules/events/lifecycle";
import { normalizeOrganizationName } from "@/modules/organizations/domain";
import { fullNameKeys, splitNameKeyPairs, type PublicRegistrationIssue } from "@/modules/forms/public-domain";
import { hasVisibilityRule } from "@/modules/forms/visibility-rule";
import { formatPersonName } from "@/lib/person-name";

/**
 * Club registration (#358): how roster people map onto an event's published
 * form. Pure, so the director's page and the server agree on every field.
 */

const MEMBER_PREFIX = "member:";

export function clubAttendeeClientId(rosterMemberId: string) {
  return `${MEMBER_PREFIX}${rosterMemberId}`;
}

export function rosterMemberIdFromClientId(clientId: string) {
  return clientId.startsWith(MEMBER_PREFIX) ? clientId.slice(MEMBER_PREFIX.length) : null;
}

const GUEST_PREFIX = "guest:";

/**
 * Someone going who isn't on the roster (#388), e.g. a visiting parent. For
 * this event only: never added to the roster or kept for another event.
 */
export type ClubGuest = { id: string; firstName: string; lastName: string; age: number; email: string | null; guestType?: ClubGuestType | undefined; notPathfinder?: boolean | undefined };

export const MAX_CLUB_GUESTS = 25;

/** A child who isn't a Pathfinder is under 10; from 10 to 17 a guest is a Pathfinder unless marked (#1728). */
export const GUEST_CHILD_MAX_AGE = 9;
export const GUEST_NOT_PATHFINDER_MIN_AGE = 10;
export const GUEST_NOT_PATHFINDER_MAX_AGE = 17;
export const GUEST_NOT_PATHFINDER_AGE_MESSAGE = "Not a Pathfinder is only for ages 10 to 17.";
export const GUEST_CHILD_AGE_MESSAGE = "Child is only for guests under 10. For ages 10 to 17, choose Pathfinder and tick Not a Pathfinder if they aren't in the club.";

export const GUEST_TYPES = ["YOUTH", "ADULT", "UNDERAGE"] as const;
export type ClubGuestType = (typeof GUEST_TYPES)[number];

export const clubGuestSchema = z.object({
  id: z.string().regex(/^[a-z0-9]{6,24}$/, "Refresh the page and add the person again."),
  firstName: z.string().trim().min(1, "Enter a first name.").max(80),
  lastName: z.string().trim().min(1, "Enter a last name.").max(80),
  age: z.number().int("Enter the age in whole years.").min(0, "Enter an age from 0 to 120.").max(120, "Enter an age from 0 to 120."),
  email: z.string().trim().toLowerCase().email(EMAIL_FIELD_MESSAGE).max(254).nullable()
    .or(z.literal("").transform(() => null)),
  /**
   * What the director chose for someone added for the event only (#1666): Pathfinder (YOUTH), Adult, or Child, not a
   * Pathfinder (UNDERAGE). Left out on a guest saved before the choice existed, who keeps the type their age gives.
   */
  guestType: z.enum(GUEST_TYPES).optional(),
  /**
   * A guest aged 10 to 17 who is not a Pathfinder, for example a sibling who isn't in the club (#1728). Registered and
   * counted on the club's page like a Child, but shown as a youth guest. Only for ages 10 to 17.
   */
  notPathfinder: z.boolean().optional(),
}).strict().superRefine((guest, context) => {
  if (guest.notPathfinder && (guest.age < GUEST_NOT_PATHFINDER_MIN_AGE || guest.age > GUEST_NOT_PATHFINDER_MAX_AGE)) {
    context.addIssue({ code: "custom", path: ["notPathfinder"], message: GUEST_NOT_PATHFINDER_AGE_MESSAGE });
  }
  if (guest.notPathfinder && (guest.guestType === "ADULT" || guest.guestType === "UNDERAGE")) {
    context.addIssue({ code: "custom", path: ["notPathfinder"], message: "Not a Pathfinder is for a youth aged 10 to 17. Choose Pathfinder." });
  }
  if (guest.guestType === "ADULT" && guest.age < 18) {
    context.addIssue({ code: "custom", path: ["guestType"], message: "An adult must be 18 or older. Choose Child or Pathfinder for someone younger." });
  }
  if ((guest.guestType === "YOUTH" || guest.guestType === "UNDERAGE") && guest.age >= 18) {
    context.addIssue({ code: "custom", path: ["guestType"], message: "Someone 18 or older is registered as an Adult." });
  }
});

/**
 * Ages typed in for roster people whose roster entry has no birth date (#639),
 * by roster member id. They are used for this registration and, if the director
 * leaves the box ticked, saved back as the member's reported age. A birth date
 * is never written or guessed from an age.
 */
export const rosterAgesSchema = z.record(
  z.string().min(1).max(64),
  z.number().int("Enter the age in whole years.").min(0, "Enter an age from 0 to 120.").max(120, "Enter an age from 0 to 120."),
).refine((ages) => Object.keys(ages).length <= 500, "Too many people in one save.");

export type RosterAges = z.infer<typeof rosterAgesSchema>;

/** Ages saved in a draft, dropping anything that no longer reads as one. */
export function rosterAgesFromJson(value: unknown): RosterAges {
  const parsed = rosterAgesSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}

/** Roster member ids whose typed-in age is not saved back to the roster (#639). */
export const rosterAgeSaveOffSchema = z.array(z.string().min(1).max(64)).max(500);

export function rosterAgeSaveOffFromJson(value: unknown): string[] {
  const parsed = rosterAgeSaveOffSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export const clubGuestsSchema = z.array(clubGuestSchema).max(MAX_CLUB_GUESTS, `Add up to ${MAX_CLUB_GUESTS} extra people.`);

/**
 * H3b (#366): a director reopens a submitted club registration to add or
 * remove roster people and extra people, or change their answers, before the
 * event's registration deadline. `keptGuestIds` names the extra people
 * already on the registration to keep (their `clubGuestId`, or the attendee
 * id for one submitted before guests carried one); `newGuests` are brand-new
 * extra people this edit adds. `keptOffRosterAttendeeIds` names registered
 * people who are no longer on the club's active roster and should stay
 * (required, so a client can never drop them by leaving the list out).
 * `attendeeResponses` is keyed by client id: a roster person by
 * `clubAttendeeClientId`, a guest (kept or new) by `clubGuestClientId`, an
 * off-roster person by `clubExistingAttendeeClientId`.
 */
export const clubRegistrationEditInputSchema = z.object({
  clientRequestId: z.uuid(),
  expectedUpdatedAt: z.iso.datetime(),
  selectedMemberIds: z.array(z.string().trim().min(1)).max(500),
  keptGuestIds: z.array(z.string().trim().min(1).max(100)).max(MAX_CLUB_GUESTS),
  keptOffRosterAttendeeIds: z.array(z.string().trim().min(1).max(100)).max(500),
  newGuests: clubGuestsSchema,
  /**
   * Whether a kept guest aged 10 to 17 is marked "not a Pathfinder" (#1728), by guest id. A guest left out keeps the mark
   * they were registered with, so an older client changes nothing.
   */
  keptGuestNotPathfinder: z.record(z.string().min(1).max(100), z.boolean()).optional(),
  attendeeResponses: z.record(z.string(), z.record(z.string(), z.unknown())),
  /** Ages typed in for roster people with no birth date on file (#639), by roster member id. */
  rosterAges: rosterAgesSchema.default({}),
  /** Roster members whose typed-in age should also be saved to the roster (#639). */
  saveAgeToRosterIds: z.array(z.string().trim().min(1).max(64)).max(500).default([]),
  /** Move the registration to another location of the event (#413); omitted leaves it where it is. */
  locationId: z.string().trim().min(1).max(100).optional(),
  /** Which of the club's teams this edit is for (#809); omitted on an event without teams. */
  teamKey: z.string().max(200).optional(),
}).strict();

/** What a caller sends: the #639 age fields may be left out (they default to none). */
export type ClubRegistrationEditInput = z.input<typeof clubRegistrationEditInputSchema>;

/** Guests saved in a draft, dropping anything that no longer reads as one. */
export function guestsFromJson(value: unknown): ClubGuest[] {
  const parsed = clubGuestsSchema.safeParse(value);
  return parsed.success ? parsed.data.map(normalizeLegacyChildGuest) : [];
}

export function clubGuestClientId(guestId: string) {
  return `${GUEST_PREFIX}${guestId}`;
}

export function guestIdFromClientId(clientId: string) {
  return clientId.startsWith(GUEST_PREFIX) ? clientId.slice(GUEST_PREFIX.length) : null;
}

/**
 * A request-validation message that says which person it is about (#799 G6),
 * from where the schema found it: an extra person by their place in the list
 * ("Extra person 2: Enter a first name."). Anything else keeps its message.
 */
export function namedSchemaIssueMessage(issue: { path: ReadonlyArray<PropertyKey>; message: string }): string {
  const [section, position] = issue.path;
  if (section === "guests" && typeof position === "number") return `Extra person ${position + 1}: ${issue.message}`;
  // The edit flow sends brand-new extra people as `newGuests`.
  if (section === "newGuests" && typeof position === "number") return `New extra person ${position + 1}: ${issue.message}`;
  return issue.message;
}

const EXISTING_PREFIX = "attendee:";

/**
 * A registered person who is no longer on the club's active roster (H3b,
 * #366), keyed by their registration attendee id: kept as registered, with
 * no roster lookup.
 */
export function clubExistingAttendeeClientId(attendeeId: string) {
  return `${EXISTING_PREFIX}${attendeeId}`;
}

/** Adults among guests are background-checked like everyone else. */
export function guestIsAdult(guest: Pick<ClubGuest, "age">) {
  return guest.age >= 18;
}

type GuestTypeInput = Pick<ClubGuest, "age"> & { guestType?: ClubGuestType | undefined; notPathfinder?: boolean | undefined };

/**
 * The type an extra person is registered as (#1666): the director's choice, else the type their age gives, so a guest
 * saved before the choice existed is unchanged.
 */
export function guestAttendeeType(guest: GuestTypeInput): ClubGuestType {
  if (guest.guestType) return guest.guestType;
  return guestIsAdult(guest) ? "ADULT" : "YOUTH";
}

/** A child who is not a Pathfinder: counted on the club's page, takes no class seat, not in the Pathfinder totals. */
export function guestIsChild(guest: GuestTypeInput) {
  return guestAttendeeType(guest) === "UNDERAGE";
}

/**
 * A message when a new guest's type breaks the age rules (#1728): Child is for under 10 only, "Not a Pathfinder" for 10 to 17
 * only. Null when fine. A guest saved as Child at 10 or older before the rule kept that type; it is only refused when added.
 */
export function guestAgeRuleProblem(guest: GuestTypeInput): string | null {
  if (guest.notPathfinder && (guest.age < GUEST_NOT_PATHFINDER_MIN_AGE || guest.age > GUEST_NOT_PATHFINDER_MAX_AGE)) return GUEST_NOT_PATHFINDER_AGE_MESSAGE;
  if (guest.guestType === "UNDERAGE" && guest.age > GUEST_CHILD_MAX_AGE) return GUEST_CHILD_AGE_MESSAGE;
  return null;
}

/**
 * A guest aged 10 to 17 marked "not a Pathfinder" (#1728). They stay a youth (type YOUTH, the role the director picked, the
 * same price and questions as any youth); the mark is stored beside that and read by the totals, labels and class seats.
 */
export function guestIsYouthNotPathfinder(guest: GuestTypeInput) {
  return guest.notPathfinder === true && guest.age >= GUEST_NOT_PATHFINDER_MIN_AGE && guest.age <= GUEST_NOT_PATHFINDER_MAX_AGE;
}

/**
 * A guest saved as Child at 10 to 17 under #1666 reads as a youth guest who is not a Pathfinder (#1728): the old Child type
 * becomes YOUTH with the mark, so the director can untick it. Anyone else is returned as is.
 */
export function normalizeLegacyChildGuest<T extends GuestTypeInput>(guest: T): T {
  if (guest.guestType !== "UNDERAGE" || guest.age < GUEST_NOT_PATHFINDER_MIN_AGE || guest.age > GUEST_NOT_PATHFINDER_MAX_AGE) return guest;
  return { ...guest, guestType: "YOUTH", notPathfinder: true };
}

/** A saved attendee of a club registration read as a youth guest who is not a Pathfinder: the mark, or the old Child type from 10 to 17. */
export function snapshotIsYouthNotPathfinder(snapshot: { temporary?: unknown; temporaryAttendeeType?: unknown; ageOnEventDate?: unknown; notPathfinder?: unknown }) {
  if (snapshot.temporary !== true) return false;
  if (snapshot.notPathfinder === true) return true;
  return snapshot.temporaryAttendeeType === "UNDERAGE" && typeof snapshot.ageOnEventDate === "number"
    && snapshot.ageOnEventDate >= GUEST_NOT_PATHFINDER_MIN_AGE && snapshot.ageOnEventDate <= GUEST_NOT_PATHFINDER_MAX_AGE;
}

/**
 * When a guest saved with the Child role becomes a Pathfinder-priced youth guest (#1728), the form's Child answer is swapped
 * for its Pathfinder option, so pricing and conditional questions are exactly a youth's. Other answers are left alone.
 */
export function childRoleToPathfinder(definition: RegistrationFormDefinition, responses: Record<string, unknown>) {
  const field = attendeeFields(definition).find((candidate) => candidate.key === "attendee_type" && candidate.options.length > 0);
  if (!field) return responses;
  const answer = typeof responses[field.key] === "string" ? String(responses[field.key]).trim().toLowerCase() : "";
  if (answer !== "child" && answer !== "underage") return responses;
  const pathfinder = field.options.find((option) => option.trim().toLowerCase() === "pathfinder");
  return pathfinder ? { ...responses, [field.key]: pathfinder } : responses;
}

/**
 * The role question's "Pathfinder" choice shown as "Adventurer" to an Adventurer club (#1517). Only the label: the stored
 * answer, pricing and conditions still use the form's own value. A Pathfinder club gets the definition it was given.
 */
export function withClubMemberLabels<T extends RegistrationFormDefinition>(definition: T, clubKind: string | null | undefined): T {
  if (normalizeClubKind(clubKind) !== "ADVENTURER") return definition;
  return {
    ...definition,
    sections: definition.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => {
        if (field.key !== "attendee_type") return field;
        // A form that already asks "Adventurer" keeps its own wording: relabelling would show two identical choices.
        if (field.options.some((option) => option.trim().toLowerCase() === "adventurer")) return field;
        const relabelled = Object.fromEntries(
          field.options
            .filter((option) => option.trim().toLowerCase() === "pathfinder")
            .map((option) => [option, clubMemberWording(field.optionLabels?.[option] ?? option, clubKind)]),
        );
        return { ...field, optionLabels: { ...field.optionLabels, ...relabelled } };
      }),
    })),
  };
}

export const CHILD_GUEST_NO_ROLE_MESSAGE = "This form has no Child role, so a child who isn't a Pathfinder can't be added. Choose Pathfinder or Adult.";

/** Whether the form's role question has a Child (or Underage) option, so a child can be shown as Child and kept out of the Pathfinder counts. */
export function formOffersChildRole(definition: RegistrationFormDefinition) {
  return Object.keys(guestOwnedRole(definition, { age: 0, guestType: "UNDERAGE" })).length > 0;
}

export const CHILD_GUEST_TEAM_MESSAGE = "Teams register team members and coaches only, so a child who isn't a Pathfinder can't be added to a team.";

/**
 * The roster-role answer a child is registered with: the form's "Child" option (or "Underage"), so the club packet and
 * check-in book show "Child" and the child isn't counted as a Pathfinder. Empty for anyone else, or a form with no such option.
 */
export function guestOwnedRole(definition: RegistrationFormDefinition, guest: GuestTypeInput) {
  if (!guestIsChild(guest)) return {};
  return rosterRolePrefill(definition, { firstName: "", lastName: "", ageOnEventDate: guest.age, gender: null, attendeeType: "UNDERAGE" });
}

function attendeeFields(definition: RegistrationFormDefinition) {
  return definition.sections.flatMap((section) => section.fields).filter((field) => field.scope === "ATTENDEE");
}

export type AttendeeNameKeys =
  | { kind: "split"; first: string; last: string }
  | { kind: "full"; key: string };

export function attendeeNameKeys(definition: RegistrationFormDefinition): AttendeeNameKeys | null {
  const keys = new Set(attendeeFields(definition).map((field) => field.key));
  const pair = splitNameKeyPairs.find((candidate) => keys.has(candidate.first) && keys.has(candidate.last));
  if (pair) return { kind: "split", first: pair.first, last: pair.last };
  const full = fullNameKeys.find((key) => keys.has(key));
  return full ? { kind: "full", key: full } : null;
}

export function attendeeAgeKey(definition: RegistrationFormDefinition) {
  return attendeeFields(definition).find((field) => field.type === "NUMBER" && isAgeFieldKey(field.key))?.key ?? null;
}

export const BIRTH_DATE_PATTERN = /birth|\bdob\b/i;

/** Fields that would copy a birth date into registration answers. Club registration refuses such forms. */
export function birthDateFields(definition: RegistrationFormDefinition): RegistrationFormField[] {
  return definition.sections.flatMap((section) => section.fields)
    .filter((field) => BIRTH_DATE_PATTERN.test(field.key) || BIRTH_DATE_PATTERN.test(field.label));
}

const FREE_TEXT_FIELD_TYPES = new Set<RegistrationFormField["type"]>(["TEXT", "LONG_TEXT"]);

// A narrower subset of `sensitiveFieldPattern` in
// modules/attendee-accounts/registration-answer-policy.ts (ADR 0005 §5): it
// leaves out "dietary", "age", "emergency" and the like, so the Camporee's
// "Dietary restrictions" convenience field (ADR 0005 §1) stays allowed. Food
// allergies may be listed as free text (decided on PR #418), so "allergy" is
// not a trigger word either. Only free text is checked, so the "Medical
// personnel?" checkbox and the yes/no medical-need flag never match.
const MEDICAL_FREE_TEXT_PATTERN =
  /\b(?:medic\w*|meds?|health|accessib\w*|disabil\w*|special\s*needs?|insur\w*)\b/i;

export function looksLikeMedicalFreeText(field: Pick<RegistrationFormField, "key" | "label">) {
  // Snake_case keys become words so `medical_info` matches as well as its label.
  return MEDICAL_FREE_TEXT_PATTERN.test(`${field.key.replaceAll("_", " ")} ${field.label}`);
}

/**
 * Free-text attendee fields that read as medical/health notes (#408).
 * Registration answers are stored unencrypted, so club registration refuses
 * to collect this kind of detail; only structured fields (checkbox, select,
 * yes/no) are allowed to carry it.
 */
export function medicalFreeTextFields(definition: RegistrationFormDefinition): RegistrationFormField[] {
  return attendeeFields(definition)
    .filter((field) => FREE_TEXT_FIELD_TYPES.has(field.type) && looksLikeMedicalFreeText(field));
}

const PARTNER_CLUB_KEY = "partner_club";

/** Why a published form can't be used for club registration, or null. */
export function clubFormProblem(definition: RegistrationFormDefinition) {
  if (!definition.attendeeRoster?.enabled) return "The event's form doesn't collect a list of attendees.";
  if (!attendeeNameKeys(definition)) return "The event's form has no attendee name fields.";
  if (birthDateFields(definition).length > 0) {
    return "The event's form asks for birth dates. Club registration uses the roster's age instead, so remove that question.";
  }
  const medicalFields = medicalFreeTextFields(definition);
  if (medicalFields.length > 0) {
    const labels = medicalFields.map((field) => `"${field.label}"`).join(", ");
    return `The event's form asks attendees a free-text medical, health, or accessibility question (${labels}). Registration answers aren't encrypted, so replace it with a checkbox or yes/no question and republish.`;
  }
  return clubQuestionOrderProblem(definition);
}

/**
 * The first clubs-directory question is the club itself and is locked to the director's club (#963). A form where the
 * partner club comes first would lock the wrong question, so it is refused, at publish and at registration time.
 */
export function clubQuestionOrderProblem(definition: RegistrationFormDefinition) {
  const clubQuestions = definition.sections.flatMap((section) => section.fields)
    .filter((field) => field.scope === "REGISTRATION" && field.optionSource === "CLUBS_DIRECTORY");
  if (clubQuestions.length > 1 && clubQuestions[0]!.key === PARTNER_CLUB_KEY) {
    return "The form asks for the partner club before the club itself. Move the club question first.";
  }
  return null;
}

export function lockedAttendeeFieldKeys(definition: RegistrationFormDefinition) {
  const names = attendeeNameKeys(definition);
  const age = attendeeAgeKey(definition);
  return [
    ...(names?.kind === "split" ? [names.first, names.last] : names ? [names.key] : []),
    ...(age ? [age] : []),
  ];
}

/**
 * The attendee questions a club registration does not ask again because the
 * club roster already answered them (#853).
 *
 * `locked` is the name and age: always the roster's, never editable here.
 * `changeable` is the gender and role the form took from the roster: tucked
 * away behind "Change" while they still equal the roster's current value
 * (`rosterValues`), never in the editor (`askChangeable`), so a director can
 * always correct them. A question with no answer yet (a roster with no age, a
 * role that didn't match) is listed in neither, so it is still asked.
 */
export function rosterAnsweredFieldKeys(
  definition: RegistrationFormDefinition,
  responses: Readonly<Record<string, unknown>>,
  options: {
    carriedFromRoster: boolean;
    unresolvedKeys?: readonly string[];
    rosterValues?: Readonly<Record<string, string>>;
    /** The editor path always asks them. */
    askChangeable?: boolean;
  },
): { locked: string[]; changeable: string[] } {
  const answered = (key: string) => {
    const value = responses[key];
    return typeof value === "string" ? value.trim().length > 0 : value !== undefined && value !== null;
  };
  const unresolved = new Set(options.unresolvedKeys ?? []);
  const locked = new Set(lockedAttendeeFieldKeys(definition));
  let changeable: string[] = [];
  for (const field of attendeeFields(definition)) {
    const isGender = field.key === "gender" && field.type !== "LONG_TEXT";
    const isRole = field.key === "attendee_type" && ["RADIO", "SELECT"].includes(field.type);
    if (!(isGender || isRole) || !options.carriedFromRoster || options.askChangeable) continue;
    const value = responses[field.key];
    if (answered(field.key) && !unresolved.has(field.key) && typeof value === "string" && options.rosterValues?.[field.key] === value) {
      changeable.push(field.key);
    } else if (answered(field.key)) {
      // One differs from the roster (a director's change, or a draft's): ask both rather than hide a changed answer.
      changeable = [];
      break;
    }
  }
  return {
    locked: attendeeFields(definition).map((field) => field.key)
      .filter((key) => locked.has(key) && !unresolved.has(key) && answered(key)),
    changeable,
  };
}

/** "name, age 11, Female, Pathfinder": the roster answers a card does not ask again, in words. */
export function rosterAnsweredSummary(
  fields: readonly RegistrationFormField[],
  responses: Readonly<Record<string, unknown>>,
): string {
  const nameKeys = new Set<string>([...fullNameKeys, ...splitNameKeyPairs.flatMap((pair) => [pair.first, pair.last])]);
  return fields.flatMap((field) => {
    // The person's name is already in the card's heading.
    if (nameKeys.has(field.key)) return [];
    const value = responses[field.key];
    if (typeof value !== "string" || !value.trim()) return [];
    const shown = field.optionLabels?.[value] ?? value;
    if (field.type === "NUMBER" && isAgeFieldKey(field.key)) return [`age ${shown}`];
    return [shown];
  }).join(", ");
}

/**
 * The club and its sponsoring church, read from the `Organization` record a
 * signed-in director actually directs — never from anything the client sent
 * (#482). `churchName` is null when the club has no sponsoring church on
 * file, or that church is no longer active.
 */
export type ClubDirectoryIdentity = { clubName: string; churchName: string | null };

function registrationFields(definition: RegistrationFormDefinition) {
  return definition.sections.flatMap((section) => section.fields).filter((field) => field.scope === "REGISTRATION");
}

/** The field's own spelling of `name` when the directory lists it under a
 * slightly different form (case, spacing), else `name` as is. */
function directoryChoice(field: RegistrationFormField, name: string) {
  const normalized = normalizeOrganizationName(name);
  return field.options.find((option) => normalizeOrganizationName(option) === normalized) ?? name;
}

/**
 * Registration-scope field keys a club registration locks to the
 * authenticated director's own club (#482): only the "Clubs directory"
 * field — "the club itself is locked". The church is prefilled but stays
 * editable (`clubDirectoryPrefillResponses`). Same "locked, never trust the
 * client" pattern as `lockedAttendeeFieldKeys` for roster-owned answers.
 */
export function lockedClubDirectoryFieldKeys(definition: RegistrationFormDefinition): string[] {
  // Only the first clubs-directory question is the club itself. A later one (the PBE partner club, #963) is the
  // director's own pick of another club and stays editable.
  const own = registrationFields(definition).find((field) => field.optionSource === "CLUBS_DIRECTORY");
  return own ? [own.key] : [];
}

/** The validation issue a refused partner club shows against its field. */
export function partnerClubIssue(problem: { field: RegistrationFormField; message: string }): PublicRegistrationIssue {
  return { kind: "validation", code: "INVALID_RESPONSE", fieldId: problem.field.id, key: problem.field.key, message: problem.message, path: `responses.${problem.field.key}`, attendeeIndex: null };
}

/** The partner club a team named: the directory pick, or what was typed when the pick was "Not listed" (#963). */
export function partnerClubName(responses: Readonly<Record<string, unknown>>): string {
  const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
  const picked = text(responses.partner_club);
  return picked === DIRECTORY_NOT_LISTED_VALUE ? text(responses.partner_club_other) : picked;
}

export const PARTNER_CLUB_IS_OWN_CLUB_MESSAGE = "The partner club must be a different club from your own. Choose another club, or leave this blank.";

/**
 * A later clubs-directory question (the joint team's partner club, #963) may not name the team's own club, the first
 * clubs-directory question. Returns the partner field and a message when it does, else null. "Not listed" and blank never match.
 */
export function partnerClubProblem(
  definition: RegistrationFormDefinition,
  responses: Readonly<Record<string, unknown>>,
): { field: RegistrationFormField; message: string } | null {
  const [own, ...later] = registrationFields(definition).filter((field) => field.optionSource === "CLUBS_DIRECTORY");
  if (!own) return null;
  // Only the question keyed `partner_club` is a partner: a staff-built form may ask for two clubs that can be the same one.
  const partners = later.filter((field) => field.key === PARTNER_CLUB_KEY);
  const clean = (value: unknown) => (
    typeof value === "string" && value.trim() && value.trim() !== DIRECTORY_NOT_LISTED_VALUE ? normalizeOrganizationName(value) : null
  );
  const ownName = clean(responses[own.key]);
  if (!ownName) return null;
  const clash = partners.find((field) => clean(responses[field.key]) === ownName);
  return clash ? { field: clash, message: PARTNER_CLUB_IS_OWN_CLUB_MESSAGE } : null;
}

/**
 * The registration-scope answers a club registration owns outright: the
 * "Clubs directory" field, always the director's actual club, with its
 * paired "Not listed" free-text companion cleared since a real directory
 * match is known. Applied server-side on submit (like `rosterOwnedResponses`
 * for attendees) and on amendment, so nothing the client sent for the club
 * ever reaches storage. The church is deliberately not included.
 */
export function clubDirectoryOwnedResponses(
  definition: RegistrationFormDefinition,
  identity: ClubDirectoryIdentity,
): Record<string, string | null> {
  const responses: Record<string, string | null> = {};
  if (!identity.clubName) return responses;
  const fields = registrationFields(definition);
  const ownKey = lockedClubDirectoryFieldKeys(definition)[0];
  for (const field of fields) {
    if (field.key !== ownKey) continue;
    responses[field.key] = directoryChoice(field, identity.clubName);
    // The free-text "Not listed" companion (the existing "show only when"
    // convention) no longer applies once the field is locked to a real
    // directory match, so clear it rather than leaving a stale answer.
    // Only the free-text companion shown for "Not listed" — never another
    // field that merely depends on the club answer.
    for (const companion of notListedCompanions(fields, field.key)) {
      responses[companion.key] = null;
    }
  }
  return responses;
}

const CLUB_TEXT_KEYS = new Set(["club_name", "club"]);
const CHURCH_TEXT_KEYS = new Set(["church", "church_name"]);
const CLUB_TEXT_LABEL = /^(pathfinder\s+)?club(\s+name)?$/i;
const CHURCH_TEXT_LABEL = /^(sponsoring\s+)?church(\s+name)?$/i;

/**
 * Plain TEXT fields for the club or its church (#618), for forms that ask by
 * typing rather than by picking from the directory: matched by key
 * (`club_name`, `club`, `church`, `church_name`) or label. A "not listed"
 * companion (it has a show-only-when rule) is never filled. Editable.
 */
export function clubDirectoryTextPrefill(
  definition: RegistrationFormDefinition,
  identity: ClubDirectoryIdentity,
): Record<string, string> {
  const prefill: Record<string, string> = {};
  for (const field of registrationFields(definition)) {
    if (field.type !== "TEXT" || field.optionSource || hasVisibilityRule(field)) continue;
    const label = field.label.trim();
    if (identity.clubName && (CLUB_TEXT_KEYS.has(field.key) || CLUB_TEXT_LABEL.test(label))) prefill[field.key] = identity.clubName;
    else if (identity.churchName && (CHURCH_TEXT_KEYS.has(field.key) || CHURCH_TEXT_LABEL.test(label))) prefill[field.key] = identity.churchName;
  }
  return prefill;
}

/**
 * What a new club registration opens with (#482): the locked club, plus the
 * club's sponsoring church as an editable default in any "Churches
 * directory" field. No church on file, or an inactive one, leaves the church
 * blank for the director to choose.
 */
export function clubDirectoryPrefillResponses(
  definition: RegistrationFormDefinition,
  identity: ClubDirectoryIdentity,
): Record<string, string> {
  const prefill: Record<string, string> = {};
  for (const [key, value] of Object.entries(clubDirectoryOwnedResponses(definition, identity))) {
    if (value) prefill[key] = value;
  }
  if (identity.churchName) {
    for (const field of registrationFields(definition)) {
      if (field.optionSource === "CHURCHES_DIRECTORY") prefill[field.key] = directoryChoice(field, identity.churchName);
    }
  }
  return { ...prefill, ...clubDirectoryTextPrefill(definition, identity) };
}

/**
 * A saved club draft's registration answers with the directory rules laid
 * over them (#482): the club is always the director's own (a draft can hold
 * a stale name, no club, or "Not listed", none of which the locked field
 * would let them fix), and the sponsoring church fills in only when the
 * draft has no church answer yet, so a church the director picked stays.
 */
export function clubDraftResponsesWithDirectory(
  definition: RegistrationFormDefinition,
  identity: ClubDirectoryIdentity,
  draftResponses: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...draftResponses };
  for (const [key, value] of Object.entries(clubDirectoryOwnedResponses(definition, identity))) {
    if (value === null) delete next[key];
    else next[key] = value;
  }
  const prefill = clubDirectoryPrefillResponses(definition, identity);
  for (const field of registrationFields(definition)) {
    if (field.optionSource !== "CHURCHES_DIRECTORY" || !prefill[field.key]) continue;
    const current = next[field.key];
    if (current === undefined || current === null || current === "") next[field.key] = prefill[field.key];
  }
  // Typed club and church names fill in only when the draft has no such key at all (#618).
  for (const [key, value] of Object.entries(clubDirectoryTextPrefill(definition, identity))) {
    if (next[key] === undefined) next[key] = value;
  }
  return next;
}

export type RosterPerson = {
  firstName: string;
  lastName: string;
  ageOnEventDate: number | null;
  gender: "FEMALE" | "MALE" | null;
  role?: string;
  attendeeType?: "YOUTH" | "STAFF" | "ADULT" | "UNDERAGE";
};

/** The roster-owned answers for one attendee. Names and age always come from the roster. */
export function rosterOwnedResponses(definition: RegistrationFormDefinition, person: RosterPerson) {
  const responses: Record<string, string> = {};
  const names = attendeeNameKeys(definition);
  if (names?.kind === "split") {
    responses[names.first] = person.firstName;
    responses[names.last] = person.lastName;
  } else if (names) {
    responses[names.key] = formatPersonName(person);
  }
  const age = attendeeAgeKey(definition);
  if (age && person.ageOnEventDate !== null) responses[age] = String(person.ageOnEventDate);
  return responses;
}

/** A starting answer for gender when the form asks and offers a matching option. */
export function rosterGenderPrefill(definition: RegistrationFormDefinition, person: RosterPerson) {
  if (!person.gender) return {};
  const field = attendeeFields(definition).find((candidate) => candidate.key === "gender");
  const wanted = person.gender === "FEMALE" ? "female" : "male";
  const option = field?.options.find((candidate) => candidate.toLowerCase() === wanted);
  return field && option ? { [field.key]: option } : {};
}

// Staff, adult, and underage prefill from the roster's own attendee type,
// since that's read directly off the roster rather than guessed among many
// options. Youth are never guessed this way (#483): a youth's role only
// prefills when the roster's own role matches a configured option, and a
// blank or unrecognized youth role (e.g. "Teen Leader") is left for the
// director to pick — never silently defaulted to a role like Pathfinder.
const TYPE_OPTION_NAMES: Record<string, string[]> = {
  STAFF: ["staff", "coach"],
  ADULT: ["adult", "staff", "coach"],
  UNDERAGE: ["child", "underage"],
};

function roleField(definition: RegistrationFormDefinition) {
  return attendeeFields(definition).find((candidate) => (
    candidate.key === "attendee_type" && ["RADIO", "SELECT"].includes(candidate.type) && candidate.options.length > 0
  )) ?? null;
}

function optionsByName(field: RegistrationFormField) {
  return new Map(field.options.map((option) => [option.trim().toLowerCase(), option]));
}

/**
 * The form's option for a roster role. An Adventurer club's youth role, "Adventurer", answers the form's "Pathfinder"
 * choice when the form has no Adventurer one (#1517); that choice is shown to them as "Adventurer".
 */
function roleOption(byName: Map<string, string>, rosterRole: string | null | undefined) {
  const role = rosterRole?.trim().toLowerCase();
  if (!role) return undefined;
  return byName.get(role) ?? (role === "adventurer" ? byName.get("pathfinder") : undefined);
}

/**
 * A starting answer for the form's roster-role question (e.g. Pathfinder,
 * TLT, Staff, Child), so a director doesn't re-pick it for every person. The
 * roster's own role wins when it matches an option; otherwise its type does
 * (staff, adult, underage only — see above). Only a prefill: the director
 * can still change it. A role that doesn't match, or a blank youth role,
 * prefills nothing; `unmatchedRosterRole` reports the former so the form can
 * prompt for it instead of leaving it silently blank (#483).
 */
export function rosterRolePrefill(definition: RegistrationFormDefinition, person: RosterPerson) {
  const field = roleField(definition);
  if (!field) return {};
  const byName = optionsByName(field);
  const fromRole = roleOption(byName, person.role);
  const typeNames = person.attendeeType ? TYPE_OPTION_NAMES[person.attendeeType] ?? [] : [];
  const fromType = fromRole ? undefined : typeNames.map((name) => byName.get(name)).find(Boolean);
  const option = fromRole ?? fromType;
  return option ? { [field.key]: option } : {};
}

/**
 * The roster's carried-over role, when it's given but doesn't match any of
 * the form's configured role options (e.g. "Teen Leader") — never silently
 * dropped or defaulted (#483). Null when the role is blank or matches.
 */
export function unmatchedRosterRole(definition: RegistrationFormDefinition, person: Pick<RosterPerson, "role">): string | null {
  const field = roleField(definition);
  if (!field) return null;
  const role = person.role?.trim();
  if (!role) return null;
  return roleOption(optionsByName(field), role) ? null : role;
}

/**
 * The roster's carried-over gender, when it's given but the form's gender
 * field offers no matching option — never silently dropped (#483). Null when
 * there's no gender, or it matches.
 */
export function unmatchedRosterGender(definition: RegistrationFormDefinition, person: Pick<RosterPerson, "gender">): string | null {
  if (!person.gender) return null;
  const field = attendeeFields(definition).find((candidate) => candidate.key === "gender");
  if (!field) return null;
  const wanted = person.gender === "FEMALE" ? "female" : "male";
  const matched = field.options.some((option) => option.trim().toLowerCase() === wanted);
  return matched ? null : (person.gender === "FEMALE" ? "Female" : "Male");
}

export type RosterCarryoverMismatch = { fieldKey: string; label: string; value: string };

/**
 * Every roster-carried value that doesn't match a configured form option, so
 * the form can show "Couldn't match '…' — pick one" instead of leaving the
 * field silently blank (#483).
 */
export function rosterCarryoverMismatches(definition: RegistrationFormDefinition, person: RosterPerson): RosterCarryoverMismatch[] {
  const mismatches: RosterCarryoverMismatch[] = [];
  const role = unmatchedRosterRole(definition, person);
  const roleFieldRef = roleField(definition);
  if (role && roleFieldRef) mismatches.push({ fieldKey: roleFieldRef.key, label: roleFieldRef.label, value: role });
  const gender = unmatchedRosterGender(definition, person);
  const genderFieldRef = attendeeFields(definition).find((candidate) => candidate.key === "gender");
  if (gender && genderFieldRef) mismatches.push({ fieldKey: genderFieldRef.key, label: genderFieldRef.label, value: gender });
  return mismatches;
}

/**
 * Whether a director may still reopen a submitted club registration (H3b,
 * #366): only while registration is open, judged in the event's own time
 * zone, the same "open" the submit path requires. An event with no closing
 * date stays editable through its start date and closes the day after.
 * `today` and `eventDate` are calendar dates in the event's time zone.
 */
export function clubRegistrationEditWindow(input: {
  phase: "DRAFT" | "UPCOMING" | "OPEN" | "CLOSED";
  registrationClosesOn: string | null;
  today: string;
  eventDate: string;
  /** The event's last day has passed (#575): say so rather than quote a later closing date. */
  ended?: boolean;
  /** The registration's location (#413): the messages name it instead of the whole event. */
  locationName?: string | null;
}): { open: true } | { open: false; message: string } {
  const subject = input.locationName ? input.locationName : null;
  if (input.phase === "UPCOMING" || input.phase === "DRAFT") {
    return { open: false, message: `Registration for ${subject ?? "this event"} isn't open, so your registration can't be changed right now. Contact the event team.` };
  }
  if (input.phase === "CLOSED" && input.ended) {
    const closed = subject ? `Registration for ${subject} has closed.` : registrationClosedMessage;
    return { open: false, message: `${closed} Contact the event team to add or remove someone.` };
  }
  if (input.phase === "CLOSED") {
    const closing = input.registrationClosesOn ? ` after ${formatCalendarDate(input.registrationClosesOn)}` : "";
    return { open: false, message: `${subject ? `Registration for ${subject} closed` : "Registration closed"}${closing}. Contact the event team to add or remove someone.` };
  }
  if (!input.registrationClosesOn && input.today > input.eventDate) {
    return { open: false, message: "This event is under way, so your registration can't be changed here. Contact the event team to add or remove someone." };
  }
  return { open: true };
}

/** "2026-12-05" as "December 5, 2026", without letting a time zone move the day. */
export function formatCalendarDate(calendarDate: string) {
  const [year, month, day] = calendarDate.split("-").map(Number);
  if (!year || !month || !day) return calendarDate;
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-US", {
    timeZone: "UTC", month: "long", day: "numeric", year: "numeric",
  });
}

