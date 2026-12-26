import "server-only";

import type { Prisma } from "@prisma/client";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { effectiveEventEnd, eventEndSelect } from "@/modules/attendee-event-retention/event-end";
import { dateChangeGraceCutoff, networkingCutoff, safetyReportCutoff, sharedCardCutoff } from "@/modules/attendee-event-retention/periods";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { localDateKey } from "@/modules/cancellation-policy/event-time";
import { lockExhibitorShareAccounts } from "@/modules/exhibitor-leads/locks";
import { loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";
import { lockRetentionHoldsForRemoval } from "@/modules/legal-holds/removal-guard";
import { lockNetworkingAccounts } from "@/modules/networking/locks";
import { loadPersonIdentity } from "@/modules/people/person-tree";

/**
 * Deletes what the attendee event tools (#87) no longer keep. Run by the scheduled outbox sweep, whether or not the
 * modules are on. Safe to run again at any time: it works in batches, takes the same account locks as the people it
 * might race, and logs and audits counts only. A record goes only when its event and the record itself are both past
 * the period, and not within a few days of the event's dates being changed. A safety report about or by a person, or at
 * an event, under an active retention hold is kept. Blocks are not touched: they go with the account.
 */

type Client = Prisma.TransactionClient;
type Batch = (tx: Client) => Promise<number>;

const BATCH_SIZE = 200;
const MAX_BATCHES = 50;

/** Runs a batch until it finds less than a full one; what is left waits for the next sweep. */
async function inBatches(kind: string, size: number, run: Batch) {
  let total = 0;
  for (let round = 0; round < MAX_BATCHES; round += 1) {
    const deleted = await getPrisma().$transaction(async (tx) => {
      const count = await run(tx);
      if (count > 0) {
        await writeAuditLog({
          action: "ATTENDEE_TOOL_RECORDS_EXPIRED", entityType: "Retention",
          summary: "Deleted attendee event tool records past their keep time.", metadata: { kind, count },
        }, tx);
      }
      return count;
    }, { timeout: 30_000 });
    total += deleted;
    if (deleted < size) break;
  }
  return total;
}

/** Events whose dates staff changed, in settings or from the calendar, since the grace cutoff. */
export async function recentlyRedated(tx: Client, eventIds: string[], now: Date) {
  const rows = await tx.auditLog.findMany({
    where: { eventId: { in: eventIds }, action: { in: ["EVENT_SETTINGS_UPDATED", "CALENDAR_EVENT_DATES_UPDATED"] }, createdAt: { gt: dateChangeGraceCutoff(now) } },
    select: { eventId: true, action: true, metadata: true },
  });
  // A settings save is logged whatever changed, so compare the end date it moved from and to.
  const movedEnd = (metadata: unknown) => {
    const { before, after } = (metadata ?? {}) as { before?: { endsAt?: string; timezone?: string }; after?: { endsOn?: string } };
    return Boolean(before?.endsAt && before.timezone && after?.endsOn && localDateKey(new Date(before.endsAt), before.timezone) !== after.endsOn);
  };
  return new Set(rows.filter((row) => row.action === "CALENDAR_EVENT_DATES_UPDATED" || movedEnd(row.metadata)).map((row) => row.eventId));
}

/** The events whose records may be deleted for this cutoff. */
async function dueEventIds(tx: Client, cutoff: Date, now: Date) {
  const events = await tx.event.findMany({ where: { endsAt: { lte: cutoff } }, select: { id: true, ...eventEndSelect } });
  const due = events.filter((event) => effectiveEventEnd(event) <= cutoff).map((event) => event.id);
  if (due.length === 0) return due;
  const redated = await recentlyRedated(tx, due, now);
  return due.filter((id) => !redated.has(id));
}

/** The people under an active hold, and every account that is theirs by the rule anonymization uses, linked or not. */
async function heldIdentities(tx: Client, heldPersonIds: Iterable<string>) {
  const personIds = new Set<string>();
  const accountIds = new Set<string>();
  for (const personId of heldPersonIds) {
    const identity = await loadPersonIdentity(tx, personId);
    identity.personIds.forEach((id) => personIds.add(id));
    identity.accountIds.forEach((id) => accountIds.add(id));
  }
  return { personIds: [...personIds], accountIds: [...accountIds] };
}

export async function applyAttendeeToolRetention(now = new Date(), size = BATCH_SIZE) {
  const cardCutoff = sharedCardCutoff(now);
  const recordCutoff = networkingCutoff(now);
  const reportCutoff = safetyReportCutoff(now);
  const failed: string[] = [];
  // One kind failing doesn't stop the others; the run still ends in an error.
  const kind = async (name: string, run: Batch) => {
    try {
      return await inBatches(name, size, run);
    } catch (error) {
      logError(`Attendee event tool retention failed for ${name}`, error);
      failed.push(name);
      return 0;
    }
  };

  const sharedCards = await kind("sharedCards", async (tx) => {
    const eventIds = await dueEventIds(tx, cardCutoff, now);
    const due = { eventId: { in: eventIds }, consentedAt: { lte: cardCutoff } };
    const rows = await tx.exhibitorLead.findMany({ where: due, take: size, orderBy: { id: "asc" }, select: { id: true, attendeeAccountId: true } });
    if (rows.length === 0) return 0;
    await lockExhibitorShareAccounts(tx, rows.map((row) => row.attendeeAccountId));
    return (await tx.exhibitorLead.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...due } })).count;
  });

  const meetings = await kind("meetings", async (tx) => {
    const eventIds = await dueEventIds(tx, recordCutoff, now);
    const due = { eventId: { in: eventIds }, createdAt: { lte: recordCutoff } };
    const rows = await tx.networkingMeeting.findMany({ where: due, take: size, orderBy: { id: "asc" }, select: { id: true, requesterAccountId: true, inviteeAccountId: true } });
    if (rows.length === 0) return 0;
    await lockNetworkingAccounts(tx, rows.flatMap((row) => [row.requesterAccountId, row.inviteeAccountId]));
    return (await tx.networkingMeeting.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...due } })).count;
  });

  // Staff-removal marks go too: networking closed when the event ended, so they no longer stop anything.
  const profiles = await kind("profiles", async (tx) => {
    const eventIds = await dueEventIds(tx, recordCutoff, now);
    const due: Prisma.NetworkingProfileWhereInput = {
      eventId: { in: eventIds },
      createdAt: { lte: recordCutoff },
      OR: [{ removedAt: null }, { removedAt: { lte: recordCutoff } }],
    };
    const rows = await tx.networkingProfile.findMany({ where: due, take: size, orderBy: { id: "asc" }, select: { id: true, attendeeAccountId: true } });
    if (rows.length === 0) return 0;
    await lockNetworkingAccounts(tx, rows.map((row) => row.attendeeAccountId));
    return (await tx.networkingProfile.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...due } })).count;
  });

  const reports = await kind("safetyReports", async (tx) => {
    // First statement, so a hold placed while this runs waits or is seen.
    await lockRetentionHoldsForRemoval(tx);
    const holds = await loadActiveHoldTargets(tx);
    const held = await heldIdentities(tx, holds.personIds);
    const eventIds = await dueEventIds(tx, reportCutoff, now);
    const due: Prisma.NetworkingReportWhereInput = {
      createdAt: { lte: reportCutoff },
      eventId: { in: eventIds.filter((id) => !holds.eventIds.has(id)) },
      reportedPersonId: { notIn: held.personIds },
      reportedAccountId: { notIn: held.accountIds },
      reporterAccountId: { notIn: held.accountIds },
    };
    const rows = await tx.networkingReport.findMany({ where: due, take: size, orderBy: { id: "asc" }, select: { id: true, reportedAccountId: true } });
    if (rows.length === 0) return 0;
    await lockNetworkingAccounts(tx, rows.map((row) => row.reportedAccountId));
    return (await tx.networkingReport.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...due } })).count;
  });

  if (failed.length > 0) throw new Error(`Attendee event tool retention failed for: ${failed.join(", ")}`);
  return { sharedCards, meetings, profiles, reports };
}
