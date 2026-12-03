import type { Metadata } from "next";
import Link from "next/link";
import { CheckCircle2, Circle, PackageOpen, ShieldCheck } from "lucide-react";
import { AccessRestricted } from "@/components/access-restricted";
import { cardCell } from "@/components/table-card-labels";
import { PrintReportButton } from "@/components/print-report-button";
import { resolveEventContext } from "@/modules/events/selection";
import { getEventPackets } from "@/modules/reporting/event-packets-repository";
import { staffPageTitles } from "@/components/staff-navigation";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { formatPersonName } from "@/lib/person-name";
import { NotAvailableForEvent } from "@/components/not-available-for-event";
import { EmptyState, NoMatchesState } from "@/components/empty-state";
import { loadBranding } from "@/modules/system-admin/branding";

export const metadata: Metadata = {
  title: staffPageTitles.groupedPackets,
  robots: { index: false, follow: false, nocache: true },
};

function dateRange(startsAt: string, endsAt: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).formatRange(new Date(startsAt), new Date(endsAt));
}

function paragraphs(body: string) {
  return body.split(/\n\s*\n/).map((entry) => entry.trim()).filter(Boolean);
}

export default async function EventPacketsPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string; group?: string }>;
}) {
  const query = await searchParams;
  const { event, permissions } = await resolveEventContext(query.event);
  if (!permissions.includes("VIEW_REPORTS")) {
    return <AccessRestricted title="Event packets are restricted" detail="This page needs report access." whoToAsk="your event administrator" />;
  }
  const branding = await loadBranding();
  const packets = await getEventPackets(event.id);
  if (!packets) {
    return <NotAvailableForEvent reason="The selected event could not be loaded." />;
  }
  const selectedGroups = query.group
    ? packets.groups.filter((group) => group.id === query.group)
    : packets.groups;
  const sections = packets.config.sections;
  const eventQuery = `event=${encodeURIComponent(event.id)}`;

  return (
    <section className="page-stack event-packet-workspace">
      <div className="page-intro event-packet-intro">
        <div>
          <p className="eyebrow">Event-day preparation</p>
          <h2 className="duplicate-page-title">{staffPageTitles.groupedPackets}</h2>
          <p>Print a cover and one operational packet per church, club, household, or registration group.</p>
        </div>
        <div className="intro-actions">
          <Link className="secondary-button" href={`/more/reports/printouts?${eventQuery}`}>Back to Printouts</Link>
          <PrintReportButton label={query.group ? "Print this packet" : "Print all packets"} />
        </div>
      </div>

      <div className="report-safety-note">
        <ShieldCheck aria-hidden="true" size={19} />
        <p><strong>Operational information only.</strong> Medical, allergy, accessibility, dietary free text, and other sensitive answers are excluded from every packet.</p>
      </div>

      <nav className="event-packet-selector" aria-label="Choose event packet">
        <Link className={!query.group ? "active" : ""} href={`/more/reports/packets?${eventQuery}`}>All groups</Link>
        {packets.groups.map((group) => (
          <Link className={query.group === group.id ? "active" : ""} href={`/more/reports/packets?${eventQuery}&group=${encodeURIComponent(group.id)}`} key={group.id}>
            {group.label}
          </Link>
        ))}
      </nav>

      {!query.group && (
        <article className="event-packet-sheet event-packet-cover">
          <header>
            <PackageOpen size={34} aria-hidden="true" />
            <div><p>{branding.productName}</p><h1>{packets.event.name}</h1></div>
          </header>
          <dl>
            <div><dt>Dates</dt><dd>{dateRange(packets.event.startsAt, packets.event.endsAt, packets.event.timezone)}</dd></div>
            <div><dt>Location</dt><dd>{packets.event.location ?? "See event team"}</dd></div>
            <div><dt>Groups</dt><dd>{packets.groups.length}</dd></div>
            <div><dt>Expected attendees</dt><dd>{packets.summary.attendees}</dd></div>
          </dl>
          {sections.coverNotes && packets.event.contentSections.filter((section) => section.kind === "RICH_TEXT").map((section) => (
            <section key={section.id}><h2>{section.title}</h2>{paragraphs(section.body).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</section>
          ))}
          <footer>{packets.event.supportContact ?? "Contact the registration desk for assistance."}</footer>
        </article>
      )}

      {selectedGroups.map((group) => (
        <article className="event-packet-sheet event-group-packet" key={group.id}>
          <header>
            <div><p>{packets.event.name}</p><h1>{group.label}</h1><small>{group.fieldLabel ? `Grouped by ${group.fieldLabel}` : "Individual / ungrouped registrations"}</small></div>
            <strong>{group.attendees.length} {group.attendees.length === 1 ? "attendee" : "attendees"}</strong>
          </header>

          {sections.registrationContacts && <section className="card-box">
            <h2>Registration contacts</h2>
            <table className="table-cards" role="table">
              <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Confirmation</th><th role="columnheader" scope="col">Contact</th><th role="columnheader" scope="col">Email / phone</th><th role="columnheader" scope="col">Arrival</th></tr></thead>
              <tbody role="rowgroup">{group.registrations.map((registration) => (
                <tr key={registration.id} role="row">
                  <th role="rowheader" scope="row">{registration.confirmationCode}</th>
                  <td {...cardCell("Contact")}>{registration.accountHolderName}</td>
                  <td {...cardCell("Email / phone")}>{registration.email}<br />{registration.phone}</td>
                  <td {...cardCell("Arrival")}>{registration.checkedInCount}/{registration.attendeeCount}</td>
                </tr>
              ))}</tbody>
            </table>
          </section>}

          {sections.attendeeChecklist && <section className="card-box">
            <h2>Attendee checklist</h2>
            <table className="table-cards table-cards-compact" role="table">
              <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Arrived</th><th role="columnheader" scope="col">Attendee</th><th role="columnheader" scope="col">Type</th>{sections.shirtSize && <th role="columnheader" scope="col">Shirt</th>}{sections.assignedSessions && <th role="columnheader" scope="col">Assigned sessions</th>}</tr></thead>
              <tbody role="rowgroup">{group.attendees.map((attendee) => (
                <tr key={attendee.id} role="row">
                  <td {...cardCell("Arrived")}>{attendee.checkedIn ? <CheckCircle2 size={16} aria-label="Checked in" /> : <Circle size={16} aria-label="Not checked in" />}</td>
                  <th role="rowheader" scope="row"><strong>{formatPersonName(attendee, "sorted")}</strong><br /><small>{attendee.confirmationCode}</small></th>
                  <td {...cardCell("Type")}>{attendee.attendeeType}</td>
                  {sections.shirtSize && <td {...cardCell("Shirt")}>{attendee.shirtSize ?? "Needed"}</td>}
                  {sections.assignedSessions && <td {...cardCell("Assigned sessions")}>{attendee.assignments.length > 0
                    ? attendee.assignments.map((assignment) => <span className="packet-assignment" key={assignment.label}>{assignment.label}: <strong>{assignment.option}</strong></span>)
                    : "Not assigned"}</td>}
                </tr>
              ))}</tbody>
            </table>
          </section>}

          {sections.planningTotals && (group.mealCounts.length > 0 || group.housingCounts.length > 0) && (
            <section className="event-packet-counts">
              <h2>Group planning totals</h2>
              <div>
                {group.mealCounts.map((field) => <article key={field.label}><h3>{field.label}</h3><p>{field.values.join(" · ")}</p></article>)}
                {group.housingCounts.map((field) => <article key={field.label}><h3>{field.label}</h3><p>{field.values.join(" · ")}</p></article>)}
              </div>
            </section>
          )}

          <footer>Printed {formatInConferenceTime(new Date(), { dateStyle: "medium", timeStyle: "short" })} · Protect this operational packet and shred it after use.</footer>
        </article>
      ))}

      {selectedGroups.length === 0 && (query.group && packets.groups.length > 0
        ? <NoMatchesState clear={{ href: `/more/reports/packets?${eventQuery}` }} headingLevel={3} icon={<PackageOpen size={26} aria-hidden="true" />} known={`This event has ${packets.groups.length} ${packets.groups.length === 1 ? "packet" : "packets"}.`} noun="packets" />
        : <EmptyState className="empty-state panel" headingLevel={3} hint="Packets appear here once active attendees register." icon={<PackageOpen size={26} aria-hidden="true" />} title="No packets yet">There are no active attendees to build a packet for.</EmptyState>)}
    </section>
  );
}
