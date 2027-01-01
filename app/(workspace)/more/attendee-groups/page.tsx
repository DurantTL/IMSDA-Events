import type { Metadata } from "next";
import { AttendeeGroupsGate } from "@/components/attendee-groups-gate";
import { AttendeeGroupsWorkspace } from "@/components/attendee-groups-workspace";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { ATTENDEE_GROUPS_MODULE_KEY } from "@/modules/attendee-groups/domain";
import { loadGroupsState } from "@/modules/attendee-groups/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.attendeeGroups };
export const dynamic = "force-dynamic";

/** Group types, groups and who is not yet in one (#89 slice 1). Staff only: MANAGE_REGISTRATION, checked here and by every route. */
export default async function AttendeeGroupsPage({ searchParams }: { searchParams: Promise<{ event?: string; type?: string; q?: string }> }) {
  const { event: requested, type, q } = await searchParams;
  const { event, permissions, user } = await resolveEventContext(requested);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  if (!permissions.includes("MANAGE_REGISTRATION")) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="permission" />;
  if (!(await isModuleEnabled(event.id, ATTENDEE_GROUPS_MODULE_KEY))) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="off" />;
  const state = await loadGroupsState(event.id);
  return (
    <>
      <PageHeader description="Put registered attendees into teams, buses, crews and other groups. Private group types are seen only by staff." title={staffPageTitles.attendeeGroups} />
      <AttendeeGroupsWorkspace canConfigure={permissions.includes("CONFIGURE_EVENT")} eventId={event.id} initial={state} initialQuery={typeof q === "string" ? q : ""} initialType={typeof type === "string" ? type : ""} key={event.id} />
    </>
  );
}
