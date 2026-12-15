import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AreaAnalyticsBody, PAGE_PARAM } from "@/components/area-analytics";
import { CoordinatorDestinationHeading } from "@/components/coordinator-destinations";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { logError } from "@/lib/logger";
import { getAreaAnalytics } from "@/modules/area-analytics/repository";
import { areaCoordinatorClubKinds, currentAreaCoordinatorViewer } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Area numbers", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Area numbers (#1560, ADR 0022): follow-ups still outstanding in the coordinator's own area and how quickly they are
 * answered. The coordinator's ministries come from their grant on every request, and every read starts from them, so
 * another ministry's clubs are never read. Counts, days and club names only. A failed read says "unavailable", never zero.
 */
export default async function AreaAnalyticsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Layouts do not re-run on navigation, so every page checks for itself (#657).
  const viewer = await currentAreaCoordinatorViewer();
  if (!viewer) notFound();
  const kinds = await areaCoordinatorClubKinds(viewer);
  const search = await searchParams;
  const requested = Number(typeof search[PAGE_PARAM] === "string" ? search[PAGE_PARAM] : 1);
  const data = await getAreaAnalytics(kinds, new Date()).catch((error: unknown) => {
    // Logged without club or person data.
    logError("Area numbers read failed", error);
    return null;
  });
  return (
    <section className="public-manage-card page-stack coordinator-destination">
      <CoordinatorDestinationHeading clubYear={data?.clubYear} title="Area numbers" />
      <p className="field-help">Follow-ups still outstanding in your area, and how quickly they are answered. Counts and days only; nothing here identifies a member or a child.</p>
      {data === null ? <CoordinatorUnavailable what="Area numbers" /> : <AreaAnalyticsBody data={data} page={Number.isFinite(requested) ? requested : 1} search={search} />}
    </section>
  );
}
