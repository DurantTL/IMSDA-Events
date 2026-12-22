import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { networkingCutoff, safetyReportCutoff, sharedCardCutoff } from "@/modules/attendee-event-retention/periods";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { lockExhibitorShareAccounts } from "@/modules/exhibitor-leads/locks";
import { loadActiveHoldTargets } from "@/modules/legal-holds/answers-under-hold";
import { lockRetentionHoldsForRemoval } from "@/modules/legal-holds/removal-guard";
import { lockNetworkingAccounts } from "@/modules/networking/locks";
import { loadPersonTrees } from "@/modules/people/person-tree";

/**
 * Deletes what the attendee event tools (#87) no longer keep. Run by the scheduled outbox sweep, whether or not the
 * modules are on. Safe to run again at any time: it works in batches, takes the same account locks as the people it
 * might race, and logs and audits counts only. A safety report about or by a person, or at an event, under an active
 * retention hold is kept. Blocks are not touched: they go with the account.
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

export async function applyAttendeeToolRetention(now = new Date(), size = BATCH_SIZE) {
  const cardsEnded = { event: { endsAt: { lte: sharedCardCutoff(now) } } };
  const networkingEnded = { event: { endsAt: { lte: networkingCutoff(now) } } };
  const reportCutoff = safetyReportCutoff(now);

  const sharedCards = await inBatches("sharedCards", size, async (tx) => {
    const rows = await tx.exhibitorLead.findMany({ where: cardsEnded, take: size, orderBy: { id: "asc" }, select: { id: true, attendeeAccountId: true } });
    if (rows.length === 0) return 0;
    await lockExhibitorShareAccounts(tx, rows.map((row) => row.attendeeAccountId));
    return (await tx.exhibitorLead.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...cardsEnded } })).count;
  });

  const meetings = await inBatches("meetings", size, async (tx) => {
    const rows = await tx.networkingMeeting.findMany({ where: networkingEnded, take: size, orderBy: { id: "asc" }, select: { id: true, requesterAccountId: true, inviteeAccountId: true } });
    if (rows.length === 0) return 0;
    await lockNetworkingAccounts(tx, rows.flatMap((row) => [row.requesterAccountId, row.inviteeAccountId]));
    return (await tx.networkingMeeting.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...networkingEnded } })).count;
  });

  // Staff-removal marks go too: networking closed when the event ended, so they no longer stop anything.
  const profiles = await inBatches("profiles", size, async (tx) => {
    const rows = await tx.networkingProfile.findMany({ where: networkingEnded, take: size, orderBy: { id: "asc" }, select: { id: true, attendeeAccountId: true } });
    if (rows.length === 0) return 0;
    await lockNetworkingAccounts(tx, rows.map((row) => row.attendeeAccountId));
    return (await tx.networkingProfile.deleteMany({ where: { id: { in: rows.map((row) => row.id) }, ...networkingEnded } })).count;
  });

  const reports = await inBatches("safetyReports", size, async (tx) => {
    // First statement, so a hold placed while this runs waits or is seen.
    await lockRetentionHoldsForRemoval(tx);
    const holds = await loadActiveHoldTargets(tx);
    const heldPersonIds = [...(await loadPersonTrees(tx, [...holds.personIds])).values()].flatMap((tree) => [...tree]);
    const heldAccounts = heldPersonIds.length
      ? (await tx.attendeeAccountPersonLink.findMany({ where: { personId: { in: heldPersonIds } }, select: { accountId: true } })).map((link) => link.accountId)
      : [];
    const due: Prisma.NetworkingReportWhereInput = {
      createdAt: { lte: reportCutoff },
      event: { endsAt: { lte: reportCutoff } },
      eventId: { notIn: [...holds.eventIds] },
      reportedPersonId: { notIn: heldPersonIds },
      reportedAccountId: { notIn: heldAccounts },
      reporterAccountId: { notIn: heldAccounts },
    };
    const rows = await tx.networkingReport.findMany({ where: due, take: size, orderBy: { id: "asc" }, select: { id: true, reportedAccountId: true } });
    if (rows.length === 0) return 0;
    await lockNetworkingAccounts(tx, rows.map((row) => row.reportedAccountId));
    return (await tx.networkingReport.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })).count;
  });

  return { sharedCards, meetings, profiles, reports };
}
