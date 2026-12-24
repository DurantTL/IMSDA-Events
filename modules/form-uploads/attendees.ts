import "server-only";

import { getPrisma } from "@/lib/prisma";
import { publicAttendeeName } from "@/modules/public-access/domain";

/**
 * Whose file is whose, for per-person file questions (#2361). A file belongs to an attendee only while that row is still on
 * the registration and still holds the person it was added for, so a substitution never hands one person's file to another.
 */

export type UploadAttendee = { id: string; personId: string; name: string };

export const FORMER_ATTENDEE_NAME = "Someone no longer on this registration";

/** The owner of a file with no current attendee row for its person. */
export const FORMER_OWNER = "former";

/** The registration's attendees now, in roster order. */
export async function listUploadAttendees(input: { eventId: string; registrationId: string }): Promise<UploadAttendee[]> {
  const rows = await getPrisma().registrationAttendee.findMany({
    where: { eventId: input.eventId, registrationId: input.registrationId },
    orderBy: [{ position: "asc" }, { id: "asc" }],
    select: { id: true, personId: true, profileSnapshot: true, person: { select: { firstName: true, lastName: true } } },
  });
  return rows.map((row) => ({ id: row.id, personId: row.personId, name: publicAttendeeName(row.profileSnapshot, row.person) }));
}

/** "" for a registration-level file, the attendee's id while it is still theirs, otherwise `FORMER_OWNER`. */
export function uploadOwner(upload: { attendeeId: string | null; attendeePersonId: string | null }, attendees: readonly UploadAttendee[]) {
  if (!upload.attendeeId) return "";
  return attendees.some((attendee) => attendee.id === upload.attendeeId && attendee.personId === upload.attendeePersonId) ? upload.attendeeId : FORMER_OWNER;
}
