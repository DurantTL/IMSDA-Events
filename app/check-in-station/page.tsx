import type { Metadata } from "next";
import Link from "next/link";
import { CheckInStationScreen } from "@/components/check-in-station";
import { CheckInStationLeftovers } from "@/components/check-in-station-leftovers";
import { STATION_INACTIVE_MESSAGE } from "@/modules/checkin-stations/domain";
import { isGateModeEnabled } from "@/modules/checkin-stations/gate-service";
import { resolveStation } from "@/modules/checkin-stations/repository";
import { EVENT_ARCHIVED_STATION_MESSAGE } from "@/modules/events/archived-read-only";
import styles from "@/components/check-in-station.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Check-in station",
  robots: { index: false, follow: false, nocache: true },
};

/**
 * The staff-run check-in station (#892). It lives outside the staff workspace on purpose: it never reads the staff
 * session and never redirects to sign-in. A device is only a station while its own cookie names an active one.
 */
export default async function CheckInStationPage() {
  const station = await resolveStation();
  if (!station) {
    return (
      <main className={styles.cisShell}>
        <section className={`${styles.cisCard} ${styles.cisSimple}`}>
          <h1>Check-in station</h1>
          <p>{STATION_INACTIVE_MESSAGE}</p>
          {/* No station is active here, so every saved list on this device is one that can no longer send. */}
          <CheckInStationLeftovers stationId="" />
          <p className={styles.cisActions}>
            <Link href="/check-in" className={`secondary-button ${styles.large}`}>Go to Check-in</Link>
          </p>
        </section>
      </main>
    );
  }
  const gateModeEnabled = await isGateModeEnabled(station.station.eventId);
  return (
    <CheckInStationScreen
      stationId={station.station.id}
      eventId={station.station.eventId}
      eventName={station.eventName}
      stationLabel={station.station.label}
      canRecordPayments={station.capabilities.canRecordPayments}
      gateModeEnabled={gateModeEnabled}
      readOnlyNotice={station.eventReadOnly ? EVENT_ARCHIVED_STATION_MESSAGE : undefined}
    />
  );
}
