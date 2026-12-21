import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AreaAnalyticsBody, AREA_ANALYTICS_PATH, PAGE_PARAM } from "@/components/area-analytics";
import { AreaMembershipBody } from "@/components/area-membership";
import { CoordinatorDestinationHeading } from "@/components/coordinator-destinations";
import { CoordinatorUnavailable } from "@/components/coordinator-overview";
import { logError } from "@/lib/logger";
import { getAreaMembership } from "@/modules/area-membership/repository";
import { getAreaAnalytics } from "@/modules/area-analytics/repository";
import { areaCoordinatorClubKinds, currentAreaCoordinatorViewer } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Area numbers", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Area numbers (#1560, ADR 0022): follow-ups still outstanding in the coordinator's own area and how quickly they are
 * answered. The coordinator's ministries come from their grant on every request, and every read starts from them, so
 * another ministry's clubs are never read. Counts, days and club and event names only. A failed read says "unavailable", never zero.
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
  // Membership, honors and events are read on their own, so a failure in one part never hides or zeroes the other (#2268).
  const membership = await getAreaMembership(kinds, new Date()).catch((error: unknown) => {
    logError("Area membership numbers read failed", error);
    return null;
  });
  return (
    <section className="public-manage-card page-stack coordinator-destination">
      <CoordinatorDestinationHeading clubYear={data?.clubYear ?? membership?.clubYear} title="Area numbers" />
      <p className="field-help">Membership, honors earned and event attendance in your area, the follow-ups still outstanding and how quickly they are answered. Counts only; nothing here identifies a member or a child.</p>
      {membership === null ? (data === null ? null : <CoordinatorUnavailable what="Membership, honors and event numbers" />) : <AreaMembershipBody data={membership} path={AREA_ANALYTICS_PATH} scope="area" search={search} />}
      {data === null ? <CoordinatorUnavailable what={membership === null ? "Area numbers" : "Follow-up numbers"} /> : <AreaAnalyticsBody data={data} page={Number.isFinite(requested) ? requested : 1} search={search} />}
    </section>
  );
}
