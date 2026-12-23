import type { Metadata } from "next";
import { serverSort } from "@/lib/list-sort";
import { COORDINATOR_GLANCE_SORT_COLUMNS } from "@/modules/club-reports/area-table-sort";
import { notFound } from "next/navigation";
import { CoordinatorOverviewBody, CoordinatorOverviewHeading, type CoordinatorOverviewData } from "@/components/coordinator-overview";
import { AreaAnalyticsLink } from "@/components/area-analytics";
import { ReviewQueueCountLink } from "@/components/area-review-queue";
import { listAdventurerReportsToReview } from "@/modules/adventurer-reports/area-review";
import { listRecordsToReview } from "@/modules/club-reports/area-review-queue";
import { CoordinatorFindClub } from "@/components/coordinator-find-club";
import { ClubNewYearStatus } from "@/components/club-new-year-status";
import { UpcomingDeadlines } from "@/components/upcoming-deadlines";
import { logError } from "@/lib/logger";
import { listUpcomingDeadlines } from "@/modules/calendar/deadline-list";
import { parseClubQuery } from "@/modules/club-reports/area-summary-domain";
import { resolveAreaClubYear } from "@/modules/club-reports/area-export";
import { getAreaClubsSummary } from "@/modules/club-reports/area-summary-repository";
import { buildCoordinatorOverview } from "@/modules/club-reports/coordinator-overview-domain";
import { listClubsNewYearStatus } from "@/modules/club-rosters/carry-forward";
import { carryForwardOversightOpen } from "@/modules/club-rosters/carry-forward-domain";
import { currentAreaCoordinatorClubKinds } from "@/modules/organizations/area-coordinators";
import { currentOwnDirectedClubIds } from "@/modules/organizations/own-directed-club-ids";

export const metadata: Metadata = { title: "Club overview", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * The coordinator Overview (#1186). The grant check stays first and unchanged.
 * The summary read is the only one whose failure shows "unavailable": a failed
 * read must never become zero clubs or a Submitted record. The year, the month
 * and every total come from `getAreaClubsSummary` for the one queried year.
 */
export default async function AreaOverviewPage({ searchParams }: { searchParams: Promise<{ year?: string; q?: string; sort?: string; dir?: string }> }) {
  // Layouts do not re-run on navigation, so every page checks for itself (#657).
  const kinds = await currentAreaCoordinatorClubKinds();
  if (!kinds) notFound();
  const params = await searchParams;
  const clubYear = resolveAreaClubYear(params.year);
  const query = parseClubQuery(params.q);
  const now = new Date();
  const [clubs, deadlines, newYearStatus, ownClubIds, toReviewCount, adventurerCount] = await Promise.all([
    getAreaClubsSummary(clubYear, now, { kinds }).catch((error: unknown) => {
      // Logged without club or person data; the page shows "unavailable" instead of any count.
      logError("Coordinator overview summary read failed", error, { clubYear });
      return null;
    }),
    listUpcomingDeadlines(),
    // Which clubs haven't started next year's roster (#414): counts only, August through October.
    carryForwardOversightOpen(now) ? listClubsNewYearStatus(now, { kinds }) : Promise.resolve(null),
    // The clubs this coordinator also directs open normally from Clubs at a glance; every other club opens view only (#1551).
    currentOwnDirectedClubIds(),
    // Records waiting for item review (#1701): a count only while review is on; a failed read just hides the link.
    listRecordsToReview(kinds).then((queue) => queue.rows.length).catch((error: unknown) => {
      // Logged without club or person data.
      logError("Coordinator records to review count failed", error);
      return 0;
    }),
    listAdventurerReportsToReview(kinds).then((rows) => rows?.length ?? 0).catch((error: unknown) => {
      logError("Coordinator Adventurer reports to review count failed", error);
      return 0;
    }),
  ]);
  const data: CoordinatorOverviewData = clubs
    ? { status: "ready", clubs, overview: buildCoordinatorOverview(clubs, clubYear, now) }
    : { status: "unavailable" };
  return (
    <>
      <UpcomingDeadlines deadlines={deadlines} />
      <section className="public-manage-card page-stack area-overview-page coordinator-overview">
        <CoordinatorOverviewHeading clubYear={clubYear} />
        <ReviewQueueCountLink adventurerCount={adventurerCount} count={toReviewCount} />
        <AreaAnalyticsLink />
        {clubs && <CoordinatorFindClub clubYear={clubYear} />}
        <CoordinatorOverviewBody data={data} now={now} ownClubIds={ownClubIds} query={query} sorting={serverSort("/account/area-clubs/overview", params, COORDINATOR_GLANCE_SORT_COLUMNS, { key: null, dir: "asc" })} />
        {clubs && <ClubNewYearStatus clubHref={(id) => `/account/area/${id}`} status={newYearStatus} />}
      </section>
    </>
  );
}
