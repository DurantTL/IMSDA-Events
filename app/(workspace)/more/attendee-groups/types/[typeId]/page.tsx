import { Download, Signpost, Tags } from "lucide-react";
import type { Metadata } from "next";
import { AttendeeGroupsGate } from "@/components/attendee-groups-gate";
import { AttendeeGroupTypeRoster } from "@/components/attendee-group-type-roster";
import { EmptyState } from "@/components/empty-state";
import { ExportLink } from "@/components/export-link";
import { NavigationLink as Link } from "@/components/navigation-link";
import { PageHeader } from "@/components/page-header";
import { PrintReportButton } from "@/components/print-report-button";
import { staffPageTitles } from "@/components/staff-navigation";
import { ATTENDEE_GROUPS_MODULE_KEY } from "@/modules/attendee-groups/domain";
import { AttendeeGroupError, loadTypeRoster } from "@/modules/attendee-groups/repository";
import { loadRosterExtras } from "@/modules/attendee-groups/roster-extras";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import styles from "@/components/attendee-groups.module.css";

export const metadata: Metadata = { title: staffPageTitles.attendeeGroups };
export const dynamic = "force-dynamic";

/** Every group of one type and who is in none, to print or download (#89). MANAGE_REGISTRATION. */
export default async function AttendeeGroupTypePage({ params, searchParams }: { params: Promise<{ typeId: string }>; searchParams: Promise<{ event?: string }> }) {
  const [{ typeId }, { event: requested }] = await Promise.all([params, searchParams]);
  const { event, permissions, user } = await resolveEventContext(requested);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  if (!permissions.includes("MANAGE_REGISTRATION")) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="permission" />;
  if (!(await isModuleEnabled(event.id, ATTENDEE_GROUPS_MODULE_KEY))) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="off" />;
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  const back = { href: `/more/attendee-groups?${eventQuery}&type=${encodeURIComponent(typeId)}`, label: "Attendee groups" };
  const roster = await loadTypeRoster(event.id, typeId).catch((error: unknown) => {
    if (error instanceof AttendeeGroupError && error.code === "NOT_FOUND") return null;
    throw error;
  });
  if (!roster) {
    return (
      <>
        <PageHeader back={back} title={staffPageTitles.attendeeGroups} />
        <EmptyState action={{ label: "Back to Attendee groups", href: back.href }} actionClass="secondary-button" canCreate title="That group type no longer exists">It may have been deleted, or belong to another event.</EmptyState>
      </>
    );
  }
  const extras = await loadRosterExtras(event.id, [...roster.groups.flatMap((row) => row.members), ...roster.unassigned].map((attendee) => attendee.id), { room: true });
  return (
    <>
      <PageHeader back={back} exactName title={roster.type.name} />
      <div className={styles.stack}>
        <div className={`${styles.toolbar} ${styles.noPrint}`}>
          <PrintReportButton label="Print lists" />
          <ExportLink className="secondary-button" href={`/api/events/${encodeURIComponent(event.id)}/attendee-groups/types/${encodeURIComponent(typeId)}/export`}><Download aria-hidden="true" size={15} /> Download CSV</ExportLink>
          {roster.groups.length > 0 && (
            <Link className="secondary-button" href={`/more/attendee-groups/types/${encodeURIComponent(typeId)}/signs?${eventQuery}`}><Signpost aria-hidden="true" size={15} /> Group signs</Link>
          )}
          {permissions.includes("MANAGE_CHECK_IN") && (
            <Link className="secondary-button" href={`/check-in/badges?${eventQuery}&groupType=${encodeURIComponent(typeId)}`}><Tags aria-hidden="true" size={15} /> Name labels</Link>
          )}
        </div>
        <AttendeeGroupTypeRoster eventName={event.name} extras={extras} roster={roster} />
      </div>
    </>
  );
}
