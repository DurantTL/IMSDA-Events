import { randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { liveRegistrationBalanceCents } from "@/modules/checkin/live-repository";
import { CheckInOperationError, checkInAttendee } from "@/modules/checkin/repository";
import type { ApiCredential } from "@/modules/external-api/authenticate";
import { apiRegistrationStatuses } from "@/modules/external-api/resources";

/**
 * A check-in sent by an outside system (#238). It goes through the desk's own `checkInAttendee`, and is refused wherever
 * a person at the desk would be stopped or warned. The refusal never says why: the reason may be private. There is no
 * override, undo or check-out here.
 */
export type ApiCheckInResult =
  | { ok: true; attendeeId: string; checkedInAt: string; alreadyCheckedIn: boolean }
  | { ok: false; reason: "NOT_FOUND" | "EVENT_ARCHIVED" | "NEEDS_DESK" | "RETRY" };

const needsDesk = { ok: false, reason: "NEEDS_DESK" } as const;

export async function checkInFromApi(credential: ApiCredential, attendeeId: string): Promise<ApiCheckInResult> {
  const prisma = getPrisma();
  const { eventId } = credential;

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { archivedAt: true } });
  if (!event) return { ok: false, reason: "NOT_FOUND" };
  if (event.archivedAt) return { ok: false, reason: "EVENT_ARCHIVED" };

  const attendee = await prisma.registrationAttendee.findFirst({
    where: { id: attendeeId, eventId, registration: { eventId, status: { in: [...apiRegistrationStatuses] } } },
    select: {
      checkIns: { where: { eventId }, select: { undoneAt: true } },
      registration: {
        select: {
          totalAmount: true,
          event: { select: { billingMode: true } },
          payments: {
            where: { status: "SUCCEEDED" },
            select: { amount: true, refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } } },
          },
        },
      },
    },
  });
  if (!attendee) return { ok: false, reason: "NOT_FOUND" };

  // Someone already checked in stays so. Otherwise: the desk shows money still owed, and an undone check-in was a
  // correction by staff, so neither is decided by an outside system.
  if (!attendee.checkIns.some((entry) => entry.undoneAt === null)) {
    if (attendee.checkIns.length > 0 || liveRegistrationBalanceCents(attendee.registration) > 0) return needsDesk;
  }

  try {
    const operation = await checkInAttendee(eventId, attendeeId, null, randomUUID(), {
      apiKey: { id: credential.apiKeyId, prefix: credential.prefix },
    });
    if (!operation.checkedIn) return needsDesk;
    return {
      ok: true,
      attendeeId,
      checkedInAt: operation.checkIn.checkedInAt.toISOString(),
      alreadyCheckedIn: operation.disposition !== "CREATED",
    };
  } catch (error) {
    if (!(error instanceof CheckInOperationError)) throw error;
    if (error.code === "ATTENDEE_NOT_FOUND") return { ok: false, reason: "NOT_FOUND" };
    if (error.code === "CHECK_IN_OPERATION_CONFLICT") return { ok: false, reason: "RETRY" };
    return needsDesk;
  }
}
