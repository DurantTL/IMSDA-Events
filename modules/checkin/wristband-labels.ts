import { formatPersonName } from "@/lib/person-name";
import type { RegistrationRecord } from "@/modules/registrations/repository";
import { CAFE_REFERENCE_CONFIGURED, cafeReferenceFor } from "@/modules/checkin/wristband-cafe-reference";

/** Every registered attendee younger than this on the event date gets a wristband (#683, option A). */
export const WRISTBAND_UNDER_AGE = 12;

/** Longest name printed. The page shrinks the text to a 7pt floor, then this cuts with an ellipsis. */
export const WRISTBAND_NAME_MAX_CHARS = 24;

/**
 * One wristband. It carries only a display name and the QR payload: never a
 * birth date, an age, a confirmation code or an attendee id.
 */
export type WristbandLabel = {
  name: string;
  qrPayload: string;
};

export type WristbandSet = {
  labels: WristbandLabel[];
  /**
   * Attendees whose age could not be worked out and whose type is not Adult
   * (so they could be children); they get no wristband and staff should check them.
   */
  unknownAgeCount: number;
  /** True only when the QR payload is the cafe's real value. */
  cafeConfigured: boolean;
};

/** "First Last" on one line, whitespace collapsed, cut with an ellipsis past the limit. */
export function wristbandDisplayName(firstName: string, lastName: string) {
  const full = formatPersonName({ firstName, lastName }).replace(/\s+/g, " ").trim();
  const characters = Array.from(full);
  if (characters.length <= WRISTBAND_NAME_MAX_CHARS) return full;
  return `${characters.slice(0, WRISTBAND_NAME_MAX_CHARS - 1).join("").trimEnd()}…`;
}

/**
 * Wristbands for the active attendees under 12 on `eventDate` (YYYY-MM-DD, the
 * event's first day in its own time zone). The age is worked out here, on the
 * server; a child who turns 12 on the event date does not get one. An attendee
 * with no usable birth date or age is never guessed at: they are counted so
 * staff can look. The age rule is passed in by the page, so this module never
 * reads the guardian declaration.
 */
export type WristbandAgeStatus = (answers: Record<string, unknown>, eventDate: string, underAge: number) => "MINOR" | "UNKNOWN" | string;

export function buildWristbandLabels(
  registrations: RegistrationRecord[],
  eventDate: string,
  ageStatus: WristbandAgeStatus,
): WristbandSet {
  const people = registrations.flatMap((registration) => registration.attendees.map((attendee) => ({
    attendeeId: attendee.id,
    firstName: attendee.firstName,
    lastName: attendee.lastName,
    attendeeType: attendee.attendeeType,
    status: ageStatus((attendee.responses ?? {}) as Record<string, unknown>, eventDate, WRISTBAND_UNDER_AGE),
    confirmationCode: registration.confirmationCode,
  })));

  const under = people
    .filter((person) => person.status === "MINOR")
    .sort((left, right) => (
      left.lastName.localeCompare(right.lastName)
      || left.firstName.localeCompare(right.firstName)
      || left.confirmationCode.localeCompare(right.confirmationCode)
    ));
  const references = under.map((person) => cafeReferenceFor({ attendeeId: person.attendeeId }));
  return {
    labels: under.map((person, index) => ({
      name: wristbandDisplayName(person.firstName, person.lastName),
      qrPayload: references[index].payload,
    })),
    unknownAgeCount: people.filter((person) => person.status === "UNKNOWN" && person.attendeeType.trim().toLowerCase() !== "adult").length,
    cafeConfigured: CAFE_REFERENCE_CONFIGURED && references.every((reference) => reference.configured),
  };
}
