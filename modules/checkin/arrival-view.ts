import { attendeeBalanceCents } from "@/modules/registrations/finance-view";

/**
 * The only per-attendee shape the check-in desk receives (#757). It is built
 * on the server from an explicit allow-list, so form answers (public
 * submission responses, attendee responses, health or sensitive-flagged
 * answers), contact details and payment history can never reach the client,
 * whatever permissions the viewer holds. The check-in desk shows none of
 * those, so unlike other staff screens there is no VIEW_SENSITIVE_DATA
 * branch: nothing sensitive is a legitimate part of this view.
 */
export type CheckInArrival = {
  id: string;
  firstName: string;
  lastName: string;
  attendeeType: string;
  checkedIn: boolean;
  checkedInAt: string | null;
  confirmationCode: string;
  /** Amount to collect at the door; always 0 when `showBalances` is false. */
  balanceCents: number;
  /** Attendees on the same registration, for the payment-due prompt. */
  partySize: number;
  /** The person's profile photo thumbnail (#1640), only for an adult with a photo; a signed-in route, never a public URL. */
  photoUrl?: string | null;
  /** The person's attendee groups (#89), only the ones this viewer may see. */
  groups?: ReadonlyArray<{ groupId: string; typeName: string; groupName: string; locationText: string }>;
};

type ArrivalSource = {
  confirmationCode: string;
  balanceCents: number;
  isDeferredOrganizationBilling?: boolean;
  attendees: ReadonlyArray<{
    id: string;
    firstName: string;
    lastName: string;
    attendeeType: string;
    checkedIn: boolean;
    checkedInAt: string | null;
    /** False for a coach counted with another team of the same club (#2080): they check in once, with that team. */
    countsForEvent?: boolean;
  }>;
};

export function projectCheckInArrivals(
  registrations: readonly ArrivalSource[],
  options: {
    showBalances: boolean;
    photoUrls?: ReadonlyMap<string, string>;
    groups?: ReadonlyMap<string, { groups: ReadonlyArray<{ groupId: string; typeName: string; groupName: string; locationText: string }> }>;
  },
): CheckInArrival[] {
  return registrations.flatMap((registration) => {
    const balanceCents = options.showBalances ? attendeeBalanceCents(registration) : 0;
    const attendees = registration.attendees.filter((attendee) => attendee.countsForEvent !== false);
    return attendees.map((attendee) => ({
      id: attendee.id,
      firstName: attendee.firstName,
      lastName: attendee.lastName,
      attendeeType: attendee.attendeeType,
      checkedIn: attendee.checkedIn,
      checkedInAt: attendee.checkedInAt,
      confirmationCode: registration.confirmationCode,
      balanceCents,
      partySize: attendees.length,
      ...(options.photoUrls?.has(attendee.id) ? { photoUrl: options.photoUrls.get(attendee.id) } : {}),
      // Copied field by field: the leader's name is not part of the desk's view.
      ...(options.groups?.has(attendee.id) ? { groups: options.groups.get(attendee.id)!.groups.map(({ groupId, typeName, groupName, locationText }) => ({ groupId, typeName, groupName, locationText })) } : {}),
    }));
  });
}

/**
 * The registrations with only the people who check in with them (#2080): a coach counted with another team of the same
 * club is left out here, so badges, passes and the badge-label export list them once, with the team that holds their seat.
 */
export function attendeesWhoCheckIn<T extends { attendees: ReadonlyArray<{ countsForEvent?: boolean }> }>(registrations: readonly T[]): T[] {
  return registrations.map((registration) => ({
    ...registration,
    attendees: registration.attendees.filter((attendee) => attendee.countsForEvent !== false),
  }) as T);
}
