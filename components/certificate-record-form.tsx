"use client";

import { useEffect, useState } from "react";
import { Printer } from "lucide-react";
import styles from "@/components/club-certificates.module.css";

/**
 * "These N certificates are not recorded yet" with the one button that records them (#2052). A plain form that posts the
 * same picks (and the layout and logo) to the route that records them, so it works the same with or without scripts.
 * Opening or refreshing the print page records nothing; only this button does.
 */
export function CertificateRecordForm({ action, fields, notRecorded, recorded }: { action: string; fields: readonly (readonly [string, string])[]; notRecorded: number; recorded: number }) {
  const [recording, setRecording] = useState(false);
  // Coming back to this page from the browser cache must not leave the button stuck on "Recording…".
  useEffect(() => {
    const reset = () => setRecording(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const lead = notRecorded === 1 ? "This certificate is not recorded yet." : `These ${notRecorded} certificates are not recorded yet.`;
  const rest = recorded > 0 ? ` ${recorded === 1 ? "The other one already has" : `The other ${recorded} already have`} a number.` : "";
  const tail = notRecorded === 1 ? "Record it to give it a verification number, then print." : "Record them to give each one a verification number, then print.";
  return (
    <div className={`${styles.recordBar} ${styles.printTools}`}>
      <p className={styles.recordNote}>{`${lead}${rest} ${tail}`}</p>
      <form action={action} className={styles.recordForm} method="post" onSubmit={() => setRecording(true)}>
        {fields.map(([name, value], index) => <input key={`${name}-${index}`} name={name} type="hidden" value={value} />)}
        <button aria-disabled={recording} className="primary-button" disabled={recording} type="submit"><Printer aria-hidden="true" size={15} /> {recording ? "Recording…" : "Record and print"}</button>
        <span aria-live="polite" className="sr-only">{recording ? "Recording the certificates" : ""}</span>
      </form>
    </div>
  );
}
