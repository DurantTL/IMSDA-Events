import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { NetworkingAdmin } from "@/components/networking-admin";
import styles from "@/components/networking.module.css";
import { PageHeader } from "@/components/page-header";
import { staffPageTitles } from "@/components/staff-navigation";
import { NETWORKING_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import { NETWORKING_MODULE_KEY } from "@/modules/networking/domain";
import { loadStaffNetworking } from "@/modules/networking/staff-repository";

export const metadata: Metadata = { title: staffPageTitles.networking };
export const dynamic = "force-dynamic";

/** Staff side of networking (#87): event administrators and system administrators (CONFIGURE_EVENT). */
export default async function NetworkingStaffPage({ searchParams }: { searchParams: Promise<{ event?: string }> }) {
  const query = await searchParams;
  const { event, permissions, user } = await resolveEventContext(query.event);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <PageHeader title={staffPageTitles.networking} />
        <AccessRestricted title="Networking is restricted" detail="Event administrators set meeting spots and handle reports." whoToAsk="your event administrator" />
      </>
    );
  }
  const enabled = await isModuleEnabled(event.id, NETWORKING_MODULE_KEY);
  const { spots, reports, counts, canRemove } = await loadStaffNetworking(event.id);
  if (!enabled) {
    return (
      <div className={styles.stack}>
        <PageHeader title={staffPageTitles.networking} />
        <section className="panel">
          <p role="status">Attendee networking is off for this event.</p>
          {user.globalRole === "SYSTEM_ADMIN"
            ? <p><Link className="secondary-button" href={`/more/features?event=${encodeURIComponent(event.id)}`}>Set up</Link></p>
            : <p>Ask a system administrator to turn on Attendee networking for this event.</p>}
        </section>
        {reports.length > 0 && <NetworkingAdmin canRemove={canRemove} eventId={event.id} reports={reports} />}
      </div>
    );
  }
  return (
    <div className={styles.stack}>
      <PageHeader description="Meeting spots and reports for attendee networking. Who meets whom is not listed." title={staffPageTitles.networking} />
      <section className="panel">
        <h2>Counts</h2>
        <p>{NETWORKING_RETENTION_TEXT} The counts drop with them.</p>
        <dl className={styles.counts}>
          <div><dt>Profiles</dt><dd>{counts.profiles}</dd></div>
          <div><dt>Meeting requests</dt><dd>{counts.requests}</dd></div>
          <div><dt>Accepted meetings</dt><dd>{counts.accepted}</dd></div>
        </dl>
      </section>
      <NetworkingAdmin canRemove={canRemove} eventId={event.id} reports={reports} spots={spots} />
    </div>
  );
}
