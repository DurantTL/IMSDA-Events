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
 * count shows and nothing can be dismissed. `onCleared` runs after a dismissal leaves no names, so the screen can
 * take the focus that the removed button had.
 */
export function CheckInStationLeftovers({ stationId, onCleared }: { stationId: string | null; onCleared?: () => void }) {
  const [waiting, setWaiting] = useState<ReturnType<typeof readOtherStationQueues>>({ names: [], lists: [] });
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setWaiting(readOtherStationQueues(deviceStorage(), stationId ?? "")), 0);
    return () => window.clearTimeout(timer);
  }, [stationId]);

  const count = waiting.names.length;
  const [cleared, setCleared] = useState(false);
  // After the commit that closed the dialog, so its own focus return cannot undo this.
  useEffect(() => {
    if (cleared) onCleared?.();
  }, [cleared, onCleared]);
  if (count === 0) return null;

  function dismiss(ownId: string) {
    removeShownStationQueues(deviceStorage(), ownId, waiting.lists);
    // Anything that changed since it was shown is still saved, so it shows again.
    const left = readOtherStationQueues(deviceStorage(), ownId);
    setWaiting(left);
    setConfirming(false);
    if (left.names.length === 0) setCleared(true);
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
