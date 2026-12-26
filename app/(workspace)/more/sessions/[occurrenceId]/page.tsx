import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { EventSessionRoster } from "@/components/event-session-roster";
import { EventSessionsGate } from "@/components/event-sessions-gate";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { EVENT_SESSIONS_MODULE_KEY } from "@/modules/event-sessions/domain";
import { EventSessionError } from "@/modules/event-sessions/repository";
import { loadRoster } from "@/modules/event-sessions/signups";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: "Session sign-ups" };
export const dynamic = "force-dynamic";

/** Who is signed up for one session time (#207). Same gate as the schedule. */
export default async function SessionRosterPage({ params, searchParams }: { params: Promise<{ occurrenceId: string }>; searchParams: Promise<{ event?: string }> }) {
  const [{ occurrenceId }, { event: requested }] = await Promise.all([params, searchParams]);
  const { event, permissions, user } = await resolveEventContext(requested);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  if (!permissions.includes("MANAGE_REGISTRATION")) return <EventSessionsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="permission" />;
  if (!(await isModuleEnabled(event.id, EVENT_SESSIONS_MODULE_KEY))) return <EventSessionsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="off" />;
  const roster = await loadRoster(event.id, occurrenceId).catch((error: unknown) => {
    if (error instanceof EventSessionError && error.code === "NOT_FOUND") notFound();
    throw error;
  });
  return (
    <>
      <PageHeader back={{ href: `/more/sessions?event=${encodeURIComponent(event.id)}`, label: staffPageTitles.sessionSchedule }} description="Who is signed up for this session time." title="Session sign-ups" />
      <EventSessionRoster eventId={event.id} eventName={event.name} initial={roster} key={`${event.id}-${occurrenceId}`} />
    </>
  );
}
