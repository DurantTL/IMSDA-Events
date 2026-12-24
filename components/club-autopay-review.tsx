"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage } from "@/components/form-message";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";
import { clubPaymentProviderLabels, type ClubPaymentProviderKey } from "@/modules/club-payments/domain";
import type { UnansweredCharge } from "@/modules/club-payments/autopay-review";
import { formatCents } from "@/modules/payments/format-cents";
import styles from "./club-card-payments.module.css";

/** Automatic charges that got no answer (#2366), with the one action that closes each. */
export function ClubAutopayReview({ charges }: { charges: UnansweredCharge[] }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<UnansweredCharge | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  // The closed row and its button go away, so keyboard focus moves to the result.
  const result = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);

  async function close(charge: UnansweredCharge) {
    setError("");
    setDone("");
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/club-payment-attempts/${encodeURIComponent(charge.attemptId)}/not-charged`, { method: "POST" });
      const body = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(body.message ?? "That could not be done.");
      setConfirm(null);
      setDone(`Closed. ${charge.clubName}'s payer is emailed a pay link instead.`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(false);
    }
  }

  const company = (charge: UnansweredCharge) => clubPaymentProviderLabels[charge.provider as ClubPaymentProviderKey] ?? "payment";
  const sent = (charge: UnansweredCharge) => conferenceDateFormat({ dateStyle: "medium", timeStyle: "short" }).format(new Date(charge.sentAt));

  return (
    <>
      <div ref={result} tabIndex={-1}>
        <FormMessage alwaysMounted message={error || done} tone={error ? "error" : "success"} />
      </div>
      {charges.length > 0 && (
        <section aria-labelledby="unanswered-charges">
          <h2 className={styles.rowTitle} id="unanswered-charges">Automatic charges with no answer</h2>
          <p className="quiet-copy">These are not sent again. Ask the church treasurer to look in the church&apos;s payment account for each one before you close it.</p>
          <ul className={styles.list}>
            {charges.map((charge) => (
              <li className={styles.row} key={charge.attemptId}>
                <h3 className={styles.rowTitle} translate="no">{charge.clubName}</h3>
                <p className={styles.meta}>{`${company(charge)}: ${formatCents(charge.amountCents)}, sent ${sent(charge)} Central`}</p>
                <p className={styles.meta}>Reference <span translate="no">{charge.attemptId}</span></p>
                <div className={styles.actions}>
                  <button aria-label={`Confirm not charged: ${charge.clubName}, ${formatCents(charge.amountCents)}`} className="secondary-button" disabled={busy} onClick={() => setConfirm(charge)} type="button">Confirm not charged</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ConfirmDialog
        busy={busy}
        busyLabel="Closing…"
        confirmLabel="Confirm not charged"
        destructive
        error={error}
        onCancel={() => setConfirm(null)}
        onConfirm={() => { if (confirm) void close(confirm); }}
        open={confirm !== null}
        title="Confirm this card was not charged?"
      >
        <p>{confirm ? `Check the church's ${company(confirm)} account first. If ${formatCents(confirm.amountCents)} is there, do not confirm: the family would be asked to pay twice.` : ""}</p>
        <p>The payment is not charged automatically again, and the payer is emailed a pay link. The change is recorded.</p>
      </ConfirmDialog>
    </>
  );
}
