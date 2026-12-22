import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { NETWORKING_MODULE_KEY, reportActionSchema, spotInputSchema, spotUpdateSchema } from "@/modules/networking/domain";
import { NetworkingError } from "@/modules/networking/errors";

/**
 * Staff side of networking (#87): meeting spots, reports and counts. There is no way to browse profiles or see who is
 * meeting whom; a report shows only the two names and the reporter's words. Audit entries carry ids, never names or text.
 */

async function requireModuleOn(eventId: string) {
  if (!await isModuleEnabled(eventId, NETWORKING_MODULE_KEY)) throw new NetworkingError("UNAVAILABLE", "Attendee networking is off for this event.");
}

export async function loadStaffNetworking(eventId: string) {
  await requireModuleOn(eventId);
  const client = getPrisma();
  const [spots, reports, profiles, requests, accepted] = await Promise.all([
    client.networkingSpot.findMany({ where: { eventId }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, isActive: true } }),
    client.networkingReport.findMany({
      where: { eventId },
      orderBy: [{ resolvedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "asc" }],
      select: { id: true, createdAt: true, reporterName: true, reportedName: true, reason: true, resolvedAt: true, reportedAccountId: true },
    }),
    client.networkingProfile.count({ where: { eventId, removedAt: null } }),
    client.networkingMeeting.count({ where: { eventId } }),
    client.networkingMeeting.count({ where: { eventId, status: "ACCEPTED" } }),
  ]);
  const removed = new Set((await client.networkingProfile.findMany({ where: { eventId, removedAt: { not: null } }, select: { attendeeAccountId: true } })).map((row) => row.attendeeAccountId));
  return {
    spots,
    counts: { profiles, requests, accepted },
    reports: reports.map((report) => ({
      id: report.id,
      reportedOn: formatInConferenceTime(report.createdAt, { dateStyle: "medium", timeStyle: "short" }),
      reporterName: report.reporterName,
      reportedName: report.reportedName,
      reason: report.reason,
      resolved: report.resolvedAt !== null,
      removed: removed.has(report.reportedAccountId),
    })),
  };
}

export async function createSpot(eventId: string, actorUserId: string, raw: unknown) {
  await requireModuleOn(eventId);
  const input = spotInputSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    const spot = await tx.networkingSpot.create({ data: { eventId, name: input.name }, select: { id: true } });
    await writeAuditLog({ eventId, actorUserId, action: "NETWORKING_SPOT_CREATED", entityType: "NetworkingSpot", entityId: spot.id, summary: "Added a meeting spot.", metadata: {} }, tx);
  });
}

export async function updateSpot(eventId: string, spotId: string, actorUserId: string, raw: unknown) {
  await requireModuleOn(eventId);
  const input = spotUpdateSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    const changed = await tx.networkingSpot.updateMany({ where: { id: spotId, eventId }, data: input });
    if (changed.count === 0) throw new NetworkingError("NOT_FOUND", "That meeting spot was not found.");
    await writeAuditLog({
      eventId, actorUserId, action: "NETWORKING_SPOT_UPDATED", entityType: "NetworkingSpot", entityId: spotId,
      summary: "Changed a meeting spot.", metadata: { changed: Object.keys(input), ...(input.isActive === undefined ? {} : { isActive: input.isActive }) },
    }, tx);
  });
}

/** Marks a report handled, or removes the reported person from this event's networking (their text cleared, meetings cancelled). */
export async function actOnReport(eventId: string, reportId: string, actorUserId: string, raw: unknown) {
  await requireModuleOn(eventId);
  const { action } = reportActionSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    const report = await tx.networkingReport.findFirst({ where: { id: reportId, eventId }, select: { id: true, reportedAccountId: true, reportedPersonId: true } });
    if (!report) throw new NetworkingError("NOT_FOUND", "That report was not found.");
    if (action === "remove") {
      const accountId = report.reportedAccountId;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`networking:${accountId}`}, 0))`;
      const cleared = { displayName: "", headline: "", interests: "", church: "", removedAt: new Date() };
      const changed = await tx.networkingProfile.updateMany({ where: { eventId, attendeeAccountId: accountId }, data: cleared });
      if (changed.count === 0) {
        // They left after being reported: keep them from joining again.
        const personId = report.reportedPersonId || (await tx.attendeeAccountPersonLink.findUnique({ where: { accountId }, select: { personId: true } }))?.personId;
        if (!personId) throw new NetworkingError("CONFLICT", "That person has already left networking.");
        await tx.networkingProfile.create({ data: { eventId, attendeeAccountId: accountId, personId, ...cleared } });
      }
      await tx.networkingMeeting.updateMany({
        where: { eventId, status: { in: ["PENDING", "ACCEPTED"] }, OR: [{ requesterAccountId: accountId }, { inviteeAccountId: accountId }] },
        data: { status: "CANCELLED" },
      });
    }
    await tx.networkingReport.update({ where: { id: report.id }, data: { resolvedAt: new Date(), resolvedByUserId: actorUserId } });
    await writeAuditLog({
      eventId, actorUserId, action: action === "remove" ? "NETWORKING_PROFILE_REMOVED" : "NETWORKING_REPORT_RESOLVED",
      entityType: "NetworkingReport", entityId: report.id,
      summary: action === "remove" ? "Removed a profile from networking after a report." : "Marked a networking report as handled.",
      metadata: {},
    }, tx);
  });
}
