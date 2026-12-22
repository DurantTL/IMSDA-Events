import type { Metadata } from "next";
import Link from "next/link";
import { AccessRestricted } from "@/components/access-restricted";
import { ExhibitorsAdmin } from "@/components/exhibitors-admin";
import styles from "@/components/exhibitor-leads.module.css";
import { PageHeader } from "@/components/page-header";
import { PrintReportButton } from "@/components/print-report-button";
import { staffPageTitles } from "@/components/staff-navigation";
import { getServerEnv } from "@/lib/env";
import { SHARED_CARD_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { renderBoothQrSvg } from "@/modules/checkin/pass-qr-image";
import { isModuleEnabled } from "@/modules/event-modules/service";
import { resolveEventContext } from "@/modules/events/selection";
import { EXHIBITOR_MODULE_KEY } from "@/modules/exhibitor-leads/domain";
import { listStaffExhibitors } from "@/modules/exhibitor-leads/staff-repository";

export const metadata: Metadata = { title: staffPageTitles.exhibitors };
export const dynamic = "force-dynamic";

/**
 * Staff setup for exhibitor lead capture (#87): event administrators and system administrators (CONFIGURE_EVENT) add
 * exhibitors and print booth signs, and see only how many people shared, never who.
 */
export default async function ExhibitorsPage({ searchParams }: { searchParams: Promise<{ event?: string; sign?: string }> }) {
  const query = await searchParams;
  const { event, permissions, user } = await resolveEventContext(query.event);
  if (!permissions.includes("CONFIGURE_EVENT")) {
    return (
      <>
        <PageHeader title={staffPageTitles.exhibitors} />
        <AccessRestricted title="Exhibitors are restricted" detail="Event administrators set up exhibitors and their booth signs." whoToAsk="your event administrator" />
      </>
    );
  }
  if (!await isModuleEnabled(event.id, EXHIBITOR_MODULE_KEY)) {
    return (
      <>
        <PageHeader title={staffPageTitles.exhibitors} />
        <section className="panel">
          <p role="status">Exhibitor lead capture is off for this event.</p>
          {user.globalRole === "SYSTEM_ADMIN"
            ? <p><Link className="secondary-button" href={`/more/features?event=${encodeURIComponent(event.id)}`}>Set up</Link></p>
            : <p>Ask a system administrator to turn on Exhibitor lead capture for this event.</p>}
        </section>
      </>
    );
  }
  const exhibitors = await listStaffExhibitors(event.id);
  const eventQuery = query.event ? `?event=${encodeURIComponent(query.event)}` : "";
  const sign = query.sign ? exhibitors.find((exhibitor) => exhibitor.id === query.sign) : undefined;
  if (sign) {
    const address = new URL(`/account/booth/${sign.boothToken}`, getServerEnv().APP_BASE_URL).toString();
    const svg = await renderBoothQrSvg(address);
    return (
      <>
        <div className={styles.noPrint}>
          <PageHeader title={staffPageTitles.exhibitors} />
          <div className={styles.signActions}>
            <PrintReportButton label="Print booth sign" primary />
            <Link className="secondary-button" href={`/more/exhibitors${eventQuery}`}>Back to exhibitors</Link>
          </div>
          {(!sign.isActive || !sign.linkActive) && <p role="status">This link is off, so the sign won&apos;t work until you turn it back on.</p>}
        </div>
        <section className={`panel ${styles.sign}`}>
          <h2 translate="no">{sign.name}</h2>
          <p>Scan to share your contact card with us. You choose what to share. Adults only.</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- an inline data image, nothing to optimize */}
          <img alt={`QR code for the ${sign.name} booth link`} className={styles.qr} src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`} />
          <p className={styles.address} translate="no">{address}</p>
        </section>
      </>
    );
  }
  return (
    <>
      <PageHeader description={`Booth signs for exhibitors. Attendees choose to share their contact card; nobody scans them. ${SHARED_CARD_RETENTION_TEXT}`} title={staffPageTitles.exhibitors} />
      <ExhibitorsAdmin
        eventId={event.id}
        eventQuery={eventQuery}
        exhibitors={exhibitors.map((exhibitor) => ({
          id: exhibitor.id, name: exhibitor.name, isActive: exhibitor.isActive, linkActive: exhibitor.linkActive,
          contactEmails: exhibitor.contactEmails, shareCount: exhibitor.shareCount,
        }))}
      />
    </>
  );
}
