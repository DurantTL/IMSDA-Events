"use client";

import { ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  readOtherStationQueues,
  removeShownStationQueues,
  stationLeftoverCountNotice,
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
 * People another station on this device saved and never sent. A running station shows their names until staff
 * dismiss them, and only then are those saved lists removed. With no active station (`stationId` null) only the
 * count shows and nothing can be dismissed.
 */
export function CheckInStationLeftovers({ stationId }: { stationId: string | null }) {
  const [waiting, setWaiting] = useState<ReturnType<typeof readOtherStationQueues>>({ names: [], lists: [] });
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setWaiting(readOtherStationQueues(deviceStorage(), stationId ?? "")), 0);
    return () => window.clearTimeout(timer);
  }, [stationId]);

  const count = waiting.names.length;
  if (count === 0) return null;

  function dismiss(ownId: string) {
    removeShownStationQueues(deviceStorage(), ownId, waiting.lists);
    // Anything that changed since it was shown is still saved, so it shows again.
    setWaiting(readOtherStationQueues(deviceStorage(), ownId));
    setConfirming(false);
  }

  return (
    <div>
      <p role="status" className={styles.cisDeskNotice}>
        <ShieldAlert aria-hidden="true" size={18} />
        {stationId === null
          ? <span>{stationLeftoverCountNotice(count)}</span>
          : <span>{stationUnsyncedNotice(count)} <span translate="no">{waiting.names.join(", ")}</span></span>}
      </p>
      {stationId !== null && (
        <>
          <p className={styles.cisActions}>
            <button type="button" className={`secondary-button ${styles.large}`} onClick={() => setConfirming(true)}>
              Dismiss
            </button>
          </p>
          <ConfirmDialog
            cancelLabel="Keep names"
            confirmLabel="Dismiss names"
            destructive
            onCancel={() => setConfirming(false)}
            onConfirm={() => dismiss(stationId)}
            open={confirming}
            title="Dismiss these names?"
          >
            <p>They are removed from this device. Make sure the check-in desk has them.</p>
          </ConfirmDialog>
        </>
      )}
    </div>
  );
}
