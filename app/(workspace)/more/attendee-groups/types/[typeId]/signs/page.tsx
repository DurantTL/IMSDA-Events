import type { Metadata } from "next";
import { AttendeeGroupsGate } from "@/components/attendee-groups-gate";
import { AttendeeGroupSigns } from "@/components/attendee-group-signs";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { PrintReportButton } from "@/components/print-report-button";
import { staffPageTitles } from "@/components/staff-navigation";
import { ATTENDEE_GROUPS_MODULE_KEY } from "@/modules/attendee-groups/domain";
import { AttendeeGroupError, loadTypeRoster } from "@/modules/attendee-groups/repository";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import styles from "@/components/attendee-groups.module.css";

export const metadata: Metadata = { title: staffPageTitles.attendeeGroups };
export const dynamic = "force-dynamic";

/** One large printable sign for each group of a type (#89). MANAGE_REGISTRATION. No member is named. */
export default async function AttendeeGroupSignsPage({ params, searchParams }: { params: Promise<{ typeId: string }>; searchParams: Promise<{ event?: string }> }) {
  const [{ typeId }, { event: requested }] = await Promise.all([params, searchParams]);
  const { event, permissions, user } = await resolveEventContext(requested);
  const isSystemAdmin = user.globalRole === "SYSTEM_ADMIN";
  if (!permissions.includes("MANAGE_REGISTRATION")) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="permission" />;
  if (!(await isModuleEnabled(event.id, ATTENDEE_GROUPS_MODULE_KEY))) return <AttendeeGroupsGate eventId={event.id} isSystemAdmin={isSystemAdmin} reason="off" />;
  const eventQuery = `event=${encodeURIComponent(event.id)}`;
  const roster = await loadTypeRoster(event.id, typeId).catch((error: unknown) => {
    if (error instanceof AttendeeGroupError && error.code === "NOT_FOUND") return null;
    throw error;
  });
  if (!roster) {
    const href = `/more/attendee-groups?${eventQuery}`;
    return (
      <>
        <PageHeader back={{ href, label: "Attendee groups" }} title={staffPageTitles.attendeeGroups} />
        <EmptyState action={{ label: "Back to Attendee groups", href }} actionClass="secondary-button" canCreate title="That group type no longer exists">It may have been deleted, or belong to another event.</EmptyState>
      </>
    );
  }
  const lists = `/more/attendee-groups/types/${encodeURIComponent(typeId)}?${eventQuery}`;
  return (
    <>
      <div className={styles.noPrint}><PageHeader back={{ href: lists, label: roster.type.name }} title="Group signs" /></div>
      <div className={styles.stack}>
        {roster.groups.length === 0 ? (
          <EmptyState action={{ label: "Back to the lists", href: lists }} actionClass="secondary-button" canCreate title="No groups of this type yet">Add a group, then print its sign.</EmptyState>
        ) : (
          <>
            <div className={`${styles.toolbar} ${styles.noPrint}`}>
              <PrintReportButton label="Print signs" primary />
            </div>
            <p className={`${styles.muted} ${styles.noPrint}`}>One page for each group, with its name, location and leader.</p>
            {roster.type.isPrivate && <p className={`${styles.muted} ${styles.noPrint}`}>This group type is private. Check that these names are all right to post before you put the signs up.</p>}
            <AttendeeGroupSigns eventName={event.name} groups={roster.groups.map(({ group }) => group)} />
          </>
        )}
      </div>
    </>
  );
}
