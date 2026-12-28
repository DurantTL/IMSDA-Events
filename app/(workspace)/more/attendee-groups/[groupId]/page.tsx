import type { Metadata } from "next";
import { AttendeeGroupRoster } from "@/components/attendee-group-roster";
import { AttendeeGroupsGate } from "@/components/attendee-groups-gate";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { ATTENDEE_GROUPS_MODULE_KEY } from "@/modules/attendee-groups/domain";
import { AttendeeGroupError, loadRoster } from "@/modules/attendee-groups/repository";
import { loadRosterExtras } from "@/modules/attendee-groups/roster-extras";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";

export const metadata: Metadata = { title: staffPageTitles.attendeeGroups };
export const dynamic = "force-dynamic";

/** One group's printable list, with moving, removing and the membership history (#89). MANAGE_REGISTRATION. */
export default async function AttendeeGroupPage({ params, searchParams }: { params: Promise<{ groupId: string }>; searchParams: Promise<{ event?: string }> }) {
  const [{ groupId }, { event: requested }] = await Promise.all([params, searchParams]);
  const { event, permissions, user } = await resolveEventContext(requested);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  if (!permissions.includes("MANAGE_REGISTRATION")) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="permission" />;
  if (!(await isModuleEnabled(event.id, ATTENDEE_GROUPS_MODULE_KEY))) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="off" />;
  const back = { href: `/more/attendee-groups?event=${encodeURIComponent(event.id)}`, label: "Attendee groups" };
  const roster = await loadRoster(event.id, groupId, (ids) => loadRosterExtras(event.id, ids, { room: true })).catch((error: unknown) => {
    if (error instanceof AttendeeGroupError && error.code === "NOT_FOUND") return null;
    throw error;
  });
  if (!roster) {
    return (
      <>
        <PageHeader back={back} title={staffPageTitles.attendeeGroups} />
        <EmptyState action={{ label: "Back to Attendee groups", href: back.href }} actionClass="secondary-button" canCreate title="That group no longer exists">It may have been deleted, or belong to another event.</EmptyState>
      </>
    );
  }
  return (
    <>
      <PageHeader back={back} exactName title={roster.group.name} />
      <AttendeeGroupRoster canEmail={permissions.includes("MANAGE_COMMUNICATIONS")} canPrintLabels={permissions.includes("MANAGE_CHECK_IN")} eventId={event.id} eventName={event.name} initial={roster} key={groupId} />
    </>
  );
}
