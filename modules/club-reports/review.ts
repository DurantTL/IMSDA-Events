import "server-only";

import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { ClubReportError } from "@/modules/club-reports/repository";

/**
 * Marks a submitted monthly record Reviewed, or undoes it (#1246). The caller has already passed
 * `requireClubsAdministration()`: only a Clubs Administrator or a system administrator. A draft cannot be marked. The
 * change and its audit entry (who, when) are written together; nothing is written or audited when the record is
 * already in the wanted state. `version` is the record's `updatedAt` as the page loaded it: when the record has been
 * saved since, nothing changes and the person is asked to reload.
 */
export async function setClubReportReviewed(
  organizationId: string,
  reportMonth: string,
  reviewed: boolean,
  actorUserId: string,
  now = new Date(),
  version?: string,
): Promise<{ reviewedAt: string | null; changed: boolean }> {
  const changed = () => new ClubReportError("CLUB_REPORT_CONFLICT", "This record changed. Reload to see the latest.");
  const write = getPrisma().$transaction(async (tx) => {
    const report = await tx.clubMonthlyReport.findUnique({
      where: { organizationId_reportMonth: { organizationId, reportMonth } },
      select: { id: true, status: true, reviewedAt: true, updatedAt: true, organization: { select: { type: true, name: true } } },
    });
    if (!report || report.organization.type !== "CLUB") throw new ClubReportError("CLUB_REPORT_NOT_FOUND", "That record could not be found.");
    if (report.status !== "SUBMITTED") throw new ClubReportError("CLUB_REPORT_NOT_SUBMITTED", "Only a submitted record can be marked reviewed.");
    if (Boolean(report.reviewedAt) === reviewed) return { reviewedAt: report.reviewedAt?.toISOString() ?? null, changed: false };
    if (version !== undefined && report.updatedAt.toISOString() !== version) throw changed();
    // The mark changes no answer, so `updatedAt` (the version open forms and coordinator reviews send back) stays as it is.
    await tx.clubMonthlyReport.update({
      where: { id: report.id, updatedAt: report.updatedAt },
      data: { ...(reviewed ? { reviewedAt: now, reviewedByUserId: actorUserId } : { reviewedAt: null, reviewedByUserId: null }), updatedAt: report.updatedAt },
    });
    await writeAuditLog({
      actorUserId,
      action: reviewed ? "CLUB_REPORT_REVIEWED" : "CLUB_REPORT_REVIEW_UNDONE",
      entityType: "ClubMonthlyReport",
      entityId: report.id,
      summary: `${reviewed ? "Marked" : "Removed the reviewed mark from"} the ${reportMonth} monthly record for ${report.organization.name}${reviewed ? " reviewed" : ""}.`,
      metadata: { organizationId, reportMonth, reportId: report.id, at: now.toISOString() },
    }, tx);
    return { reviewedAt: reviewed ? now.toISOString() : null, changed: true };
  });
  return write.catch((error: unknown) => {
    // The record was saved while it was being marked: nothing is marked.
    if (error instanceof Error && "code" in error && error.code === "P2025") {
      throw changed();
    }
    throw error;
  });
}

/** Who marked a record Reviewed and when, for the staff record page. Null when it is not reviewed. */
export async function getClubReportReview(organizationId: string, reportMonth: string) {
  const row = await getPrisma().clubMonthlyReport.findUnique({
    where: { organizationId_reportMonth: { organizationId, reportMonth } },
    select: { status: true, reviewedAt: true, reviewedByUserId: true },
  });
  if (!row || row.status !== "SUBMITTED" || !row.reviewedAt) return null;
  const reviewer = row.reviewedByUserId
    ? await getPrisma().user.findUnique({ where: { id: row.reviewedByUserId }, select: { displayName: true } })
    : null;
  return { reviewedAt: row.reviewedAt.toISOString(), reviewedByName: reviewer?.displayName ?? null };
}
