"use client";

import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import {
  purgeOtherStationQueues,
  readOtherStationQueuedNames,
  stationUnsyncedNotice,
} from "@/modules/checkin-stations/offline-queue";
import styles from "@/components/check-in-station.module.css";

function deviceStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * People another station on this device saved and never sent. Their names stay until staff dismiss them, and only
 * then is that saved list removed.
 */
export function CheckInStationLeftovers({ stationId }: { stationId: string }) {
  const [names, setNames] = useState<string[]>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => setNames(readOtherStationQueuedNames(deviceStorage(), stationId)), 0);
    return () => window.clearTimeout(timer);
  }, [stationId]);

  if (names.length === 0) return null;
  return (
    <div>
      <p role="status" className={styles.cisDeskNotice}>
        <ShieldAlert aria-hidden="true" size={18} />
        <span>{stationUnsyncedNotice(names.length)} <span translate="no">{names.join(", ")}</span></span>
      </p>
      <p className={styles.cisActions}>
        <button type="button" className={`secondary-button ${styles.large}`} onClick={() => { purgeOtherStationQueues(deviceStorage(), stationId); setNames([]); }}>
          Dismiss
        </button>
      </p>
    </div>
  );
}
