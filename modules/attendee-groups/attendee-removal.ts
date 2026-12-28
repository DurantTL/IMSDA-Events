import type { Prisma } from "@prisma/client";

/**
 * Ends the current group memberships and waiting-list places of attendees about to be removed from a registration (#89), in the removing
 * transaction and before the delete, so the history says when they left. `actorUserId` is null when the person making
 * the change is not staff.
 */
export async function endMembershipsForRemovedAttendees(tx: Prisma.TransactionClient, attendeeIds: string[], actorUserId: string | null, now: Date) {
  await tx.attendeeGroupMembership.updateMany({ where: { attendeeId: { in: attendeeIds }, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
  await tx.attendeeGroupWaitlistEntry.updateMany({ where: { attendeeId: { in: attendeeIds }, endedAt: null }, data: { endedAt: now, endedByUserId: actorUserId } });
}
