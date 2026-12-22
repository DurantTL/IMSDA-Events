import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { liveRegistrationBalanceCents } from "@/modules/checkin/live-repository";
import { CheckInOperationError, checkInAttendee } from "@/modules/checkin/repository";
import type { ApiCredential } from "@/modules/external-api/authenticate";
import { apiRegistrationStatuses } from "@/modules/external-api/resources";

/**
 * A check-in sent by an outside system (#238). It goes through the desk's own `checkInAttendee`, and is refused wherever
 * a person at the desk would be stopped or warned, and for club registrations, which the desk works. The refusal never
 * says why: the reason may be private. There is no override, undo or check-out here.
 */
export type ApiCheckInResult =
  | { ok: true; attendeeId: string; checkedInAt: string; alreadyCheckedIn: boolean }
  | { ok: false; reason: "NOT_FOUND" | "EVENT_ARCHIVED" | "NEEDS_DESK" | "RETRY" };

const needsDesk = { ok: false, reason: "NEEDS_DESK" } as const;

class ApiCheckInRefusal extends Error {
  constructor(readonly reason: "EVENT_ARCHIVED" | "NEEDS_DESK") {
    super("The API check-in was refused.");
  }
}

/** Read inside the check-in's own transaction, so nothing can change between the check and the record. */
async function apiRules(tx: Prisma.TransactionClient, eventId: string, attendeeId: string, alreadyCheckedIn: boolean) {
  const event = await tx.event.findUnique({ where: { id: eventId }, select: { archivedAt: true } });
  if (!event || event.archivedAt) throw new ApiCheckInRefusal("EVENT_ARCHIVED");

  const attendee = await tx.registrationAttendee.findFirst({
    where: { id: attendeeId, eventId },
    select: {
      checkIns: { where: { eventId }, select: { undoneAt: true } },
      registration: {
        select: {
          totalAmount: true,
          clubRegistration: { select: { id: true } },
          event: { select: { billingMode: true } },
          payments: {
            where: { status: "SUCCEEDED" },
            select: { amount: true, refunds: { where: { status: "SUCCEEDED" }, select: { amount: true } } },
          },
        },
      },
    },
  });
  if (!attendee || attendee.registration.clubRegistration) throw new ApiCheckInRefusal("NEEDS_DESK");
  // Someone already checked in stays so. Otherwise: the desk shows money still owed, and an undone check-in was a
  // correction by staff, so neither is decided by an outside system.
  if (!alreadyCheckedIn && (attendee.checkIns.length > 0 || liveRegistrationBalanceCents(attendee.registration) > 0)) {
    throw new ApiCheckInRefusal("NEEDS_DESK");
  }
}

export async function checkInFromApi(credential: ApiCredential, attendeeId: string): Promise<ApiCheckInResult> {
  const prisma = getPrisma();
  const { eventId } = credential;

  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { archivedAt: true } });
  if (!event) return { ok: false, reason: "NOT_FOUND" };
  if (event.archivedAt) return { ok: false, reason: "EVENT_ARCHIVED" };

  // A draft, or anyone outside this event, looks like nobody.
  const listed = await prisma.registrationAttendee.findFirst({
    where: { id: attendeeId, eventId, registration: { eventId, status: { in: [...apiRegistrationStatuses] } } },
    select: { id: true },
  });
  if (!listed) return { ok: false, reason: "NOT_FOUND" };

  try {
    const operation = await checkInAttendee(eventId, attendeeId, null, randomUUID(), {
      apiKey: { id: credential.apiKeyId, prefix: credential.prefix },
      extraRules: (tx, state) => apiRules(tx, eventId, attendeeId, state.alreadyCheckedIn),
    });
    if (!operation.checkedIn) return needsDesk;
    return {
      ok: true,
      attendeeId,
      checkedInAt: operation.checkIn.checkedInAt.toISOString(),
      alreadyCheckedIn: operation.disposition !== "CREATED",
    };
  } catch (error) {
    if (error instanceof ApiCheckInRefusal) return { ok: false, reason: error.reason };
    if (!(error instanceof CheckInOperationError)) throw error;
    if (error.code === "ATTENDEE_NOT_FOUND") return { ok: false, reason: "NOT_FOUND" };
    if (error.code === "CHECK_IN_OPERATION_CONFLICT") return { ok: false, reason: "RETRY" };
    return needsDesk;
  }
}
