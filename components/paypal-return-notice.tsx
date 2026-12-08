"use client";

import { useSearchParams } from "next/navigation";
import styles from "@/components/paypal-return-notice.module.css";

const NOTES: Record<string, string> = {
  declined: "PayPal was not connected: the permission was not given. Nothing was changed. Your club's director can try Connect PayPal again from the club's Card payments page.",
  expired: "That PayPal sign-up link has expired or was already used. Start again from the Connect PayPal button on your club's Card payments page.",
};

/** What happened when PayPal sent a church back to the account page without a sign-up to match (#2102). Shows nothing otherwise. */
export function PayPalReturnNotice() {
  const word = useSearchParams().get("paypal");
  const note = word && Object.hasOwn(NOTES, word) ? NOTES[word] : null;
  return note ? <div className={styles.wrap}><p className="inline-notice error" role="status">{note}</p></div> : null;
}
