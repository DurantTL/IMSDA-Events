import "server-only";

import { getPrisma } from "@/lib/prisma";

/**
 * The registration an attendee of this event belongs to, so the name label page
 * loads one registration rather than the whole roster. Scoped to the event: an
 * attendee id from another event finds nothing.
 */
export async function findAttendeeRegistrationId(eventId: string, attendeeId: string) {
  const attendee = await getPrisma().registrationAttendee.findFirst({
    where: { id: attendeeId, eventId },
    select: { registrationId: true },
  });
  return attendee?.registrationId ?? null;
}
