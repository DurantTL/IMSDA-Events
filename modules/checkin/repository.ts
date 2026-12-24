import { getPrisma } from "@/lib/prisma";
import { checkInBlocksForAttendees } from "@/modules/background-checks/repository";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import { stationSummarySuffix } from "@/modules/checkin-stations/domain";
import { Prisma } from "@prisma/client";

const activeRegistrationStatusSet = new Set<string>(activeRegistrationStatuses);

export type CheckInOperationDisposition =
  | "CREATED"
  | "IDEMPOTENT_REPLAY"
  | "ALREADY_CHECKED_IN";

export class CheckInOperationError extends Error {
  constructor(
    public readonly code:
      | "ATTENDEE_NOT_FOUND"
      | "REGISTRATION_NOT_ELIGIBLE"
      | "STERLING_CHECK_NEEDED"
      | "IDEMPOTENCY_KEY_REUSED"
      | "CHECK_IN_OPERATION_CONFLICT"
      | "CHECK_IN_UNDONE_SINCE"
      | "COUNTED_WITH_OTHER_TEAM",
  ) {
    super(
      code === "REGISTRATION_NOT_ELIGIBLE"
        ? "Only submitted or confirmed registrations can be checked in."
        : code === "COUNTED_WITH_OTHER_TEAM"
          ? "This coach is counted with another team from their club. Check them in with that team."
        : code === "STERLING_CHECK_NEEDED"
          ? "Sterling Volunteers check needed before check-in."
          : code === "IDEMPOTENCY_KEY_REUSED"
          ? "This retry key was already used for another attendee."
          : code === "CHECK_IN_UNDONE_SINCE"
            ? "Not checked in: their arrival was undone after this was saved. If they are here, choose Check in again."
          : code === "CHECK_IN_OPERATION_CONFLICT"
            ? "Another staff action changed this attendee at the same time. Retry to load the final result."
        : "The attendee was not found.",
    );
    this.name = "CheckInOperationError";
  }
}

function retryableTransactionError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError
    && (error.code === "P2034" || error.code === "P2002");
}

/**
 * #825: with 2-4 devices on one desk, several requests can hit the same
 * attendee (or the same small tables) in the same few milliseconds. Each
 * loser of a serialization or unique-index race retries; the pause keeps
 * them from colliding again in lockstep, and eight attempts leaves room for
 * a four-way race plus unrelated writes.
 */
export const CHECK_IN_MAX_ATTEMPTS = 8;

function retryPause(attempt: number) {
  const milliseconds = 10 * (attempt + 1) + Math.floor(Math.random() * 30);
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

type Reader = Pick<Prisma.TransactionClient, "auditLog">;

/**
 * Who recorded the active check-in, by display name, for the friendly
 * "already checked in at 2:04 PM by Dana" message on a second device. The
 * check-in row itself carries no actor, so this reads the audit entry written
 * in the same transaction. Null when there is none (e.g. an imported row).
 */
async function checkedInByName(reader: Reader, eventId: string, attendeeId: string, checkedInAt: Date) {
  const entry = await reader.auditLog.findFirst({
    where: {
      eventId,
      action: "ATTENDEE_CHECKED_IN",
      entityType: "RegistrationAttendee",
      entityId: attendeeId,
      // Only an entry written with (or after) this check-in; an older one
      // belongs to an earlier, undone check-in by someone else. No match, no name.
      createdAt: { gte: checkedInAt },
    },
    orderBy: { createdAt: "desc" },
    select: { actor: { select: { displayName: true } } },
  });
  return entry?.actor?.displayName ?? null;
}

/**
 * #892: set when a check-in station records the action. The audit entry stays under the staff account that started
 * the station, and carries which station it was so the history can tell desk work from station work.
 */
export type StationAuditContext = { station: { id: string; label: string } };

export function stationAuditMetadata(context: StationAuditContext | undefined) {
  return context
    ? { channel: "CHECK_IN_STATION", station: { id: context.station.id, label: context.station.label } }
    : null;
}

export async function checkInAttendee(
  eventId: string,
  attendeeId: string,
  /** Null only for an outside system's API key (#238), which is then named in `apiKey`. */
  actorUserId: string | null,
  idempotencyKey: string,
  options: {
    sterlingOverrideReason?: string;
    /** When a check-in saved on a device was made. An arrival undone after it is for staff to settle. */
    madeAt?: Date;
    auditContext?: StationAuditContext;
    apiKey?: { id: string; prefix: string };
    /**
     * A caller's own stricter rules (#238), run inside the same serializable transaction before anything is answered
     * or written; they refuse by throwing. The desk and stations pass none.
     */
    extraRules?: (tx: Prisma.TransactionClient, state: { alreadyCheckedIn: boolean }) => Promise<void>;
  } = {},
) {
  const prisma = getPrisma();
  const stationMetadata = stationAuditMetadata(options.auditContext);
  const apiMetadata = options.apiKey
    ? { channel: "API", apiKey: { id: options.apiKey.id, prefix: options.apiKey.prefix } }
    : null;
  const sourceMetadata = stationMetadata ?? apiMetadata;
  // #874: decided before the transaction opens, so no query runs on a second pool connection while the
  // transaction holds its own (a deadlock with a one-connection pool, starvation at the arrival rush). A replay or
  // an already-checked-in answer ignores it.
  const sterlingState = (await checkInBlocksForAttendees(eventId, [attendeeId])).get(attendeeId) ?? null;
  for (let attempt = 0; attempt < CHECK_IN_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const replay = await tx.checkIn.findUnique({
          where: {
            eventId_idempotencyKey: {
              eventId,
              idempotencyKey,
            },
          },
        });
        if (replay) {
          if (replay.registrationAttendeeId !== attendeeId) {
            throw new CheckInOperationError("IDEMPOTENCY_KEY_REUSED");
          }
          return {
            checkIn: replay,
            disposition: "IDEMPOTENT_REPLAY" as const,
            checkedIn: replay.undoneAt === null,
            checkedInBy: replay.undoneAt === null
              ? await checkedInByName(tx, eventId, attendeeId, replay.checkedInAt)
              : null,
          };
        }

        const attendee = await tx.registrationAttendee.findFirst({
          where: { id: attendeeId, eventId },
          include: {
            registration: { select: { status: true } },
            checkIns: {
              where: { undoneAt: null },
              orderBy: { checkedInAt: "desc" },
              take: 1,
            },
          },
        });
        if (!attendee) {
          throw new CheckInOperationError("ATTENDEE_NOT_FOUND");
        }
        if (!activeRegistrationStatusSet.has(attendee.registration.status)) {
          throw new CheckInOperationError("REGISTRATION_NOT_ELIGIBLE");
        }
        // A coach on several teams of one club checks in once, on the team that holds their seat (#2080).
        if (attendee.countsForEvent === false) {
          throw new CheckInOperationError("COUNTED_WITH_OTHER_TEAM");
        }
        await options.extraRules?.(tx, { alreadyCheckedIn: Boolean(attendee.checkIns[0]) });
        if (attendee.checkIns[0]) {
          return {
            checkIn: attendee.checkIns[0],
            disposition: "ALREADY_CHECKED_IN" as const,
            checkedIn: true,
            checkedInBy: await checkedInByName(tx, eventId, attendeeId, attendee.checkIns[0].checkedInAt),
          };
        }

        if (options.madeAt) {
          const undoneSince = await tx.checkIn.findFirst({
            where: { eventId, registrationAttendeeId: attendeeId, undoneAt: { gt: options.madeAt } },
            select: { id: true },
          });
          if (undoneSince) throw new CheckInOperationError("CHECK_IN_UNDONE_SINCE");
        }

        // #874: at a youth or children's event an adult or staff attendee who isn't current with Sterling
        // Volunteers can't be checked in, unless staff type a reason. Applied here, after the replay and
        // already-checked-in answers (a check-in that already happened is never undone by a later lapse).
        const overrideReason = options.sterlingOverrideReason?.trim() || null;
        if (sterlingState && !overrideReason) {
          throw new CheckInOperationError("STERLING_CHECK_NEEDED");
        }

        const checkIn = await tx.checkIn.create({
          data: {
            eventId,
            registrationAttendeeId: attendeeId,
            idempotencyKey,
          },
        });
        const correlationId = crypto.randomUUID();
        await tx.auditLog.create({
          data: {
            eventId,
            actorUserId,
            action: "ATTENDEE_CHECKED_IN",
            entityType: "RegistrationAttendee",
            entityId: attendeeId,
            correlationId,
            summary: options.auditContext
              ? `Checked in an attendee${stationSummarySuffix(options.auditContext.station.label)}.`
              : options.apiKey ? `Checked in an attendee through API key ${options.apiKey.prefix}.` : "Checked in an attendee.",
            ...(sourceMetadata ? { metadata: sourceMetadata } : {}),
          },
        });
        if (sterlingState && overrideReason) {
          // Ids, the check's state and the reason staff typed; nothing else about the person.
          await tx.auditLog.create({
            data: {
              eventId,
              actorUserId,
              action: "STERLING_CHECK_IN_OVERRIDDEN",
              entityType: "RegistrationAttendee",
              entityId: attendeeId,
              correlationId,
              summary: "Checked in an attendee without a current Sterling Volunteers check.",
              metadata: { checkInId: checkIn.id, sterlingState, reason: overrideReason, ...(stationMetadata ?? {}) },
            },
          });
        }
        return {
          checkIn,
          disposition: "CREATED" as const,
          checkedIn: true,
          checkedInBy: null,
        };
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!retryableTransactionError(error)) throw error;
      await retryPause(attempt);
    }
  }
  throw new CheckInOperationError("CHECK_IN_OPERATION_CONFLICT");
}

/**
 * Undoes the attendee's active check-in. The update only matches a row that
 * is still active, so two devices undoing at once (or an undo racing a retry)
 * end with one undo and one audit entry; the other gets null, which the route
 * reports as "nothing to undo". Undo racing a fresh check-in is settled by the
 * one-active-row unique index: whichever commits second sees the other.
 */
export async function undoCheckIn(
  eventId: string,
  attendeeId: string,
  actorUserId: string,
  options: { auditContext?: StationAuditContext; expectedCheckInId?: string } = {},
) {
  const prisma = getPrisma();
  const stationMetadata = stationAuditMetadata(options.auditContext);
  for (let attempt = 0; attempt < CHECK_IN_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        const active = await tx.checkIn.findFirst({
          where: { eventId, registrationAttendeeId: attendeeId, undoneAt: null },
          orderBy: { checkedInAt: "desc" },
        });
        if (!active) return null;
        // A station checked which check-in it was undoing; if a newer one has taken its place, leave it alone.
        if (options.expectedCheckInId && active.id !== options.expectedCheckInId) return null;
        const claimed = await tx.checkIn.updateMany({
          where: { id: active.id, undoneAt: null },
          data: {
            undoneAt: new Date(),
            undoReason: options.auditContext ? "Corrected at check-in station" : "Corrected by event staff",
          },
        });
        if (claimed.count !== 1) return null;
        await tx.auditLog.create({
          data: {
            eventId,
            actorUserId,
            action: "ATTENDEE_CHECK_IN_UNDONE",
            entityType: "RegistrationAttendee",
            entityId: attendeeId,
            correlationId: crypto.randomUUID(),
            summary: options.auditContext ? `Undid an attendee check-in${stationSummarySuffix(options.auditContext.station.label)}.` : "Undid an attendee check-in.",
            ...(stationMetadata ? { metadata: stationMetadata } : {}),
          },
        });
        return tx.checkIn.findUniqueOrThrow({ where: { id: active.id } });
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!retryableTransactionError(error)) throw error;
      await retryPause(attempt);
    }
  }
  throw new CheckInOperationError("CHECK_IN_OPERATION_CONFLICT");
}
