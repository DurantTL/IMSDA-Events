import { z } from "zod";
import type { StatusWord } from "@/modules/registrations/status-words";
import { REGISTRATION_MANAGE_API_SENTINEL, REGISTRATION_MANAGE_LINK_SENTINEL } from "@/modules/communications/manage-link";
import { clubFormProblem, lockedClubDirectoryFieldKeys } from "@/modules/club-registrations/domain";
import { DIRECTORY_NOT_LISTED_VALUE, isFieldVisible, notListedCompanionKey, type RegistrationFormDefinition } from "@/modules/forms/definition";
import { CHURCH_BILLED_NOTICE } from "@/modules/club-registrations/per-person-price";
import type { TeamSettings } from "@/modules/club-teams/domain";
import { clubMemberWording } from "@/modules/organizations/club-kind";

/**
 * The general registration link (#931): one public link per club event where a club director with no account registers a
 * team (the Pathfinder Bible Experience). The director picks the club on the form, and that pick is the match:
 *
 * - the submitted director email belongs to a current director or deputy of that club: the team becomes an ordinary club
 *   registration for it at once;
 * - anything else (another email, or "Not listed"): the team waits as a pending submission (`GeneralLinkSubmission`) until
 *   staff confirm the club or choose the right one.
 *
 * Pure rules, shared by the server, the public page and the tests.
 */

/** The public path of an event's general registration link. Beside `/register/<event>/group`, ahead of the `[formSlug]` route. */
export function generalLinkPath(eventSlug: string) {
  return `/register/${encodeURIComponent(eventSlug)}/general`;
}

/** The link as staff copy it: the app's address and the path. */
export function generalLinkUrl(baseUrl: string, eventSlug: string) {
  return `${baseUrl.replace(/\/+$/, "")}${generalLinkPath(eventSlug)}`;
}

/** The label staff and directors see for the link's registrants. */
export const GENERAL_LINK_LABEL = "Register without an account";

/** The rate-limit form key, apart from the event's ordinary form and the group link. */
export const GENERAL_LINK_RATE_LIMIT_FORM = "general";

/** The most a "reason" for a rejection may hold. */
export const REJECT_REASON_MAX = 500;

/**
 * A director email as it is compared: trimmed and lowercase (Unicode-normalized), the form `AttendeeAccount.email` and
 * `Person.normalizedEmail` are kept in. Comparison is exact on this form, never a "contains" or a domain match.
 */
export function normalizeDirectorEmail(value: string) {
  return value.normalize("NFKC").trim().toLowerCase();
}

/** What the browser sends beside the form answers. */
export const generalLinkExtrasSchema = z.object({
  locationId: z.string().trim().min(1).max(100).nullish(),
  teamName: z.string().max(200).nullish(),
});

export type GeneralLinkExtras = z.infer<typeof generalLinkExtrasSchema>;

/**
 * Whether the link's sign-ups are teams (#1517): the event has a team rule. Without one a sign-up is the club itself, and the
 * page, emails and staff list say "club" instead of "team". A saved settings row with everything left off is no team rule.
 */
export function generalLinkUsesTeams(settings: Pick<TeamSettings, "allowMultipleTeams" | "minTeamMembers" | "maxTeamMembers" | "maxMemberAge"> | null | undefined) {
  if (!settings) return false;
  return settings.allowMultipleTeams || settings.minTeamMembers !== null || settings.maxTeamMembers !== null || settings.maxMemberAge !== null;
}

/** Whether the event is for Adventurer clubs only (#1517). */
export function isAdventurerOnly(clubKinds: readonly string[] | null | undefined) {
  return clubKinds?.length === 1 && clubKinds[0] === "ADVENTURER";
}

/** The form's church question (the first one that picks from the church directory), or null. */
export function generalLinkChurchFieldKey(definition: RegistrationFormDefinition): string | null {
  return definition.sections.flatMap((section) => section.fields)
    .find((field) => field.scope === "REGISTRATION" && field.optionSource === "CHURCHES_DIRECTORY")?.key ?? null;
}

/** The church answer on a submission: the directory church picked, or what was typed under "Not listed". "" when none. */
export function generalLinkChurchAnswer(definition: RegistrationFormDefinition, responses: Readonly<Record<string, unknown>>) {
  const key = generalLinkChurchFieldKey(definition);
  const picked = key && typeof responses[key] === "string" ? (responses[key] as string).trim() : "";
  if (picked !== DIRECTORY_NOT_LISTED_VALUE) return picked.slice(0, 200);
  const otherKey = key ? notListedCompanionKey(definition.sections.flatMap((section) => section.fields), key) : null;
  return (otherKey && typeof responses[otherKey] === "string" ? (responses[otherKey] as string).trim() : "").slice(0, 200);
}

/**
 * The church question a "Not listed" club must answer on an Adventurer-only event, or null: none, hidden by the form's
 * show-when rule for these answers, or with no box to type a church that isn't in the list.
 */
export function generalLinkChurchNeededKey(definition: RegistrationFormDefinition, responses: Record<string, unknown>): string | null {
  const key = generalLinkChurchFieldKey(definition);
  const fields = definition.sections.flatMap((section) => section.fields);
  const field = fields.find((entry) => entry.key === key);
  if (!key || !field || notListedCompanionKey(fields, key) === null) return null;
  return isFieldVisible(field, responses) ? key : null;
}

/** What an Adventurer-only event tells a director who picked "Not listed" and left the church empty. */
export const CHURCH_NEEDED_MESSAGE = "Choose your church, or choose \"Not listed\" and type it. We need it to add your club.";

/** The registration-scope club directory field, whatever its key. The first one is the club the director picks. */
export function generalLinkClubFieldKey(definition: RegistrationFormDefinition): string | null {
  return lockedClubDirectoryFieldKeys(definition)[0] ?? null;
}

/** The "Not listed" companion text field of the club field, when the form has one. */
export function generalLinkClubOtherKey(definition: RegistrationFormDefinition, clubKey: string): string | null {
  return notListedCompanionKey(definition.sections.flatMap((section) => section.fields), clubKey);
}

/** The line under the club menu on the public general link form (#1031). */
export const GENERAL_LINK_NOT_LISTED_HELP = "Club not listed? Choose 'Not listed' and type your club's name. We'll add it.";

/**
 * The form as the general link shows it: the club question carries the "Not listed" line, unless the form words its own or has no
 * "Not listed" name field to type into (then the line would promise something the form cannot take).
 */
export function generalLinkDisplayDefinition<T extends RegistrationFormDefinition>(input: T, options: { adventurerOnly?: boolean } = {}): T {
  const definition = options.adventurerOnly ? adventurerWording(input) : input;
  const clubKey = generalLinkClubFieldKey(definition);
  if (!clubKey || generalLinkClubOtherKey(definition, clubKey) === null) return definition;
  return {
    ...definition,
    sections: definition.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => (field.key === clubKey && !field.helpText ? { ...field, helpText: GENERAL_LINK_NOT_LISTED_HELP } : field)),
    })),
  };
}

/**
 * For an Adventurer-only event (#1517): the club question and its section read "Adventurer" where the form's starting words say
 * "Pathfinder", and the church question says when it is needed. Display only; keys, choices and saved answers are unchanged.
 */
function adventurerWording<T extends RegistrationFormDefinition>(definition: T): T {
  const clubKey = generalLinkClubFieldKey(definition);
  const found = generalLinkChurchFieldKey(definition);
  // The "needed" line only where the server can ask for it: a church question with a box to type an unlisted one.
  const churchKey = found && notListedCompanionKey(definition.sections.flatMap((section) => section.fields), found) !== null ? found : null;
  const word = (text: string) => clubMemberWording(text, "ADVENTURER");
  return {
    ...definition,
    sections: definition.sections.map((section) => {
      const holdsClub = section.fields.some((field) => field.key === clubKey);
      return {
        ...section,
        ...(holdsClub && section.description ? { description: word(section.description) } : {}),
        fields: section.fields.map((field) => {
          if (field.key === clubKey) return { ...field, label: word(field.label) };
          if (field.key === churchKey && !field.required && !field.helpText) return { ...field, helpText: "Needed if your club is not listed." };
          return field;
        }),
      };
    }),
  };
}

/** Why a form can't be used through the general link, or null. */
export function generalLinkFormProblem(definition: RegistrationFormDefinition): string | null {
  const base = clubFormProblem(definition);
  if (base) return base;
  if (generalLinkClubFieldKey(definition) === null) {
    return "The event's form has no club question that picks from the directory, so a team can't be matched to its club.";
  }
  return null;
}

/** The club answer on a submission: the directory club's name, or "Not listed" and what was typed. */
export function generalLinkClubAnswer(definition: RegistrationFormDefinition, responses: Readonly<Record<string, unknown>>) {
  const clubKey = generalLinkClubFieldKey(definition);
  const picked = clubKey && typeof responses[clubKey] === "string" ? (responses[clubKey] as string).trim() : "";
  const notListed = picked === DIRECTORY_NOT_LISTED_VALUE;
  const otherKey = clubKey ? generalLinkClubOtherKey(definition, clubKey) : null;
  const typed = otherKey && typeof responses[otherKey] === "string" ? (responses[otherKey] as string).trim() : "";
  return {
    /** The directory club's name when one was picked, else null. */
    directoryName: picked && !notListed ? picked : null,
    notListed,
    /** What staff see as the club the director meant. */
    asEntered: (notListed ? typed : picked).slice(0, 200),
  };
}

/** A confirmation code for a team that waits for staff. Distinct from a registration's `REG-` code. */
export function pendingConfirmationCode(randomHex: string, teams = true) {
  return `${teams ? "PBE" : "CLUB"}-${randomHex.slice(0, 10).toUpperCase()}`;
}

// ---------------------------------------------------------------------------------------------
// Words the director and staff read
// ---------------------------------------------------------------------------------------------

/**
 * What the public page says after any accepted submission, whatever the team's club or email. It is the same words, reference
 * format, price and fields for a team attached at once and one waiting for staff, so the answer never tells a visitor whether an
 * email is a club's director. The details go to the email address that was typed.
 */
export const GENERAL_LINK_RECEIVED_MESSAGE =
  "We have your team's registration, and it is saved. Check the email address you entered for the details; the event team confirms which club it belongs to when that is needed. There is no fee.";

/** The same answer for a sign-up of a club with no teams (#1517): "club" for "team", and the church bill when there is a price. */
export function generalLinkReceivedMessage(input: { teams: boolean; noCost: boolean }) {
  if (input.teams) return GENERAL_LINK_RECEIVED_MESSAGE;
  return `We have your club's registration, and it is saved. Check the email address you entered for the details; the event team confirms which club it belongs to when that is needed. ${input.noCost ? "There is no fee." : CHURCH_BILLED_NOTICE}`;
}

export const GENERAL_LINK_TOO_MANY_MESSAGE = "Too many registrations right now; please try again later.";

/** Most waiting teams one event takes in a rolling hour, from anyone: a cap on what a flood can queue for staff. */
export const PENDING_SUBMISSIONS_PER_HOUR = 60;

/** Staff are told about waiting teams in one digest per event per window, never one email per team. */
export const STAFF_DIGEST_WINDOW_MS = 15 * 60 * 1000;

/** A waiting team's answers are kept until this many days after the event ends, then removed (the submission is marked EXPIRED). */
export const PENDING_RETENTION_DAYS = 30;

/** The team name as it appears in an email to whoever submitted: cut at 60 characters, with nothing else they typed. */
export const EMAIL_TEAM_NAME_MAX = 60;

export function teamNameForEmail(name: string) {
  const trimmed = [REGISTRATION_MANAGE_LINK_SENTINEL, REGISTRATION_MANAGE_API_SENTINEL]
    .reduce((text, sentinel) => text.replaceAll(sentinel, ""), name)
    .replace(/\s+/g, " ")
    .trim();
  return trimmed.length > EMAIL_TEAM_NAME_MAX ? `${trimmed.slice(0, EMAIL_TEAM_NAME_MAX - 1).trimEnd()}\u2026` : trimmed;
}

/** The fixed 15-minute window a moment falls in, for the staff digest's one-per-window key. */
export function staffDigestWindow(now: Date) {
  return Math.floor(now.getTime() / STAFF_DIGEST_WINDOW_MS);
}

/** The day after which a still-waiting team's answers are removed: 30 days after the event's end. */
export function pendingRetentionCutoff(now: Date) {
  return new Date(now.getTime() - PENDING_RETENTION_DAYS * 24 * 60 * 60 * 1000);
}

export function pendingDirectorEmail(input: { eventName: string; teamName: string; confirmationCode: string; teams?: boolean }) {
  if (input.teams === false) {
    return {
      subject: `We have your club registration for ${input.eventName}`,
      bodyText: [
        `Thank you. We received your club's registration for ${input.eventName}.`,
        "",
        "The event team will confirm which club it belongs to. Nothing more is needed from you. You will get another email when it is attached to your club.",
        "",
        `Reference: ${input.confirmationCode}`,
      ].join("\n"),
    };
  }
  return {
    subject: `We have your team registration for ${input.eventName}`,
    bodyText: [
      `Thank you. We received the registration for the team "${teamNameForEmail(input.teamName)}" for ${input.eventName}.`,
      "",
      "The event team will confirm which club the team belongs to. Nothing more is needed from you. You will get another email when the team is attached to its club.",
      "",
      `Reference: ${input.confirmationCode}`,
    ].join("\n"),
  };
}

/** The line at the top of the director's one email (#931): attached to the club, or, when there was no room, on the waitlist. */
export function matchedConfirmationNote(input: { teamName: string; clubName: string; confirmationCode: string; waitlisted?: boolean; teams?: boolean }) {
  if (input.teams === false) {
    return input.waitlisted
      ? `Your registration was matched to ${input.clubName}, but there is no room right now, so it is on the waitlist. It is not a confirmed registration yet. Reference: ${input.confirmationCode}.`
      : `Your registration is attached to ${input.clubName}. Reference: ${input.confirmationCode}.`;
  }
  const team = teamNameForEmail(input.teamName);
  return input.waitlisted
    ? `Your team "${team}" was matched to ${input.clubName}, but there is no room right now, so it is on the waitlist. It is not a confirmed registration yet. Reference: ${input.confirmationCode}.`
    : `Your team "${team}" is attached to ${input.clubName}. Reference: ${input.confirmationCode}.`;
}

export function rejectedDirectorEmail(input: { eventName: string; teamName: string; confirmationCode: string; reason: string; teams?: boolean }) {
  const teams = input.teams !== false;
  return {
    subject: `Your ${teams ? "team" : "club"} registration for ${input.eventName} was not accepted`,
    bodyText: [
      `${teams ? `The registration for the team "${teamNameForEmail(input.teamName)}"` : "Your club's registration"} for ${input.eventName} was not accepted by the event team.`,
      "",
      `Reason: ${input.reason}`,
      "",
      "If this looks wrong, reply to this email or contact the event team.",
      "",
      `Reference: ${input.confirmationCode}`,
    ].join("\n"),
  };
}

/** One digest for all the teams waiting in an event: the count and the review link, nothing a submitter typed. */
export function staffPendingDigestNotice(input: { eventName: string; waitingCount: number; reviewUrl: string; teams?: boolean }) {
  const teams = input.teams !== false;
  const one = teams ? "team is" : "registration is";
  const many = teams ? "teams are" : "registrations are";
  return {
    subject: `${teams ? "Teams" : "Registrations"} waiting for club confirmation: ${input.eventName}`,
    bodyText: [
      `${input.waitingCount} ${input.waitingCount === 1 ? one : many} waiting for club confirmation for ${input.eventName} (registered through the general registration link).`,
      "",
      `Confirm or change the club: ${input.reviewUrl}`,
      "",
      "You get at most one of these emails every 15 minutes for the event.",
    ].join("\n"),
  };
}

export const GENERAL_LINK_STATUS_LABEL = {
  PENDING: "Pending approval",
  CONFIRMED: "Attached to a club",
  REJECTED: "Cancelled",
  EXPIRED: "Expired",
} as const satisfies Record<"PENDING" | "CONFIRMED" | "REJECTED" | "EXPIRED", StatusWord | "Attached to a club" | "Expired">;
