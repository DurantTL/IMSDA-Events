import type { Metadata } from "next";
import { EventSessionsGate } from "@/components/event-sessions-gate";
import { EventSessionsWorkspace } from "@/components/event-sessions-workspace";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { EVENT_SESSIONS_MODULE_KEY } from "@/modules/event-sessions/domain";
import { loadSchedule } from "@/modules/event-sessions/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.sessionSchedule };
export const dynamic = "force-dynamic";

/** Sessions and their times (#207). The staff page: MANAGE_REGISTRATION, checked here and by every route. */
export default async function SessionSchedulePage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const { event: requested } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  if (!permissions.includes("MANAGE_REGISTRATION")) return <EventSessionsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="permission" />;
  if (!(await isModuleEnabled(event.id, EVENT_SESSIONS_MODULE_KEY))) return <EventSessionsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="off" />;
  const state = await loadSchedule(event.id);
  return (
    <>
      <PageHeader description="Seminars, workshops and activities with their times and who is signed up." title={staffPageTitles.sessionSchedule} />
      <EventSessionsWorkspace canConfigure={permissions.includes("CONFIGURE_EVENT")} canSetFees={permissions.includes("MANAGE_FORMS")} eventId={event.id} eventName={event.name} initial={state} key={event.id} />
    </>
  );
}
