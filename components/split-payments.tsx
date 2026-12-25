"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, Search, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Money } from "@/components/exact-value";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { formatCents } from "@/modules/payments/format-cents";
import { splitPaymentSchema, unallocatedCents, type SplitPaymentInput } from "@/modules/payments/split-payment-domain";
import type { SplitPaymentRecord } from "@/modules/payments/split-payment-repository";
import styles from "@/components/split-payments.module.css";

export type SplitPaymentCandidate = { registrationId: string; confirmationCode: string; name: string; balanceCents: number };

const toCents = (value: string) => Math.round(Number(value || 0) * 100);

/** One check or cash across several registrations (#118): record it, and see what was received and what is unallocated. */
export function SplitPayments({ eventId, enabled, candidates, initialSplits }: {
  eventId: string;
  /** The platform switch. Off stops new entries; recorded ones stay listed. */
  enabled: boolean;
  candidates: SplitPaymentCandidate[];
  initialSplits: SplitPaymentRecord[];
}) {
  const router = useRouter();
  // The page refreshes itself; a saved list is shown at once and then replaced by the server's.
  const [state, setState] = useState({ seen: initialSplits, rows: initialSplits });
  if (state.seen !== initialSplits) setState({ seen: initialSplits, rows: initialSplits });
  const [open, setOpen] = useState(false);
  const [method, setMethod] = useState<"CHECK" | "CASH">("CHECK");
  const [amount, setAmount] = useState("");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [shares, setShares] = useState<Record<string, string>>({});
  const [review, setReview] = useState<SplitPaymentInput | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const search = useClientSearch();
  const edited = open && Boolean(amount || reference || reason || Object.keys(shares).length);
  useUnsavedChangesGuard(edited);

  /** Closing drops what was typed, as the other payment dialogs do; leaving the page warns first. */
  function close() {
    if (!saving && !review) reset();
  }
  function reset() {
    setOpen(false); setAmount(""); setReference(""); setReason(""); setShares({}); setError(""); setReview(null); search.setValue("");
  }
  const dialogRef = useAccessibleDialog<HTMLElement>(open, () => { if (!review) close(); });

  const chosen = candidates.filter((candidate) => candidate.registrationId in shares);
  const shareCents = chosen.map((candidate) => toCents(shares[candidate.registrationId]!));
  const leftCents = unallocatedCents(toCents(amount), shareCents);
  const term = search.term.trim().toLowerCase();
  const listed = candidates.filter((candidate) => candidate.registrationId in shares || `${candidate.name} ${candidate.confirmationCode}`.toLowerCase().includes(term));

  function toggle(candidate: SplitPaymentCandidate, on: boolean) {
    setShares((current) => {
      const next = { ...current };
      if (on) next[candidate.registrationId] = (candidate.balanceCents / 100).toFixed(2);
      else delete next[candidate.registrationId];
      return next;
    });
  }

  function startReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = splitPaymentSchema.safeParse({
      amountCents: toCents(amount), method, reference, reason,
      portions: chosen.map((candidate) => ({ registrationId: candidate.registrationId, amountCents: toCents(shares[candidate.registrationId]!) })),
      // One key per opened review, reused on every retry of this confirmation.
      idempotencyKey: crypto.randomUUID(),
    });
    if (!parsed.success) { setError(parsed.error.issues[0]!.message); return; }
    setError("");
    setReview(parsed.data);
  }

  async function save() {
    if (!review) return;
    setSaving(true); setError("");
    try {
      const response = await fetch(`/api/events/${eventId}/split-payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(review),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Unable to record payment.");
      setState((current) => ({ ...current, rows: result.splitPayments }));
      setNotice(`Payment of ${formatCents(review.amountCents)} recorded.`);
      reset();
      router.refresh();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to record payment."); }
    finally { setSaving(false); }
  }

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="split-payments-heading">
      <h2 className={styles.heading} id="split-payments-heading">One payment for several registrations</h2>
      <p className={styles.note}>Each registration&apos;s share shows in its own payment history and is refunded there. Money not shared out stays listed here as unallocated; it is not on anyone&apos;s balance.</p>
      {enabled
        ? <button className={`secondary-button ${styles.open}`} type="button" onClick={() => { setNotice(""); setOpen(true); }}><Banknote aria-hidden="true" size={17} /> Record a shared payment</button>
        : <p className={styles.note}>Recording new shared payments is turned off. A system administrator can turn it on under Platform settings.</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      {state.rows.length === 0 ? <p className={`quiet-copy ${styles.note}`}>No shared payments yet. Record one when a single check or cash payment covers more than one registration.</p> : (
        <ul className={styles.records}>
          {state.rows.map((split) => (
            <li key={split.id}>
              <strong><Money cents={split.amountCents} /> · {split.method === "CHECK" ? "check" : "cash"}{split.reference ? ` ${split.reference}` : ""}</strong>
              <small>{formatInConferenceTime(split.receivedAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })} · {split.recordedBy} · {split.reason}</small>
              <ul className={styles.shares}>
                {split.shares.map((share) => <li key={share.registrationId}><Money cents={share.amountCents} /> to {share.confirmationCode} · {share.accountHolderName}</li>)}
              </ul>
              {split.unallocatedCents > 0 && <strong>Unallocated: <Money cents={split.unallocatedCents} /></strong>}
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
          <section className="modal-card" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="split-payment-title" tabIndex={-1}>
            <div className="modal-head"><h2 id="split-payment-title">Record a shared payment</h2><button className="icon-button modal-close-button" type="button" onClick={close} aria-label="Close dialog"><X aria-hidden="true" size={18} /></button></div>
            <form className={`form-stack ${styles.panelDialog}`} onSubmit={startReview}>
              <label>Amount received<input type="number" min="0.01" step="0.01" required value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
              <label>Method<select value={method} onChange={(event) => setMethod(event.target.value as "CHECK" | "CASH")}><option value="CHECK">Check</option><option value="CASH">Cash</option></select></label>
              <label>Check number or note<input maxLength={120} value={reference} onChange={(event) => setReference(event.target.value)} /></label>
              <label>Reason<textarea minLength={3} maxLength={300} rows={2} required value={reason} onChange={(event) => setReason(event.target.value)} placeholder="For example: one family check for two registrations" /></label>
              <label className={`search-field ${styles.search}`}><Search aria-hidden="true" size={18} /><span className="sr-only">Search registrations with a balance</span><input {...search.inputProps} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); search.applyNow(); } }} placeholder="Search payer name or confirmation code" /></label>
              <SearchResultStatus message={`${listed.length} ${listed.length === 1 ? "registration" : "registrations"} shown.`} />
              {candidates.length === 0
                ? <p className="quiet-copy">No registration in this event has a balance due, so there is nothing to share a payment across.</p>
                : listed.length === 0 ? <p className="quiet-copy">No registration with a balance matches this search. Clear it to see them all.</p> : (
                  <ul className={styles.candidates}>
                    {listed.map((candidate) => {
                      const picked = candidate.registrationId in shares;
                      return (
                        <li key={candidate.registrationId}>
                          <label className={styles.pick}><input type="checkbox" checked={picked} onChange={(event) => toggle(candidate, event.target.checked)} /><span>{candidate.name} · {candidate.confirmationCode} · owes <Money cents={candidate.balanceCents} /></span></label>
                          {picked && <label>Share<input type="number" min="0.01" max={candidate.balanceCents / 100} step="0.01" required aria-label={`Share for ${candidate.confirmationCode}`} value={shares[candidate.registrationId]} onChange={(event) => setShares((current) => ({ ...current, [candidate.registrationId]: event.target.value }))} /></label>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              <p className="inline-notice">{chosen.length} chosen. {leftCents < 0 ? <>The shares are <Money cents={-leftCents} /> more than the amount received.</> : <>Unallocated: <Money cents={leftCents} /></>}</p>
              {error && !review && <p className="form-error" role="alert">{error}</p>}
              <div className="form-actions"><button className="secondary-button" type="button" onClick={close}>Cancel</button><button className="primary-button" type="submit">Review payment</button></div>
            </form>
          </section>
        </div>
      )}

      <ConfirmDialog
        busy={saving}
        busyLabel="Saving…"
        confirmLabel="Record this payment"
        error={error}
        onCancel={() => { setReview(null); setError(""); }}
        onConfirm={() => void save()}
        open={Boolean(review)}
        title="Confirm this payment"
      >
        {review && (
          <>
            <p><Money cents={review.amountCents} /> {review.method === "CHECK" ? "check" : "cash"} for {review.portions.length} registrations.</p>
            <ul className={styles.shares}>
              {review.portions.map((portion) => <li key={portion.registrationId}><Money cents={portion.amountCents} /> to {candidates.find((candidate) => candidate.registrationId === portion.registrationId)?.confirmationCode}</li>)}
            </ul>
            <p>Unallocated: <Money cents={unallocatedCents(review.amountCents, review.portions.map((portion) => portion.amountCents))} />. A recorded payment cannot be edited.</p>
          </>
        )}
      </ConfirmDialog>
    </section>
  );
}
