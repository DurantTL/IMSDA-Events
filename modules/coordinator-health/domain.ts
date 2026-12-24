import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import { formatPersonName } from "@/lib/person-name";
import { readFoodAnswers, shownDietaryText, type AnswerLabels } from "@/modules/registrations/dietary-answers";

/**
 * Coordinator health view (#658, ADR 0005 Addendum C). Pure rules: who may see
 * what, the event window, and how existing answers become one sheet. Nothing
 * here reads or writes the database.
 *
 * Only these things are ever shown, per attendee of a club event:
 * - the `food_allergies` and `dietary_needs` (or `dietary_restrictions`) answers, labelled as entered (not a full
 *   allergy record);
 * - the yes/no `medical_or_accessibility_need` flag;
 * - emergency contacts from two club forms (the permission slip's
 *   `emergency_contact_phone`, the passenger list's `passenger_N_emergency_contact`).
 * Every other field on those forms is ignored. Medications are not collected.
 */

export const HEALTH_TEXT = {
  dietaryLabel: "Dietary restrictions / allergies (as entered)",
  dietaryHelp: "What the club entered at registration. It is not a full allergy record.",
  medicalFlagLabel: "Medical or accessibility need flag",
  medicalFlagHelp: "Yes or no only. The club director knows the details.",
  medicationsLabel: "Medications",
  medicationsValue: "Not collected",
  medicationsHelp: "The encrypted Health record (#611) will add medications.",
  emergencyLabel: "Emergency contact",
  confidential: "CONFIDENTIAL: health information for event care only. Do not copy, post, or share.",
} as const;

export const PERMISSION_SLIP_KEY = "off_premises_permission_slip";
export const PASSENGER_LIST_KEY = "transportation_passenger_list";
export const HEALTH_FORM_KEYS = [PERMISSION_SLIP_KEY, PASSENGER_LIST_KEY] as const;
export const PASSENGER_SLOTS = 20;

/** The only keys read from the sealed or plain answers of the two forms. Every other key stays unread. */
export const SLIP_EMERGENCY_KEY = "emergency_contact_phone";
export const passengerNameKey = (slot: number) => `passenger_${slot}_name`;
export const passengerEmergencyKey = (slot: number) => `passenger_${slot}_emergency_contact`;

export const ACTIVITY_DATE_KEY = "activity_date";
export const ATTENDEE_MEDICAL_FLAG_KEY = "medical_or_accessibility_need";

// ---------------------------------------------------------------------------
// The event window: one definition shared with the Health Record (#923)

export { HEALTH_WINDOW_DAYS, healthWindowEndsOn, healthWindowOpen } from "@/modules/events/health-window";

// ---------------------------------------------------------------------------
// Who may see it

export type HealthActor =
  | { kind: "ATTENDEE"; accountId: string }
  | { kind: "STAFF_ACTING"; userId: string; actAsId: string; viaClubsAdministrator?: true };

export type HealthViewer =
  /** Automatic. A staff account, which already passed two-step sign-in. */
  | { kind: "SYSTEM_ADMIN"; userId: string }
  /** Holds VIEW_HEALTH_INFORMATION on these events only (granted by a system administrator). */
  | { kind: "HEALTH_ROLE"; userId: string; eventIds: readonly string[]; viaYouthAdministrator?: true }
  /** Automatic. An active Area Coordinator who passed the second step, for the clubs of `kinds` (their ministries, #843) only. */
  | { kind: "AREA_COORDINATOR"; accountId: string; kinds: readonly ClubKindValue[] }
  /** The club's own director or deputy, for that club only. */
  | { kind: "CLUB_LEADER"; organizationId: string; actor: HealthActor };

export function viewerCanSeeEvent(viewer: HealthViewer, eventId: string) {
  return viewer.kind !== "HEALTH_ROLE" || viewer.eventIds.includes(eventId);
}

export function viewerCanSeeClub(viewer: HealthViewer, organizationId: string) {
  return viewer.kind !== "CLUB_LEADER" || viewer.organizationId === organizationId;
}

/** Audit fields that say who looked, never what they saw. */
export function healthAuditActor(viewer: HealthViewer): {
  actorUserId?: string;
  metadata: { viewerKind: HealthViewer["kind"]; actorAttendeeAccountId?: string; actAsId?: string; actorRole?: "CLUBS_ADMINISTRATOR" | "YOUTH_ADMINISTRATOR" };
} {
  switch (viewer.kind) {
    case "SYSTEM_ADMIN":
      return { actorUserId: viewer.userId, metadata: { viewerKind: viewer.kind } };
    case "HEALTH_ROLE":
      return { actorUserId: viewer.userId, metadata: { viewerKind: viewer.kind, ...(viewer.viaYouthAdministrator ? { actorRole: "YOUTH_ADMINISTRATOR" as const } : {}) } };
    case "AREA_COORDINATOR":
      return { metadata: { viewerKind: viewer.kind, actorAttendeeAccountId: viewer.accountId } };
    case "CLUB_LEADER":
      return viewer.actor.kind === "ATTENDEE"
        ? { metadata: { viewerKind: viewer.kind, actorAttendeeAccountId: viewer.actor.accountId } }
        : { actorUserId: viewer.actor.userId, metadata: { viewerKind: viewer.kind, actAsId: viewer.actor.actAsId, ...(viewer.actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" as const } : {}) } };
  }
}

// ---------------------------------------------------------------------------
// Building the sheet

export type EmergencyContact = {
  value: string;
  formName: string;
  /** ISO date the form was submitted. */
  submittedOn: string | null;
  /** Roster-linked slips are exact; passenger lists are matched by name within the club. */
  matchedBy: "ROSTER_MEMBER" | "NAME";
  kind: "PHONE_ONLY" | "NAME_AND_PHONE";
  /** A permission slip whose activity date falls within the event's dates. */
  forThisEvent: boolean;
};

/**
 * Why an attendee has no contact shown. "None on file" means no slip and no
 * passenger list reached them; the other two mean a passenger list exists for
 * the club but could not be tied to this person.
 */
export type EmergencyStatus = "NONE_ON_FILE" | "NO_CONTACT_MATCHED" | "AMBIGUOUS_NAME";

export type HealthAttendeeRow = {
  attendeeId: string;
  name: string;
  dietary: string | null;
  medicalFlag: "Yes" | "No" | null;
  emergencyContacts: EmergencyContact[];
  emergencyStatus: EmergencyStatus;
  /** The attendee's roster member in this club (#1618), for the per-attendee Health Record link; null when none matches. */
  rosterMemberId: string | null;
};

/**
 * The roster row an attendee's Health Record link points at (#1618). Only an
 * ACTIVE row counts, because the Health Record page loads active members only;
 * of those, the later club year wins when an event spans two. None gives null.
 */
export function pickRosterMemberId(rows: ReadonlyArray<{ id: string; clubYear?: string | null; status?: string | null }>): string | null {
  const active = rows.filter((row) => row.status === "ACTIVE").sort((a, b) => (b.clubYear ?? "").localeCompare(a.clubYear ?? ""));
  return active[0]?.id ?? null;
}

export type HealthClubSheet = {
  organizationId: string;
  /** The team's key (#809), when the club registered several; tells a club's sheets apart. */
  teamKey?: string;
  clubName: string;
  attendees: HealthAttendeeRow[];
};

function shortText(value: unknown, max: number) {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

export function normalizeName(first: string, last: string) {
  return formatPersonName({ firstName: first, lastName: last }).replace(/\s+/g, " ").trim().toLocaleLowerCase("en-US");
}

export function dietaryFromResponses(responses: unknown, labels?: AnswerLabels) {
  return shownDietaryText(readFoodAnswers(responses, { labels, maxPerAnswer: 500 })) || null;
}

export function medicalFlagFromResponses(responses: unknown): "Yes" | "No" | null {
  if (!responses || typeof responses !== "object") return null;
  const value = shortText((responses as Record<string, unknown>)[ATTENDEE_MEDICAL_FLAG_KEY], 10);
  return value === "Yes" || value === "No" ? value : null;
}

export type SlipEmergencyInput = { rosterMemberId: string | null; formName: string; submittedAt: Date | null; emergencyPhone: unknown; activityDate?: unknown; event?: { startsOn: string; endsOn: string } };
export type PassengerEmergencyInput = {
  formName: string;
  submittedAt: Date | null;
  passengers: Array<{ name: unknown; emergencyContact: unknown }>;
};

export function slipContact(input: SlipEmergencyInput): EmergencyContact | null {
  const value = shortText(input.emergencyPhone, 60);
  if (!value) return null;
  const activity = typeof input.activityDate === "string" ? input.activityDate.trim() : "";
  const forThisEvent = Boolean(input.event && /^\d{4}-\d{2}-\d{2}$/.test(activity) && activity >= input.event.startsOn && activity <= input.event.endsOn);
  return { value, formName: input.formName, submittedOn: input.submittedAt?.toISOString().slice(0, 10) ?? null, matchedBy: "ROSTER_MEMBER", kind: "PHONE_ONLY", forThisEvent };
}

export function passengerContacts(input: PassengerEmergencyInput) {
  return input.passengers.flatMap((passenger) => {
    const name = shortText(passenger.name, 120);
    const value = shortText(passenger.emergencyContact, 200);
    if (!name || !value) return [];
    return [{
      name,
      contact: {
        value,
        formName: input.formName,
        submittedOn: input.submittedAt?.toISOString().slice(0, 10) ?? null,
        matchedBy: "NAME" as const,
        kind: "NAME_AND_PHONE" as const,
        forThisEvent: false,
      } satisfies EmergencyContact,
    }];
  });
}

/** Slips for this event first; otherwise the order they were given in. */
export function sortContacts(contacts: EmergencyContact[]) {
  return [...contacts].sort((left, right) => Number(right.forThisEvent) - Number(left.forThisEvent));
}

/** The calendar dates (event time zone) the event runs from and to, for matching a slip's activity date. */
export function eventCalendarDates(event: { startsAt: Date; endsAt: Date; timezone: string }) {
  return {
    startsOn: calendarDateInEventTimeZone(event.startsAt, event.timezone),
    endsOn: calendarDateInEventTimeZone(event.endsAt, event.timezone),
  };
}

/** Keeps only the answers this view may use, dropping every other key the moment a form is opened. */
export function pickHealthAnswers(answers: Record<string, unknown>) {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(answers)) {
    if (HEALTH_ANSWER_KEY.test(key)) kept[key] = value;
  }
  return kept;
}

const HEALTH_ANSWER_KEY = new RegExp(`^(?:${SLIP_EMERGENCY_KEY}|${ACTIVITY_DATE_KEY}|passenger_(?:[1-9]|1\\d|20)_(?:name|emergency_contact))$`);

/** Sorts a club's attendees by name for a stable sheet. */
export function sortAttendees(rows: HealthAttendeeRow[]) {
  return [...rows].sort((left, right) => left.name.localeCompare(right.name, "en-US"));
}

/** Where an Area Coordinator opens an event's health sheet (#1618); the page itself decides who gets in. */
export function areaHealthHref(eventId: string) {
  return `/account/area/health?event=${encodeURIComponent(eventId)}`;
}

/** An Area Coordinator's per-attendee Health Record page (#1618); that page does its own switch, step and window checks. */
export function areaAttendeeHealthHref(eventId: string, organizationId: string, memberId: string) {
  return `/account/area-clubs/health/${encodeURIComponent(eventId)}/${encodeURIComponent(organizationId)}/${encodeURIComponent(memberId)}`;
}
