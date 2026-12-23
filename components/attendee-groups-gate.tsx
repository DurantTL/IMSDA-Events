import { AccessRestricted } from "@/components/access-restricted";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";

/** What an attendee groups page shows to someone who may not use it, or while the tool is off for the event (#89). */
export function AttendeeGroupsGate({ reason, eventId, isSystemAdmin }: { reason: "permission" | "off"; eventId: string; isSystemAdmin: boolean }) {
  return (
    <>
      <PageHeader title={staffPageTitles.attendeeGroups} />
      {reason === "permission" ? (
        <AccessRestricted title="Attendee groups are restricted" detail="Grouping attendees needs registration-management access." whoToAsk="your event administrator" />
      ) : (
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">Attendee groups are off for this event. Anything already recorded is kept.</p>
            {isSystemAdmin
              ? <Link className="secondary-button" href={`/more?event=${encodeURIComponent(eventId)}`}>Set up: turn on Attendee groups</Link>
              : <p>Ask a system administrator to turn it on.</p>}
          </div>
        </section>
      )}
    </>
  );
}
