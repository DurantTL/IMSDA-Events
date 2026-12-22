"use client";

import { useId, useState } from "react";
import styles from "@/components/lodging-campus-map.module.css";
import { PinPreview } from "@/components/lodging-map-glance";
import type { UnitCard } from "@/modules/lodging/assignment-view";
import { buildingStatusMarks, type BuildingMapStatus } from "@/modules/lodging/map-model";
import type { MapPoint } from "@/modules/lodging/map-layout";

/**
 * A building's pin on a campus picture (#779). Hovering or focusing it shows its rooms at a glance; the card stays while
 * the pointer is over it and Escape closes it. It opens away from the nearest edges so it stays inside the picture.
 */
export function MapPin({ name, status, label, point, pressed, found, units, onClick }: {
  name: string;
  status: BuildingMapStatus;
  label: string;
  point: MapPoint;
  pressed: boolean;
  /** The guest that was searched for is in this building. */
  found: boolean;
  units: ReadonlyArray<Pick<UnitCard, "status">>;
  onClick: () => void;
}) {
  const [preview, setPreview] = useState(false);
  const id = useId();
  return (
    <div
      className={styles.pinSpot}
      style={{ left: `${point.x}%`, top: `${point.y}%` }}
      data-preview={preview}
      data-side={point.x > 62 ? "left" : point.x < 38 ? "right" : "middle"}
      data-drop={point.y < 45 ? "down" : "up"}
      onMouseEnter={() => setPreview(true)}
      onMouseLeave={() => setPreview(false)}
      onKeyDown={(event) => { if (event.key === "Escape") setPreview(false); }}
    >
      <button
        type="button"
        className={styles.pin}
        data-status={status}
        data-found={found || undefined}
        aria-pressed={pressed}
        aria-label={label}
        aria-describedby={preview ? id : undefined}
        onFocus={() => setPreview(true)}
        onBlur={() => setPreview(false)}
        onClick={() => { setPreview(false); onClick(); }}
      >
        <span className={styles.pinName}>{name}</span>
        <span className={styles.pinMark}>{buildingStatusMarks[status]}</span>
      </button>
      {preview ? <div className={styles.previewSlot}><PinPreview id={id} name={name} units={units} /></div> : null}
    </div>
  );
}
