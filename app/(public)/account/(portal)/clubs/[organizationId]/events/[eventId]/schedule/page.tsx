import { clubMayUseEvent } from "@/modules/club-registrations/event-gate";
import { notFound } from "next/navigation";
import { ExportLink } from "@/components/export-link";
import type { Metadata } from "next";
import { ClubSetupHelp } from "@/components/role-setup-help";
import { Download } from "lucide-react";
import { BackLink } from "@/components/back-link";
import { PrintReportButton } from "@/components/print-report-button";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { buildClubSchedule, rosterGroupLabels, rosterGroupOf } from "@/modules/honors/roster-domain";
import { getHonorRosterData } from "@/modules/honors/roster-repository";
import { clubAccessClosed } from "@/components/club-access-closed";

export const metadata: Metadata = { title: "Club class schedule" };
export const dynamic = "force-dynamic";

/** A director's printable schedule: who is in which class, each session (#360). */
export default async function ClubSchedulePage({
  params,
}: {
  params: Promise<{ organizationId: string; eventId: string }>;
}) {
  const { organizationId, eventId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  // The club layout shows the sign-in and authenticator steps.
  if (access.state !== "OPEN") return clubAccessClosed(access);

  // A visiting guest club (#835) may use only its own event.
  if (!(await clubMayUseEvent(organizationId, eventId))) notFound();
  const back = `/account/clubs/${organizationId}/events/${eventId}`;
  // Only this club's people are loaded; dietary answers are never read here.
  const data = await getHonorRosterData(eventId, { includeDietary: false, organizationId });
  const registered = data?.clubs.some((club) => club.id === organizationId);
  if (!data || !registered) {
    return (
      <section className="public-manage-card">
        <BackLink href={back}>Back to {data ? data.event.name : "the event"}</BackLink>
        <p className="public-manage-empty">Your club isn&apos;t registered for this event, so there&apos;s no schedule yet.</p>
        <ClubSetupHelp base={`/account/clubs/${organizationId}`} context="the schedule" id="event-no-schedule" />
      </section>
    );
  }
  const schedule = buildClubSchedule(organizationId, data.sessions, data.offerings, data.enrollments, data.attendees, data.locations);

  return (
    <section className="public-manage-card club-schedule">
      <div className="club-schedule-actions">
        <BackLink href={back}>Back to {data.event.name}</BackLink>
        <div>
          <ExportLink className="secondary-button" href={`/api/attendee/clubs/${encodeURIComponent(organizationId)}/events/${encodeURIComponent(eventId)}/schedule`}>
            <Download aria-hidden="true" size={15} /> Download CSV
          </ExportLink>
          <PrintReportButton label="Print" />
        </div>
      </div>
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">Class schedule</p>
        <h2>{data.event.name}</h2>
        {schedule.siteName && <p><strong>Site:</strong> <span translate="no">{schedule.siteName}</span></p>}
      </div>
      <p className="field-help">Ages are on the first day of the event. Anyone without a class in a session shows a dash.</p>
      {schedule.people.length === 0 ? (
        <><p className="public-manage-empty">No one is on your club&apos;s registration.</p><ClubSetupHelp base={`/account/clubs/${organizationId}`} context="the registration" id="event-roster-empty" /></>
      ) : (
        <div className="report-table-wrap">
          <table className="report-table club-schedule-table">
            <caption className="sr-only">Classes for each person</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Age at event</th>
                {schedule.sessions.map((session) => <th key={session.id} scope="col">{session.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {schedule.people.map((row) => (
                <tr key={row.person.id}>
                  <th scope="row">
                    <span translate="no">{row.person.lastName}, {row.person.firstName}</span>
                    <small>{rosterGroupLabels[rosterGroupOf(row.person.attendeeType)]}</small>
                  </th>
                  <td data-label="Age at event">{row.person.ageOnEventDate ?? "—"}</td>
                  {schedule.sessions.map((session) => {
                    const offering = row.bySession[session.id];
                    return (
                      <td data-label={session.name} key={session.id}>
                        {offering ? <><span translate="no">{offering.honorName}</span>{offering.location ? <small>{offering.location}</small> : null}</> : "—"}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
