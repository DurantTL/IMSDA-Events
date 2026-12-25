import "server-only";

import type { Prisma } from "@prisma/client";
import { classChangesEnded } from "@/modules/honors/locations";

/**
 * Whether a class pick or waitlist place rests on whether this roster member uses a class seat (#359): the first event,
 * not yet ended or archived, where they hold one on their club's registration. Changing between a type that uses a seat and one that doesn't is refused while
 * there is one, so seat counts stay right.
 *
 * The member's registrations are written to first (a change to nothing), as a class save does, so a save for the same
 * registration waits for this transaction, and this one waits for a save already running and then reads what it saved.
 */
export async function upcomingEventWithClassPlaces(tx: Prisma.TransactionClient, organizationId: string, memberId: string, now: Date) {
  const attendees = await tx.registrationAttendee.findMany({
    where: {
      profileSnapshot: { path: ["clubRosterMemberId"], equals: memberId },
      registration: { status: { in: ["SUBMITTED", "CONFIRMED"] }, clubRegistration: { organizationId }, event: { archivedAt: null } },
    },
    select: {
      id: true,
      registrationId: true,
      registration: {
        select: {
          event: { select: { name: true, timezone: true, endsAt: true } },
          location: { select: { firstDay: true, lastDay: true, registrationClosesOn: true } },
        },
      },
    },
  });
  const upcoming = attendees.filter(({ registration }) => !classChangesEnded(registration.event, registration.location, now));
  if (upcoming.length === 0) return null;
  for (const registrationId of [...new Set(upcoming.map((attendee) => attendee.registrationId))].sort()) {
    await tx.$executeRaw`UPDATE "Registration" SET "updatedAt" = "updatedAt" WHERE id = ${registrationId}`;
  }
  const where = { registrationAttendeeId: { in: upcoming.map((attendee) => attendee.id) } };
  const [pick, place] = await Promise.all([
    tx.honorEnrollment.findFirst({ where, select: { registrationAttendeeId: true } }),
    tx.honorClassWaitlistEntry.findFirst({ where: { ...where, status: { in: ["WAITING", "OFFERED"] } }, select: { registrationAttendeeId: true } }),
  ]);
  const held = pick ?? place;
  return held ? upcoming.find((attendee) => attendee.id === held.registrationAttendeeId)!.registration.event.name : null;
}
