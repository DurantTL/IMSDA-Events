"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Money } from "@/components/exact-value";
import { FormMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { formatLongDate } from "@/modules/calendar/domain";
import type { AutopayStopView } from "@/modules/club-payments/autopay-repository";
import styles from "./club-charge-payment.module.css";

/** The confirm button behind the emailed stop link (#2366). */
export function ClubAutopayStop({ token, view }: { token: string; view: AutopayStopView }) {
  const [active, setActive] = useState(view.active);
  const [busy, setBusy] = useState(false);
  const [inFlight, setInFlight] = useState(view.inFlight);
  const [error, setError] = useState("");
  const [stoppedHere, setStoppedHere] = useState(false);
  // The button goes away once stopped, so keyboard focus moves to the result.
  const result = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (stoppedHere) result.current?.focus();
  }, [stoppedHere]);

  async function stop(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const response = await fetch(`/api/public/club-autopay/${encodeURIComponent(token)}`, { method: "POST" });
      const body = await response.json().catch(() => ({})) as { message?: string; inFlight?: boolean };
      if (!response.ok) throw new Error(body.message ?? "That could not be done.");
      setInFlight(Boolean(body.inFlight));
      setActive(false);
      setStoppedHere(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Automatic charges" className={styles.card}>
      <p className={styles.club} translate="no">{view.clubName}</p>
      <p className={styles.what}>{view.description}</p>
      {active && !view.running && <p className={`inline-notice ${styles.notice}`} role="status">Automatic charges are switched off at the moment, so your card is not being charged. You can still stop them.</p>}
      {active && inFlight && <p className={`inline-notice ${styles.notice}`} role="status">A charge has already been sent to the payment company and may still go through.</p>}
      {active ? (
        <form onSubmit={(event) => void stop(event)}>
          {view.upcoming.length > 0 && (
            <>
              <p className={styles.help}>{view.cardLabel ? `Your ${view.cardLabel} will be charged:` : "Your saved card will be charged:"}</p>
              <dl className={styles.amounts}>
                {view.upcoming.map((item) => (
                  <div className={styles.amountRow} key={item.dueDate}><dt>{formatLongDate(item.dueDate)}</dt><dd><Money cents={item.totalCents} /></dd></div>
                ))}
              </dl>
            </>
          )}
          <p className={styles.help}>Stopping does not refund what you have paid, and you still owe the rest to the club. You will be emailed a link to pay each later payment when it is due.</p>
          <div className={styles.actions}>
            <SubmitButton label="Stop automatic charges" submitting={busy} submittingLabel="Stopping…" />
          </div>
          <FormMessage message={error} tone="error" />
        </form>
      ) : (
        <p className="inline-notice success" ref={result} role="status" tabIndex={-1}>
          {`${stoppedHere ? "Stopped." : "Automatic charges are off for this plan."}${inFlight ? " A charge already sent to the payment company may still go through. No other charge will be made." : stoppedHere ? " Your card will not be charged again for this plan." : ""}`}
        </p>
      )}
    </section>
  );
}
