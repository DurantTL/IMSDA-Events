import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { ConstituencyError } from "@/modules/constituency-session/access";
import {
  CheckInRuleError,
  DEFAULT_SESSION_SETTINGS,
  computeQuorum,
  isResetConfirmed,
  parseClickerNumber,
  planCheckIn,
  type CheckInInput,
  type SeatRow,
  type SessionSettings,
  type SessionSettingsForm,
} from "@/modules/constituency-session/checkin-domain";
import { requireEvent, serializable } from "@/modules/constituency-session/repository";

/**
 * The constituency session check-in writes (#2047, slice 2). Every write runs in a serializable transaction and reads the
 * whole list inside it, so two stations checking the same delegate in, or two alternates taking one seat, cannot both win: the
 * second sees the first and gets a plain-words answer (or does nothing, for a double tap). The updates are also conditional
 * (`checkedInAt` still empty), and the database holds the last line: one clicker number per event, one alternate per seat.
 * Audit entries carry ids and counts, never a name or an email.
 */

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;

const seatSelect = {
  id: true,
  firstName: true,
  lastName: true,
  churchName: true,
  area: true,
  delegateType: true,
  checkedInAt: true,
  attendanceMode: true,
  clickerNumber: true,
  standsInForId: true,
} satisfies Prisma.ConstituencyDelegateSelect;

/** Every delegate of the event with the fields check-in and the quorum need. */
export async function listSeats(eventId: string, client: Client = getPrisma()): Promise<SeatRow[]> {
  return client.constituencyDelegate.findMany({
    where: { eventId },
    orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }],
    select: seatSelect,
  });
}

/** The event's settings and meeting state, or the defaults when none were saved yet. */
export async function getSessionSettings(eventId: string, client: Client = getPrisma()): Promise<SessionSettings> {
  const row = await client.constituencySessionSettings.findUnique({
    where: { eventId },
    select: { quorumPercent: true, virtualAllowed: true, majorFractionFrom: true, meetingOpenedAt: true, meetingOpenedByUserId: true },
  });
  return row ?? DEFAULT_SESSION_SETTINGS;
}

function refused(error: unknown): never {
  if (error instanceof CheckInRuleError) {
    const code = error.code === "CLICKER_IN_USE" ? "CLICKER_IN_USE" : error.code === "INVALID_CLICKER" ? "INVALID_CLICKER" : "CHECK_IN_REFUSED";
    throw new ConstituencyError(error.message, code, error.code === "DELEGATE_NOT_FOUND" ? 404 : code === "INVALID_CLICKER" || error.code === "SEAT_NOT_FOUND" ? 400 : 409);
  }
  throw error;
}

const busyError = () => new ConstituencyError("Another check-in landed at the same time. Nothing was changed. Look at the list and try again.", "CHECK_IN_REFUSED", 409);

/** `clickerIgnored` is set when a delegate who was already checked in was sent with a different clicker number: it was not saved. */
export type CheckInResult = { checkedIn: true; alreadyCheckedIn: boolean; clickerIgnored?: true };

function clickerDiffers(existing: number | null | undefined, sent: unknown): boolean {
  try {
    const parsed = parseClickerNumber(sent);
    return parsed !== null && parsed !== (existing ?? null);
  } catch {
    return false;
  }
}

/**
 * Checks one delegate in, atomically. A delegate who is already checked in is left as they are and answered `alreadyCheckedIn`
 * (a double tap or a second station does not count twice). An alternate may take the free seat of a regular delegate of the same church.
 */
export async function checkInDelegate(eventId: string, actorUserId: string, delegateId: string, input: CheckInInput): Promise<CheckInResult> {
  try {
    return await serializable(async (tx) => {
      await requireEvent(tx, eventId);
      const [rows, settings] = await Promise.all([listSeats(eventId, tx), getSessionSettings(eventId, tx)]);
      let decision;
      try {
        decision = planCheckIn(rows, delegateId, input, settings);
      } catch (error) {
        refused(error);
      }
      if (decision.kind === "ALREADY_CHECKED_IN") {
        const ignored = clickerDiffers(rows.find((row) => row.id === delegateId)?.clickerNumber, input.clickerNumber);
        return { checkedIn: true as const, alreadyCheckedIn: true, ...(ignored ? { clickerIgnored: true as const } : {}) };
      }
      const changed = await tx.constituencyDelegate.updateMany({
        where: { id: delegateId, eventId, checkedInAt: null },
        data: { checkedInAt: new Date(), checkedInByUserId: actorUserId, attendanceMode: decision.mode, clickerNumber: decision.clickerNumber, standsInForId: decision.standsInForId },
      });
      if (changed.count === 0) return { checkedIn: true as const, alreadyCheckedIn: true };
      await tx.auditLog.create({
        data: {
          eventId,
          actorUserId,
          action: "CONSTITUENCY_DELEGATE_CHECKED_IN",
          entityType: "ConstituencyDelegate",
          entityId: delegateId,
          correlationId: randomUUID(),
          summary: "Checked a delegate in to the constituency session.",
          metadata: { delegateId, mode: decision.mode, standsInForId: decision.standsInForId, clickerAssigned: decision.clickerNumber !== null },
        },
      });
      return { checkedIn: true as const, alreadyCheckedIn: false };
    });
  } catch (error) {
    // The database's own uniqueness (one clicker number per event, one alternate per seat) caught a race the retries ran out on.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw busyError();
    throw error;
  }
}

export type UndoResult = { undone: boolean; clearedSeat: boolean };

/**
 * Undoes one check-in: the time, mode and clicker number are cleared, and an alternate's hold on a seat is let go, so the absent
 * regular delegate counts as pending again. Undoing a delegate who is not checked in changes nothing.
 */
export async function undoCheckIn(eventId: string, actorUserId: string, delegateId: string): Promise<UndoResult> {
  return serializable(async (tx) => {
    const current = await tx.constituencyDelegate.findFirst({
      where: { id: delegateId, eventId },
      select: { id: true, checkedInAt: true, standsInForId: true, clickerNumber: true },
    });
    if (!current) throw new ConstituencyError("That delegate is not on this list.", "DELEGATE_NOT_FOUND", 404);
    if (!current.checkedInAt) return { undone: false, clearedSeat: false };
    const changed = await tx.constituencyDelegate.updateMany({
      where: { id: delegateId, eventId, checkedInAt: { not: null } },
      data: { checkedInAt: null, checkedInByUserId: null, attendanceMode: null, clickerNumber: null, standsInForId: null },
    });
    if (changed.count === 0) return { undone: false, clearedSeat: false };
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "CONSTITUENCY_DELEGATE_CHECK_IN_UNDONE",
        entityType: "ConstituencyDelegate",
        entityId: delegateId,
        correlationId: randomUUID(),
        summary: "Undid a delegate's check-in at the constituency session.",
        metadata: { delegateId, clearedSeat: current.standsInForId !== null, hadClicker: current.clickerNumber !== null },
      },
    });
    return { undone: true, clearedSeat: current.standsInForId !== null };
  });
}

/** Saves the quorum percent, whether virtual attendance counts and the allotment's leftover-members rule (blank when null; left alone when absent). Audited with the values, which are settings, not personal data. */
export async function saveSessionSettings(eventId: string, actorUserId: string, form: SessionSettingsForm): Promise<SessionSettingsForm> {
  return serializable(async (tx) => {
    await requireEvent(tx, eventId);
    const before = await getSessionSettings(eventId, tx);
    if (!form.virtualAllowed) {
      const virtual = (await listSeats(eventId, tx)).filter((row) => row.checkedInAt !== null && row.attendanceMode === "VIRTUAL").length;
      if (virtual > 0) {
        throw new ConstituencyError(
          `${virtual} ${virtual === 1 ? "delegate is" : "delegates are"} checked in virtually; undo ${virtual === 1 ? "that check-in" : "those check-ins"} first.`,
          "CHECK_IN_REFUSED",
          409,
        );
      }
    }
    const majorFractionFrom = form.majorFractionFrom === undefined ? before.majorFractionFrom : form.majorFractionFrom;
    await tx.constituencySessionSettings.upsert({
      where: { eventId },
      create: { eventId, quorumPercent: form.quorumPercent, virtualAllowed: form.virtualAllowed, majorFractionFrom },
      update: { quorumPercent: form.quorumPercent, virtualAllowed: form.virtualAllowed, majorFractionFrom },
    });
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "CONSTITUENCY_SETTINGS_CHANGED",
        entityType: "ConstituencySessionSettings",
        entityId: eventId,
        correlationId: randomUUID(),
        summary: "Changed the constituency session settings.",
        metadata: { quorumPercent: form.quorumPercent, virtualAllowed: form.virtualAllowed, majorFractionFrom, previousQuorumPercent: before.quorumPercent, previousVirtualAllowed: before.virtualAllowed, previousMajorFractionFrom: before.majorFractionFrom },
      },
    });
    return { ...form, majorFractionFrom };
  });
}

export type DeclareOpenResult = { declared: boolean; openedAt: Date };

/**
 * Records the moment the meeting was declared open, once. A second call (a double tap, or another station) leaves the first
 * moment and who recorded it alone. The audit entry holds the counts at that moment, never a name.
 */
export async function declareMeetingOpen(eventId: string, actorUserId: string): Promise<DeclareOpenResult> {
  return serializable(async (tx) => {
    await requireEvent(tx, eventId);
    await tx.constituencySessionSettings.upsert({ where: { eventId }, create: { eventId }, update: {} });
    const now = new Date();
    const changed = await tx.constituencySessionSettings.updateMany({
      where: { eventId, meetingOpenedAt: null },
      data: { meetingOpenedAt: now, meetingOpenedByUserId: actorUserId },
    });
    if (changed.count === 0) {
      const current = await getSessionSettings(eventId, tx);
      return { declared: false, openedAt: current.meetingOpenedAt ?? now };
    }
    const settings = await getSessionSettings(eventId, tx);
    const quorum = computeQuorum(await listSeats(eventId, tx), settings);
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "CONSTITUENCY_MEETING_DECLARED_OPEN",
        entityType: "ConstituencySessionSettings",
        entityId: eventId,
        correlationId: randomUUID(),
        summary: "Declared the constituency session meeting open.",
        metadata: { regularTotal: quorum.regularTotal, regularPresent: quorum.regularPresent, quorumPercent: quorum.quorumPercent, quorumMet: quorum.quorumMet },
      },
    });
    return { declared: true, openedAt: now };
  });
}

export type ResetResult = { clearedCheckIns: number; clearedMeetingOpen: boolean };

/**
 * The dry-run reset: every check-in, clicker number and seat pairing of the event is cleared, and the declared-open moment too.
 * It needs the confirmation word and is the only way to take back "meeting declared open". The delegate list itself is not touched.
 */
export async function resetCheckIns(eventId: string, actorUserId: string, confirmation: string): Promise<ResetResult> {
  if (!isResetConfirmed(confirmation)) {
    throw new ConstituencyError("Type RESET to confirm. Nothing was cleared.", "RESET_NOT_CONFIRMED", 400);
  }
  return serializable(async (tx) => {
    await requireEvent(tx, eventId);
    const before = await getSessionSettings(eventId, tx);
    const cleared = await tx.constituencyDelegate.updateMany({
      where: { eventId, OR: [{ checkedInAt: { not: null } }, { clickerNumber: { not: null } }, { standsInForId: { not: null } }] },
      data: { checkedInAt: null, checkedInByUserId: null, attendanceMode: null, clickerNumber: null, standsInForId: null },
    });
    await tx.constituencySessionSettings.updateMany({ where: { eventId }, data: { meetingOpenedAt: null, meetingOpenedByUserId: null } });
    const result = { clearedCheckIns: cleared.count, clearedMeetingOpen: before.meetingOpenedAt !== null };
    await tx.auditLog.create({
      data: {
        eventId,
        actorUserId,
        action: "CONSTITUENCY_CHECK_INS_RESET",
        entityType: "ConstituencyDelegate",
        entityId: eventId,
        correlationId: randomUUID(),
        summary: `Reset the constituency session check-ins (${result.clearedCheckIns} cleared).`,
        metadata: result,
      },
    });
    return result;
  });
}

/** Records that the checked-in list was downloaded: who and how many rows, never the rows. Written before the file is sent. */
export async function auditCheckedInExport(eventId: string, actorUserId: string, rowCount: number): Promise<void> {
  await getPrisma().auditLog.create({
    data: { eventId, actorUserId, action: "CONSTITUENCY_CHECKED_IN_EXPORTED", entityType: "ConstituencyDelegate", correlationId: randomUUID(), summary: `Downloaded the constituency session checked-in list (${rowCount} rows).`, metadata: { rowCount } },
  });
}

/** The display name of the staff member who declared the meeting open, for the dashboard. Null when the account is gone. */
export async function findStaffDisplayName(userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const user = await getPrisma().user.findUnique({ where: { id: userId }, select: { displayName: true } });
  return user?.displayName ?? null;
}
