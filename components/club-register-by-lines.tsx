import { locationRegisterByLines } from "@/modules/club-registrations/register-by";
import type { ClubEventSummary } from "@/modules/club-registrations/repository";
import styles from "./club-register-by-lines.module.css";

/**
 * Each location's own register-by date, shown before a club picks a location
 * (display only). Renders nothing when one date covers the whole event.
 */
export function ClubRegisterByLines({ event }: { event: Pick<ClubEventSummary, "registrationClosesOn" | "locationRegisterBy"> }) {
  const lines = locationRegisterByLines(event);
  if (lines.length === 0) return null;
  return (
    <ul className={styles.lines} aria-label="Register by date for each location">
      {lines.map((line) => <li key={line} translate="no">{line}</li>)}
    </ul>
  );
}
