import "server-only";

import { getPrisma } from "@/lib/prisma";
import { areaReviewEnabledFor, areaReviewSwitchClubYear } from "@/modules/club-reports/area-review";
import { itemsWaiting, type ReviewQueueRow } from "@/modules/club-reports/area-review-queue-domain";
import { pointItems } from "@/modules/club-reports/domain";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";

/** The club year before `clubYear` ("2026-27" gives "2025-26"). */
function previousClubYear(clubYear: string) {
  const start = Number(clubYear.slice(0, 4)) - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/**
 * The submitted Monthly Records of the coordinator's own clubs (active, non-visiting, their ministries) that still have
 * items waiting for a decision (#1701). The current club year and the one before it are read, each only while the
 * conference switch is on for that year: an August record is due in September, and `reviewReportItem` accepts decisions
 * while the switch is on for the record's own club year, so the list matches what can be decided. When neither year's
 * switch is on, `switchOn` is false and there are no rows. Reads club name, month and decision keys only.
 */
export async function listRecordsToReview(kinds: readonly ClubKindValue[], now = new Date()): Promise<{ switchOn: boolean; clubYear: string; rows: ReviewQueueRow[] }> {
  const prisma = getPrisma();
  const clubYear = areaReviewSwitchClubYear(now);
  if (kinds.length === 0) return { switchOn: false, clubYear, rows: [] };
  const years = [clubYear, previousClubYear(clubYear)];
  const enabledYears: string[] = [];
  for (const year of years) {
    if (await areaReviewEnabledFor(prisma, year)) enabledYears.push(year);
  }
  if (enabledYears.length === 0) return { switchOn: false, clubYear, rows: [] };
  const reports = await prisma.clubMonthlyReport.findMany({
    where: { clubYear: { in: enabledYears }, status: "SUBMITTED", organization: areaClubWhere(kinds) },
    orderBy: [{ reportMonth: "asc" }, { organization: { name: "asc" } }, { organizationId: "asc" }],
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
