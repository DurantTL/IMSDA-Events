import { Printer } from "lucide-react";
import Link from "next/link";
import styles from "@/components/name-label-link.module.css";

/**
 * "Print name label" for one person (#894). It opens the label page in a new
 * tab, so the check-in desk keeps its place. Opening or printing the label
 * checks no one in and records nothing, so a cancelled or failed print is
 * simply printed again.
 */
export function NameLabelLink({
  eventId,
  attendeeId,
  name,
}: {
  eventId: string;
  attendeeId: string;
  name: string;
}) {
  return (
    <Link
      aria-label={`Print name label for ${name} (opens in a new tab)`}
      className={styles.link}
      href={`/check-in/name-label?event=${encodeURIComponent(eventId)}&attendee=${encodeURIComponent(attendeeId)}`}
      rel="noopener noreferrer"
      target="_blank"
    >
      <Printer aria-hidden="true" size={16} />
      Print name label
    </Link>
  );
}
