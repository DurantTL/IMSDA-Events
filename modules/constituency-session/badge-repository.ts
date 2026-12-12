import "server-only";

import { randomUUID } from "node:crypto";
import { getPrisma } from "@/lib/prisma";
import { AttendeePassTokenError } from "@/modules/checkin/attendee-pass-token";
import { ConstituencyError } from "@/modules/constituency-session/access";
import { createDelegateBadgeToken, verifyDelegateBadgeToken } from "@/modules/constituency-session/badge-token";
import { renderBadgePdf } from "@/modules/constituency-session/badge-pdf";
import { BADGES_OVER_CAP_MESSAGE, filterBadgeRows, MAX_BADGES_PER_SHEET, type BadgeFilters } from "@/modules/constituency-session/badges-domain";
import { extractDelegateBadgeToken } from "@/modules/constituency-session/shared";
import { listDelegates, requireEvent } from "@/modules/constituency-session/repository";

/**
 * Badges and badge scans (#2047, slice 3). The sheet is built from the delegate list at the moment it is asked for, so a
 * correction on the list is on the next print. Every sheet is audited, with the count and the filters (a type, and whether a
 * church was chosen), never a name, before the file is sent. A scan only turns a badge into a delegate id; it changes nothing.
 */

export type BadgeSheet = { pdf: Uint8Array; badgeCount: number };

export async function buildBadgeSheet(eventId: string, filters: BadgeFilters, now: Date = new Date()): Promise<BadgeSheet> {
  await requireEvent(getPrisma(), eventId);
  const rows = filterBadgeRows(await listDelegates(eventId), filters);
  if (rows.length === 0) throw new ConstituencyError("No delegates match those filters, so there are no badges to print.", "DELEGATE_NOT_FOUND", 404);
  if (rows.length > MAX_BADGES_PER_SHEET) throw new ConstituencyError(BADGES_OVER_CAP_MESSAGE, "REQUEST_TOO_LARGE", 413);
  const pdf = await renderBadgePdf(rows, (row) => createDelegateBadgeToken({ eventId, delegateId: row.id }), now);
  return { pdf, badgeCount: rows.length };
}

/** Records that a badge sheet was made: who, how many and which filters. Written before the file is sent. */
export async function auditBadgeExport(eventId: string, actorUserId: string, badgeCount: number, filters: BadgeFilters): Promise<void> {
  await getPrisma().auditLog.create({
    data: {
      eventId,
      actorUserId,
      action: "CONSTITUENCY_BADGES_PRINTED",
      entityType: "ConstituencyDelegate",
      correlationId: randomUUID(),
      summary: `Downloaded the constituency session badge sheet (${badgeCount} ${badgeCount === 1 ? "badge" : "badges"}).`,
      metadata: { badgeCount, type: filters.type || null, churchFiltered: filters.church !== "" },
    },
  });
}

/** The delegate a scanned badge belongs to, for this event. One plain sentence when it is not a good badge or the delegate is gone. */
export async function resolveBadgeScan(eventId: string, scanned: string): Promise<{ delegateId: string }> {
  const token = extractDelegateBadgeToken(scanned);
  if (!token) throw new ConstituencyError("That is not a delegate badge. Scan the QR code on a delegate's badge.", "BADGE_INVALID", 400);
  let delegateId: string;
  try {
    delegateId = verifyDelegateBadgeToken(token, { expectedEventId: eventId }).delegateId;
  } catch (error) {
    if (error instanceof AttendeePassTokenError && error.code !== "PASS_CONFIGURATION_INVALID") {
      throw new ConstituencyError(error.code === "PASS_EVENT_MISMATCH" ? "That badge is for another event." : "That badge is not valid. Find the delegate by name instead.", "BADGE_INVALID", 400);
    }
    throw error;
  }
  const found = await getPrisma().constituencyDelegate.findFirst({ where: { id: delegateId, eventId }, select: { id: true } });
  if (!found) throw new ConstituencyError("That delegate is not on this list any more.", "DELEGATE_NOT_FOUND", 404);
  return { delegateId: found.id };
}
