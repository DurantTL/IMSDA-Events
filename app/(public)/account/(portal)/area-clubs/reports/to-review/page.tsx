import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ReviewQueueEmpty, ReviewQueueTable } from "@/components/area-review-queue";
import { CoordinatorDestinationHeading } from "@/components/coordinator-destinations";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { logError } from "@/lib/logger";
import { serverSort } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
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
export default async function AreaRecordsToReviewPage({ searchParams }: { searchParams: Promise<{ sort?: string; dir?: string; page?: string }> }) {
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
  const sorting = serverSort(REVIEW_QUEUE_PATH, params, REVIEW_QUEUE_SORT_COLUMNS, REVIEW_QUEUE_DEFAULT_SORT);
  const rows = result ? sortReviewQueueRows(result.rows, sorting.order.key, sorting.order.dir) : [];
  const requested = Number(params.page);
  const slice = paginate(rows, Number.isFinite(requested) ? requested : 1, REVIEW_QUEUE_PAGE_SIZE);
  const pageHref = (page: number) => {
    const next = new URLSearchParams();
    if (typeof params.sort === "string") next.set("sort", params.sort);
    if (typeof params.dir === "string") next.set("dir", params.dir);
    if (page > 1) next.set("page", String(page));
    const query = next.toString();
    return query ? `${REVIEW_QUEUE_PATH}?${query}` : REVIEW_QUEUE_PATH;
  };
  return (
    <section className="public-manage-card page-stack coordinator-destination">
      <CoordinatorDestinationHeading clubYear={result?.clubYear} title="Records to review" />
      {result === null ? (
        <CoordinatorUnavailable what="Records to review" />
      ) : result.rows.length === 0 ? (
        <ReviewQueueEmpty switchOn={result.switchOn} />
      ) : (
        <>
          <p>{reviewQueueCountText(result.rows.length)}. {viewer.kind === "ACTING" ? "Open a record to read its item decisions." : "Open a record to mark each item OK or return it with a note."}</p>
          <ReviewQueueTable pageHref={pageHref} readOnly={viewer.kind === "ACTING"} slice={slice} sorting={sorting} />
        </>
      )}
    </section>
  );
}
