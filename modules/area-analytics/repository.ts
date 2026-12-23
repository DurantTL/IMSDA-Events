import "server-only";

import { getPrisma } from "@/lib/prisma";
import { loadReplacedFrom } from "@/modules/adventurer-reports/coverage";
import { calendarDateIn } from "@/modules/calendar/domain";
import { areaReviewSwitchClubYear } from "@/modules/club-reports/area-review";
import { listRecordsToReview } from "@/modules/club-reports/area-review-queue";
import { clubJoinSelect, clubJoinedOn, monthlyReportProgress } from "@/modules/club-reports/domain";
import { MASTER_GUIDE_FEATURE_KEY } from "@/modules/master-guide/domain";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import type { ClubKindValue } from "@/modules/organizations/club-kind";
import {
  ANSWER_MONTHS,
  answerTimes,
  answerTimesByMonth,
  buildClubRows,
  followUpTotals,
  lastMonths,
  type AnswerSample,
  type ClubFollowUps,
} from "@/modules/area-analytics/domain";

/**
 * Area Coordinator numbers (#1560, ADR 0022). Every read starts from `areaClubWhere(kinds)`, the one rule for "the clubs this
 * coordinator may see" (their ministries, active, no visiting clubs), so another ministry's clubs are never read. An empty
 * `kinds` answers empty without reading anything. Counts, club names and timestamps only: no member, child, note or amount.
 */

export type AreaAnalytics = {
  clubYear: string;
  /** Whether item review is on (a Monthly Record can only be "to review" while it is). */
  reviewSwitchOn: boolean;
  totals: ReturnType<typeof followUpTotals>;
  clubsInArea: number;
  clubs: ClubFollowUps[];
  months: string[];
  recordReview: { overall: ReturnType<typeof answerTimes>; byMonth: ReturnType<typeof answerTimesByMonth> };
  masterGuide: { overall: ReturnType<typeof answerTimes>; byMonth: ReturnType<typeof answerTimesByMonth> };
};

export async function getAreaAnalytics(kinds: readonly ClubKindValue[], now = new Date()): Promise<AreaAnalytics> {
  const clubYear = areaReviewSwitchClubYear(now);
  const months = lastMonths(now, ANSWER_MONTHS);
  const empty = { overall: answerTimes([]), byMonth: answerTimesByMonth([], months) };
  if (kinds.length === 0) {
    return { clubYear, reviewSwitchOn: false, totals: followUpTotals([]), clubsInArea: 0, clubs: [], months, recordReview: empty, masterGuide: empty };
  }
  const prisma = getPrisma();
  const clubWhere = areaClubWhere(kinds);
  const clubs = await prisma.organization.findMany({ where: clubWhere, select: { id: true, name: true, clubKind: true, ...clubJoinSelect } });
  const clubIds = clubs.map((club) => club.id);
  // The window for "answered in the last 12 months": from the first day of the oldest month, as a Central calendar date.
  const windowStart = new Date(`${months[0]}-01T00:00:00Z`);
  windowStart.setUTCDate(windowStart.getUTCDate() - 1);

  const [toReview, waiting, reports, reviewed, approved] = await Promise.all([
    listRecordsToReview(kinds, now),
    prisma.masterGuideCandidate.findMany({
      where: { status: "CLUB_APPROVED", organization: { ...clubWhere, clubOptionalFeatures: { some: { featureKey: MASTER_GUIDE_FEATURE_KEY } } } },
      select: { organizationId: true },
    }),
    prisma.clubMonthlyReport.findMany({
      where: { clubYear, organizationId: { in: clubIds } },
      select: { organizationId: true, reportMonth: true, status: true },
    }),
    // Records the coordinator has answered: the first decision on any item, against when the record was first submitted.
    prisma.clubMonthlyReport.findMany({
      where: { organization: clubWhere, itemReviews: { some: { reviewedAt: { gte: windowStart } } } },
      select: { firstSubmittedAt: true, submittedAt: true, itemReviews: { select: { reviewedAt: true } } },
    }),
    prisma.masterGuideCandidate.findMany({
      where: { organization: clubWhere, clubApprovedAt: { not: null }, areaApprovedAt: { gte: windowStart } },
      select: { clubApprovedAt: true, areaApprovedAt: true },
    })
  ]);

  const countBy = (ids: readonly string[]) => {
    const counts = new Map<string, number>();
    for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    return counts;
  };
  const replacedFrom = await loadReplacedFrom(clubs);
  // Overdue months per club, by the same rule as the club's own dashboard (`monthlyReportProgress`).
  const overdue = new Map<string, number>();
  for (const club of clubs) {
    const own = reports.filter((report) => report.organizationId === club.id);
    const filed = new Set(own.filter((report) => report.status === "SUBMITTED").map((report) => report.reportMonth));
    const kept = new Set(own.map((report) => report.reportMonth));
    const missing = monthlyReportProgress(clubYear, now, filed, clubJoinedOn(club), kept, replacedFrom.get(club.id) ?? null).missing;
    if (missing > 0) overdue.set(club.id, missing);
  }
  const rows = buildClubRows(clubs.map((club) => ({ id: club.id, name: club.name })), {
    recordsToReview: countBy(toReview.rows.map((row) => row.organizationId)),
    masterGuideWaiting: countBy(waiting.map((candidate) => candidate.organizationId)),
    recordsOverdue: overdue,
  });

  const reviewSamples: AnswerSample[] = [];
  for (const report of reviewed) {
    const startedAt = report.firstSubmittedAt ?? report.submittedAt;
    if (!startedAt || report.itemReviews.length === 0) continue;
    const answeredAt = new Date(Math.min(...report.itemReviews.map((review) => review.reviewedAt.getTime())));
    reviewSamples.push({ startedAt, answeredAt });
  }
  const guideSamples: AnswerSample[] = approved.flatMap((candidate) => (candidate.clubApprovedAt && candidate.areaApprovedAt ? [{ startedAt: candidate.clubApprovedAt, answeredAt: candidate.areaApprovedAt }] : []));
  // Only answers inside the twelve months shown count toward the overall figure too, so the table and the headline agree.
  const inWindow = (sample: AnswerSample) => months.includes(calendarDateIn(sample.answeredAt).slice(0, 7));
  const shown = (samples: AnswerSample[]) => {
    const kept = samples.filter(inWindow);
    return { overall: answerTimes(kept), byMonth: answerTimesByMonth(kept, months) };
  };
  return {
    clubYear,
    reviewSwitchOn: toReview.switchOn,
    totals: followUpTotals(rows),
    clubsInArea: clubs.length,
    clubs: rows,
    months,
    recordReview: shown(reviewSamples),
    masterGuide: shown(guideSamples),
  };
}
