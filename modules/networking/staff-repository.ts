import "server-only";

import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { effectiveEventEnd, eventEndSelect } from "@/modules/attendee-event-retention/event-end";
import { networkingCutoff } from "@/modules/attendee-event-retention/periods";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { NETWORKING_MODULE_KEY, reportActionSchema, spotInputSchema, spotUpdateSchema } from "@/modules/networking/domain";
import { NetworkingError } from "@/modules/networking/errors";
import { lockNetworkingAccounts } from "@/modules/networking/locks";
import { loadPersonTrees } from "@/modules/people/person-tree";

/**
 * Staff side of networking (#87): meeting spots, reports and counts. There is no way to browse profiles or see who is
 * meeting whom; a report shows only the two names and the reporter's words. Audit entries carry ids, never names or text.
 */

async function requireModuleOn(eventId: string) {
  if (!await isModuleEnabled(eventId, NETWORKING_MODULE_KEY)) throw new NetworkingError("UNAVAILABLE", "Attendee networking is off for this event.");
}

/** Which of these events have a report waiting, so its staff page stays reachable with the module off. */
export async function eventsWithOpenReports(eventIds: readonly string[]): Promise<Set<string>> {
  if (eventIds.length === 0) return new Set();
  const rows = await getPrisma().networkingReport.findMany({ where: { eventId: { in: [...eventIds] }, resolvedAt: null }, distinct: ["eventId"], select: { eventId: true } });
  return new Set(rows.map((row) => row.eventId));
}

/** Once networking records are due for deletion there is nothing left to remove anyone from. */
async function withinProfilePeriod(client: Prisma.TransactionClient, eventId: string) {
  const event = await client.event.findUnique({ where: { id: eventId }, select: eventEndSelect });
  return Boolean(event) && effectiveEventEnd(event!) > networkingCutoff(new Date());
}

/** Reports stay readable and actionable with the module off. */
export async function loadStaffNetworking(eventId: string) {
  const client = getPrisma();
  const [spots, reports, profiles, requests, accepted] = await Promise.all([
    client.networkingSpot.findMany({ where: { eventId }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, isActive: true } }),
    client.networkingReport.findMany({
      where: { eventId },
      orderBy: [{ resolvedAt: { sort: "desc", nulls: "first" } }, { createdAt: "desc" }, { id: "asc" }],
      select: { id: true, createdAt: true, reporterName: true, reportedName: true, reason: true, resolvedAt: true, reportedAccountId: true },
    }),
    client.networkingProfile.count({ where: { eventId, removedAt: null, withdrawnAt: null } }),
    client.networkingMeeting.count({ where: { eventId } }),
    client.networkingMeeting.count({ where: { eventId, status: "ACCEPTED" } }),
  ]);
  const canRemove = await withinProfilePeriod(client, eventId);
  const removed = new Set((await client.networkingProfile.findMany({ where: { eventId, removedAt: { not: null } }, select: { attendeeAccountId: true } })).map((row) => row.attendeeAccountId));
  return {
    spots,
    counts: { profiles, requests, accepted },
    canRemove,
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

/**
 * Takes the reported person out of this event's networking: every account of theirs, text cleared and meetings
 * cancelled. It is recorded even when they have already left, on the reported account's row.
 */
async function removePerson(tx: Prisma.TransactionClient, eventId: string, accountId: string, reportedPersonId: string) {
  const row = await tx.networkingProfile.findFirst({ where: { eventId, attendeeAccountId: accountId }, select: { personId: true } });
  const known = row?.personId || reportedPersonId || (await tx.attendeeAccountPersonLink.findUnique({ where: { accountId }, select: { personId: true } }))?.personId || null;
  const personIds = known ? [...(await loadPersonTrees(tx, [known])).get(known)!] : [];
  const theirs: Prisma.NetworkingProfileWhereInput = { eventId, OR: [{ attendeeAccountId: accountId }, { personId: { in: personIds } }] };
  const profiles = await tx.networkingProfile.findMany({ where: theirs, select: { attendeeAccountId: true } });
  const links = await tx.attendeeAccountPersonLink.findMany({ where: { personId: { in: personIds } }, select: { accountId: true } });
  const accountIds = [...new Set([accountId, ...profiles.map((profile) => profile.attendeeAccountId), ...links.map((link) => link.accountId)])];
  await lockNetworkingAccounts(tx, accountIds);
  const cleared = { displayName: "", headline: "", interests: "", church: "", removedAt: new Date() };
  await tx.networkingProfile.updateMany({ where: theirs, data: cleared });
  if (!row) {
    const person = known ? await tx.person.findUnique({ where: { id: known }, select: { id: true } }) : null;
    await tx.networkingProfile.create({ data: { eventId, attendeeAccountId: accountId, personId: person?.id ?? null, ...cleared } });
  }
  await tx.networkingMeeting.updateMany({
    where: { eventId, status: { in: ["PENDING", "ACCEPTED"] }, OR: [{ requesterAccountId: { in: accountIds } }, { inviteeAccountId: { in: accountIds } }] },
    data: { status: "CANCELLED" },
  });
}

/** Marks a report handled, or removes the reported person from this event's networking. */
export async function actOnReport(eventId: string, reportId: string, actorUserId: string, raw: unknown) {
  const { action } = reportActionSchema.parse(raw);
  await getPrisma().$transaction(async (tx) => {
    const report = await tx.networkingReport.findFirst({ where: { id: reportId, eventId }, select: { id: true, reportedAccountId: true, reportedPersonId: true } });
    if (!report) throw new NetworkingError("NOT_FOUND", "That report was not found.");
    if (action === "remove" && !await withinProfilePeriod(tx, eventId)) {
      throw new NetworkingError("UNAVAILABLE", "Networking for this event has been over too long to remove anyone. Mark the report as handled.");
    }
    if (action === "remove") await removePerson(tx, eventId, report.reportedAccountId, report.reportedPersonId);
    await tx.networkingReport.update({ where: { id: report.id }, data: { resolvedAt: new Date(), resolvedByUserId: actorUserId } });
    await writeAuditLog({
      eventId, actorUserId, action: action === "remove" ? "NETWORKING_PROFILE_REMOVED" : "NETWORKING_REPORT_RESOLVED",
      entityType: "NetworkingReport", entityId: report.id,
      summary: action === "remove" ? "Removed a profile from networking after a report." : "Marked a networking report as handled.",
      metadata: {},
    }, tx);
  });
}
