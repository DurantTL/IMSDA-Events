import type { Metadata } from "next";
import { AccessRestricted } from "@/components/access-restricted";
import { NavigationLink as Link } from "@/components/navigation-link";
import { OnlineSessionsWorkspace } from "@/components/online-sessions-workspace";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { moduleRequestHref } from "@/modules/event-features/model";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import { ONLINE_MODULE_KEY } from "@/modules/online-sessions/domain";
import { loadStaffOnlineSetup } from "@/modules/online-sessions/repository";

export const metadata: Metadata = { title: staffPageTitles.onlineSessions };
export const dynamic = "force-dynamic";

/**
 * Staff setup for the optional Online sessions module (#86). CONFIGURE_EVENT here and on every route; the module switch only
 * decides whether the tool is shown. The system administrator turns it on; an event administrator can ask for it.
 */
export default async function OnlineSessionsPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <PageHeader title={staffPageTitles.onlineSessions} />
        <AccessRestricted title="Online sessions are restricted" detail="Event administrators set up the online sessions and their links." whoToAsk="your event administrator" />
      </>
    );
  }
  if (!(await isModuleEnabled(event.id, ONLINE_MODULE_KEY))) {
    const eventQuery = `?event=${encodeURIComponent(event.id)}`;
    const systemAdmin = user.globalRole === "SYSTEM_ADMIN";
    return (
      <>
        <PageHeader description="An optional tool for online and hybrid events." title={staffPageTitles.onlineSessions} />
        <section className="page-stack">
          <div className="panel page-stack">
            <p role="status">Online sessions are off for this event, so nothing shows to attendees and nobody can join. Anything saved earlier is kept.</p>
            <p>
              <Link className="secondary-button" href={systemAdmin ? `/more/features${eventQuery}` : moduleRequestHref(eventQuery)}>
                {systemAdmin ? "Turn it on in Event features" : "Request this"}
              </Link>
            </p>
          </div>
        </section>
      </>
    );
  }
  return (
    <>
      <PageHeader description="List this event's online sessions and add their links. Attendees join from their registration page." title={staffPageTitles.onlineSessions} />
      <OnlineSessionsWorkspace eventId={event.id} initial={await loadStaffOnlineSetup(event.id)} />
    </>
  );
}
