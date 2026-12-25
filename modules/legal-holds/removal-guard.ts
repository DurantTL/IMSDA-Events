import type { Prisma } from "@prisma/client";
import { answersHeld, loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";

/**
 * Removing a person from an event registration (#2140 follow-up). Taking an attendee off a registration deletes their row
 * and with it the health-type answers on it, so while a retention or legal hold covers the person (a hold on them, or on
 * the whole event) nobody may remove them. This is the one shared check; every path that deletes a registration attendee
 * calls it. It reads holds only: ids and counts, never an answer.
 */

export const RETENTION_HOLD_REMOVAL_MESSAGE =
  "This person is under a retention hold, so they cannot be removed from this registration. Ask a system administrator to lift the hold first.";

/** What staff are told when a roster entry is kept. A director is told only that the conference office keeps it. */
export const RETENTION_HOLD_ROSTER_MESSAGE =
  "This person is under a retention hold, so they cannot be removed from this roster or moved off it. Ask a system administrator to lift the hold first.";

export type RemovalCandidate = { id: string; personId: string | null };

/**
 * Takes the share lock on the hold table. A removing transaction calls this as its very FIRST statement, before any read or
 * other lock, so its snapshot starts after any hold already committed and a hold placed meanwhile waits for it to finish
 * (the hold table first also matches the order event deletion uses). Share locks do not block each other.
 */
export async function lockRetentionHoldsForRemoval(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`LOCK TABLE "HealthSnapshotHold" IN SHARE MODE`;
}

/**
 * The same, for a roster removal. Deleting a Person also reaches the hold table, so removals take the lock one at a time:
 * several at once would otherwise wait on each other's share lock.
 */
export async function lockRetentionHoldsForRosterRemoval(tx: Prisma.TransactionClient) {
  await tx.$executeRaw`LOCK TABLE "HealthSnapshotHold" IN SHARE ROW EXCLUSIVE MODE`;
}

/** The candidates a hold covers (empty when none do). Reads only; the caller holds the lock above on a real change. */
export async function attendeesUnderRetentionHold(
  tx: Prisma.TransactionClient,
  input: { eventId: string; attendees: RemovalCandidate[] },
): Promise<RemovalCandidate[]> {
  if (input.attendees.length === 0) return [];
  const targets = await loadActiveHoldTargets(tx);
  return input.attendees.filter((attendee) => answersHeld(targets, { personId: attendee.personId, eventId: input.eventId }));
}

/** The error code a director or group contact is sent: a hold never shows as one. */
export function publicRemovalErrorCode(code: string) {
  return code === "ATTENDEE_UNDER_HOLD" ? "ATTENDEE_CANNOT_BE_REMOVED" : code;
}
