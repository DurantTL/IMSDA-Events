import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import styles from "@/components/two-step-banner.module.css";
import { twoStepPathFor } from "@/modules/attendee-accounts/return-destination";

/** Shown on account pages until a leader has set up two-step sign-in: their club pages stay closed without it (#1410). */
export function TwoStepBanner({ clubName, hasClubs }: { clubName: string | null; hasClubs: boolean }) {
  const opens = clubName ? <span translate="no">{clubName}</span> : hasClubs ? "your clubs" : "the pages for your role";
  return (
    <aside className={styles.banner} aria-label="Two-step sign-in">
      <ShieldAlert size={20} aria-hidden="true" />
      <p>
        <strong>One step left.</strong> Set up two-step sign-in to open {opens}. It takes about two minutes.
      </p>
      <Link className="secondary-button" href={twoStepPathFor("/account")}>Set up two-step sign-in</Link>
    </aside>
  );
}
