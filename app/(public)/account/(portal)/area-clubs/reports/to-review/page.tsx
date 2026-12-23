import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AdventurerReviewQueue, ReviewQueueEmpty, ReviewQueueTable } from "@/components/area-review-queue";
import { CoordinatorDestinationHeading } from "@/components/coordinator-destinations";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { logError } from "@/lib/logger";
import { serverSort, sortRows } from "@/lib/list-sort";
import { paginate, parsePageParam } from "@/lib/pagination";
import {
  ADVENTURER_QUEUE_PAGE_SIZE,
  ADVENTURER_QUEUE_SORT_COLUMNS,
  listAdventurerReportsToReview,
} from "@/modules/adventurer-reports/area-review";
import { listRecordsToReview } from "@/modules/club-reports/area-review-queue";
import {
  REVIEW_QUEUE_DEFAULT_SORT,
  REVIEW_QUEUE_PAGE_SIZE,
  REVIEW_QUEUE_PATH,
  REVIEW_QUEUE_SORT_COLUMNS,
  sortReviewQueueRows,
  reviewQueueCountText,
} from "@/modules/club-reports/area-review-queue-domain";
import { areaCoordinatorClubKinds, currentAreaCoordinatorViewer } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Records to review", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Monthly Records waiting for item review (#1701): the coordinator's own clubs only, while the conference switch is on.
 * Read only: each row opens the existing record page, where the decisions are made. A failed read says "unavailable",
 * never an empty list.
 */
export default async function AreaRecordsToReviewPage({ searchParams }: { searchParams: Promise<{ sort?: string; dir?: string; page?: string; advSort?: string; advDir?: string; advPage?: string }> }) {
  // Layouts do not re-run on navigation, so every page checks for itself (#657).
  const viewer = await currentAreaCoordinatorViewer();
  if (!viewer) notFound();
  const kinds = await areaCoordinatorClubKinds(viewer);
  const params = await searchParams;
  const result = await listRecordsToReview(kinds).catch((error: unknown) => {
    // Logged without club or person data.
    logError("Coordinator records to review read failed", error);
    return null;
  });
  const adventurer = await listAdventurerReportsToReview(kinds).catch((error: unknown) => {
    logError("Coordinator Adventurer reports to review read failed", error);
    return "unavailable" as const;
  });
  // An Adventurer-only coordinator has no use for the empty Monthly Records message.
  const hideRecords = adventurer !== null && result !== null && result.rows.length === 0 && !kinds.includes("PATHFINDER");
  const sorting = serverSort(REVIEW_QUEUE_PATH, params, REVIEW_QUEUE_SORT_COLUMNS, REVIEW_QUEUE_DEFAULT_SORT);
  const rows = result ? sortReviewQueueRows(result.rows, sorting.order.key, sorting.order.dir) : [];
  const requested = Number(params.page);
  const slice = paginate(rows, Number.isFinite(requested) ? requested : 1, REVIEW_QUEUE_PAGE_SIZE);
  // Both tables page and sort on their own, so each keeps the other's address.
  const hrefWith = (name: "page" | "advPage", page: number) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (typeof value === "string" && key !== name) next.set(key, value);
    if (page > 1) next.set(name, String(page));
    const query = next.toString();
    return query ? `${REVIEW_QUEUE_PATH}?${query}` : REVIEW_QUEUE_PATH;
  };
  const pageHref = (page: number) => hrefWith("page", page);
  const adventurerSorting = serverSort(REVIEW_QUEUE_PATH, params, ADVENTURER_QUEUE_SORT_COLUMNS, { key: "month", dir: "asc" }, { prefix: "adv" });
  const adventurerRows = Array.isArray(adventurer)
    ? sortRows(adventurer, adventurerSorting.order.key, adventurerSorting.order.dir, { club: (row) => row.clubName, month: (row) => row.reportMonth })
    : [];
  const adventurerSlice = paginate(adventurerRows, parsePageParam(params.advPage), ADVENTURER_QUEUE_PAGE_SIZE);
  return (
    <section className="public-manage-card page-stack coordinator-destination">
      <CoordinatorDestinationHeading clubYear={result?.clubYear} title="Records to review" />
      {result === null ? (
        <CoordinatorUnavailable what="Records to review" />
      ) : hideRecords ? null : result.rows.length === 0 ? (
        <ReviewQueueEmpty switchOn={result.switchOn} />
      ) : (
        <>
          <p>{reviewQueueCountText(result.rows.length)}. {viewer.kind === "ACTING" ? "Open a record to read its item decisions." : "Open a record to mark each item OK or return it with a note."}</p>
          <ReviewQueueTable pageHref={pageHref} readOnly={viewer.kind === "ACTING"} slice={slice} sorting={sorting} />
        </>
      )}
      {adventurer === "unavailable" ? (
        <CoordinatorUnavailable what="Adventurer reports to review" />
      ) : adventurer !== null ? (
        <AdventurerReviewQueue pageHref={(page) => hrefWith("advPage", page)} readOnly={viewer.kind === "ACTING"} slice={adventurerSlice} sorting={adventurerSorting} />
      ) : null}
    </section>
  );
}
