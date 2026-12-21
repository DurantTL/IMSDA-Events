import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { LodgingCampusMap } from "@/components/lodging-campus-map";
import { LodgingFloorPlan } from "@/components/lodging-floor-plan";
import { LodgingViewsStrip } from "@/components/lodging-views-strip";
import { StaffPageHeader } from "@/components/staff-page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { resolveEventContext } from "@/modules/events/selection";
import { lodgingNightsLine, lodgingViewAccess } from "@/modules/lodging/lodging-views-model";
import { getCampusMap } from "@/modules/lodging/map-view";

export const metadata: Metadata = { title: staffPageTitles.lodgingMap };

/** The campus map (#779): the Assignments data on a picture map or, for Sunnydale Academy, a floor plan, for staff who manage registrations, with place and move for one guest at a time. */
export default async function LodgingMapPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions } = await resolveEventContext(requested);
  const strip = <LodgingViewsStrip access={lodgingViewAccess(permissions)} current="map" eventId={event.id} />;
  // The same check as the Assignments page, made here on the server.
  if (!permissions.includes("MANAGE_REGISTRATION")) {
    return <>{strip}<AccessRestricted title="The lodging map is restricted" detail="Staff who manage registrations can see who is placed in each building." whoToAsk="your event administrator" /></>;
  }
  const result = await getCampusMap(event.id, { canSeeSensitive: permissions.includes("VIEW_SENSITIVE_DATA") });
  if (result.kind === "NO_PROPERTY") {
    return (
      <>
        {strip}
        <StaffPageHeader description="Lodging is set up per event, starting with its property." />
        <section className="panel">
          <p>This event has no lodging property yet. {permissions.includes("CONFIGURE_EVENT") ? <>An event administrator chooses one on the <Link href={`/more/lodging?event=${encodeURIComponent(event.id)}`}>Lodging page</Link> first.</> : "Ask your event administrator to choose one first."}</p>
        </section>
      </>
    );
  }
  if (result.kind === "NO_MAP") {
    return (
      <>
        {strip}
        <StaffPageHeader description={`${result.propertyName} has no map yet.`} />
        <section className="panel">
          <p>No map exists for {result.propertyName} yet. Use the <Link href={`/more/lodging/assignments?event=${encodeURIComponent(event.id)}`}>Assignments page</Link> to see its rooms.</p>
        </section>
      </>
    );
  }
  if (result.kind === "FLOOR_PLAN") {
    return (
      <>
        {strip}
        <StaffPageHeader description={`${result.plan.propertyName}, ${lodgingNightsLine(result.plan.nights)}. Place a guest in a room or move one on the floor plan; the waitlist, households and bulk fills stay on the Assignments page.`} />
        <LodgingFloorPlan plan={result.plan} eventId={event.id} />
      </>
    );
  }
  return (
    <>
      {strip}
      <StaffPageHeader description={`${result.map.propertyName}, ${lodgingNightsLine(result.map.nights)}. Place a guest in a room or move one here; the waitlist, households and bulk fills stay on the Assignments page.`} />
      <LodgingCampusMap map={result.map} eventId={event.id} />
    </>
  );
}
