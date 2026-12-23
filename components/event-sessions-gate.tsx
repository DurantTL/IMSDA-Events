import { AccessRestricted } from "@/components/access-restricted";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";

/** What the session schedule page shows to someone who may not use it, or while the tool is off for the event (#207). */
export function EventSessionsGate({ reason, eventId, isSystemAdmin }: { reason: "permission" | "off"; eventId: string; isSystemAdmin: boolean }) {
  return (
    <>
      <PageHeader title={staffPageTitles.sessionSchedule} />
      {reason === "permission" ? (
        <AccessRestricted title="The session schedule is restricted" detail="Setting up sessions needs registration-management access." whoToAsk="your event administrator" />
      ) : (
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">The session schedule is off for this event. Anything already recorded is kept.</p>
            {isSystemAdmin
              ? <Link className="secondary-button" href={`/more?event=${encodeURIComponent(eventId)}`}>Set up: turn on Session schedule</Link>
              : <p>Ask a system administrator to turn it on.</p>}
          </div>
        </section>
      )}
    </>
  );
}
