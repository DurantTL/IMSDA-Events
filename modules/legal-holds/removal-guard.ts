import type { Prisma } from "@prisma/client";
import { answersHeld, loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";

/**
 * Removing a person from an event registration (#2140 follow-up). Taking an attendee off a registration deletes their row
 * and with it the health-type answers on it, so while a retention or legal hold covers the person (a hold on them, or on
 * the whole event) nobody may remove them. This is the one shared check; every path that deletes a registration attendee
 * calls it. It reads holds only: ids and counts, never an answer.
 */

export const RETENTION_HOLD_REMOVAL_MESSAGE =
  "This person is under a retention hold, so they cannot be removed from this registration. Ask the Clubs Administrator to lift the hold first.";

export type RemovalCandidate = { id: string; personId: string | null };

/**
 * The candidates a hold covers (empty when none do). With `lock` it first takes the share lock on the hold table, so a
 * hold placed at the same moment either lands before this read or waits for the removing transaction to finish.
 */
export async function attendeesUnderRetentionHold(
  tx: Prisma.TransactionClient,
  input: { eventId: string; attendees: RemovalCandidate[]; lock?: boolean },
): Promise<RemovalCandidate[]> {
  if (input.attendees.length === 0) return [];
  if (input.lock) await tx.$executeRaw`LOCK TABLE "HealthSnapshotHold" IN SHARE MODE`;
  const targets = await loadActiveHoldTargets(tx);
  return input.attendees.filter((attendee) => answersHeld(targets, { personId: attendee.personId, eventId: input.eventId }));
}
