import "server-only";

import { getPrisma } from "@/lib/prisma";
import { areaReviewEnabledFor, areaReviewSwitchClubYear } from "@/modules/club-reports/area-review";
import { itemsWaiting, type ReviewQueueRow } from "@/modules/club-reports/area-review-queue-domain";
import { pointItems } from "@/modules/club-reports/domain";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";

/**
 * The submitted Monthly Records of the coordinator's own clubs (active, non-visiting, their ministries) that still have
 * items waiting for a decision (#1701). Only for the current club year, and only while the conference switch is on for
 * it; otherwise `switchOn` is false and there are no rows. Reads club name, month and decision keys only.
 */
export async function listRecordsToReview(kinds: readonly ClubKindValue[], now = new Date()): Promise<{ switchOn: boolean; clubYear: string; rows: ReviewQueueRow[] }> {
  const prisma = getPrisma();
  const clubYear = areaReviewSwitchClubYear(now);
  if (kinds.length === 0 || !(await areaReviewEnabledFor(prisma, clubYear))) return { switchOn: false, clubYear, rows: [] };
  const reports = await prisma.clubMonthlyReport.findMany({
    where: { clubYear, status: "SUBMITTED", organization: areaClubWhere(kinds) },
    select: {
      reportMonth: true,
      organization: { select: { id: true, name: true } },
      itemReviews: { where: { supersededAt: null }, select: { itemKey: true } },
    },
  });
  const rows = reports
    .map((report) => ({
      organizationId: report.organization.id,
      clubName: report.organization.name,
      reportMonth: report.reportMonth,
      waiting: itemsWaiting(report.itemReviews.map((review) => review.itemKey)),
      itemCount: pointItems.length,
    }))
    .filter((row) => row.waiting > 0);
  return { switchOn: true, clubYear, rows };
}
