import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccessRestricted } from "@/components/access-restricted";
import { CheckInStationsPanel } from "@/components/check-in-stations-panel";
import { CheckInWorkspace } from "@/components/check-in-workspace";
import { DeskLocationSelect } from "@/components/desk-location-select";
import { deskLocationLabel } from "@/modules/event-locations/label";
import { resolveLocationFilter } from "@/modules/event-locations/filter";
import { getCurrentSession } from "@/modules/access/current-session";
import { GateArrivalsList } from "@/components/gate-arrivals-list";
import { isGateModeEnabled, listGateArrivals } from "@/modules/checkin-stations/gate-service";
import { listActiveStations } from "@/modules/checkin-stations/repository";
import type { CurrentGroup } from "@/modules/attendee-groups/domain";
import { loadCurrentGroups } from "@/modules/attendee-groups/repository";
import { logError } from "@/lib/logger";
import { findDefaultCheckInEventId } from "@/modules/checkin/default-event";
import { activeRegistrationStatuses } from "@/modules/events/lifecycle";
import { resolveEventContext } from "@/modules/events/selection";
import { projectCheckInArrivals } from "@/modules/checkin/arrival-view";
import { getPrisma } from "@/lib/prisma";
import { classifyAttendeeType } from "@/modules/attendee-types/domain";
import { memberPhotoThumbUrlsByPerson } from "@/modules/profile-photos/member-photo-viewing";
import { listRegistrations } from "@/modules/registrations/repository";
import { backgroundFlaggedAttendeeIds } from "@/modules/background-checks/repository";
import { listClubCheckInInfo } from "@/modules/club-registrations/repository";
import { staffPageTitles } from "@/components/staff-navigation";

export const metadata: Metadata = {
  title: staffPageTitles.checkIn,
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default async function CheckInPage({ searchParams }: { searchParams: Promise<{ event?: string; location?: string }> }) {
  const { event: requested, location: requestedLocation } = await searchParams;
  // #470: a signed-out visitor goes to staff sign-in and comes straight back
  // here (the login page validates `next` as a same-site path).
  const { user } = await getCurrentSession();
  if (!user) {
    redirect(requested
      ? `/sign-in?next=${encodeURIComponent(`/check-in?event=${encodeURIComponent(requested)}`)}`
      : "/sign-in?next=/check-in");
  }
  // #470: a bare /check-in opens an event this account can check people in
  // at, rather than whichever event happens to sort first.
  if (!requested) {
    const defaultEventId = await findDefaultCheckInEventId(user);
    if (defaultEventId) redirect(`/check-in?event=${encodeURIComponent(defaultEventId)}`);
  }
  const { event, permissions } = await resolveEventContext(requested);
  if (!permissions.includes("MANAGE_CHECK_IN")) {
    return <AccessRestricted title="Staff access required" detail="Check-in is for event administrators and check-in staff. Your account doesn't have check-in access for this event." whoToAsk="your event administrator" />;
  }
  // A check-in desk can work one location, or all of them at once (#413).
  const { locations, locationId, selected } = await resolveLocationFilter(event.id, requestedLocation);
  // #825: the live list asks other devices' changes from this moment (minus a
  // safety overlap), so nothing checked in while the page loaded is missed.
  const loadedAt = new Date().toISOString();
  const [registrations, flagged, clubs, stations, gateModeEnabled, gateArrivals, groups] = await Promise.all([
    listRegistrations(event.id, { statuses: activeRegistrationStatuses, locationId }),
    backgroundFlaggedAttendeeIds(event.id),
    listClubCheckInInfo(event.id, { locationId }),
    listActiveStations(event.id),
    isGateModeEnabled(event.id),
    listGateArrivals(event.id),
    // Attendee groups (#89). Private types (the default; a type may group people for medical or safeguarding reasons) show
    // only to staff who can already open the Attendee groups pages; check-in alone sees only types marked not private.
    // The desk still opens if they cannot be read.
    loadCurrentGroups(event.id, { includePrivate: permissions.includes("MANAGE_REGISTRATION") }).catch((error: unknown) => {
      logError("Attendee groups could not be loaded for check-in", error);
      return new Map<string, { attendeeName: string; groups: CurrentGroup[] }>();
    }),
  ]);
  // #757: the client gets a projection of what the desk renders, never the full
  // registration records (which carry every form answer).
  // Profile photos (#1640): adults who have one show it on their row. This desk holds check-in permission for the event, which
  // is what the photo route checks too. Youth and underage people are never in the map.
  const attendeePeople = await getPrisma().registrationAttendee.findMany({
    where: { eventId: event.id, id: { in: registrations.flatMap((registration) => registration.attendees.map((attendee) => attendee.id)) } },
    select: { id: true, personId: true, attendeeTypeDefinition: { select: { minimumAge: true, maximumAge: true } } },
  });
  // Only an arrival whose attendee type is an adult type can show a photo; an unknown or youth type never does.
  const adultPeople = attendeePeople.filter((row) => row.attendeeTypeDefinition && classifyAttendeeType(row.attendeeTypeDefinition) === "ADULT");
  const photoByPerson = await memberPhotoThumbUrlsByPerson(adultPeople.map((row) => row.personId));
  const photoUrls = new Map(adultPeople.flatMap((row) => (photoByPerson.has(row.personId) ? [[row.id, photoByPerson.get(row.personId)!] as const] : [])));
  const arrivals = projectCheckInArrivals(registrations, { showBalances: event.billingMode !== "DEFERRED_ORGANIZATION_INVOICE", photoUrls, groups });
  return <>
    <CheckInWorkspace locationSlot={<DeskLocationSelect basePath="/check-in" locations={locations} params={{ event: event.id }} selectedId={locationId} />} key={`${event.id}:${locationId ?? "all"}`} locationName={selected ? deskLocationLabel(selected) : undefined} eventName={event.name} eventId={event.id} loadedAt={loadedAt} initialArrivals={arrivals} canCheckIn={permissions.includes("MANAGE_CHECK_IN")} backgroundFlaggedAttendeeIds={[...flagged]} clubs={clubs} />
    <CheckInStationsPanel eventId={event.id} stations={stations} gateModeEnabled={gateModeEnabled} timeZone={event.timezone || "America/Chicago"} />
    {(gateModeEnabled || gateArrivals.total > 0) && (
      <section className="panel">
        <GateArrivalsList arrivals={gateArrivals.arrivals} exportHref={`/api/events/${encodeURIComponent(event.id)}/exports/gate-arrivals`} total={gateArrivals.total} headingLevel={2} />
      </section>
    )}
  </>;
}
