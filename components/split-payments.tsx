"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, Search, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Money } from "@/components/exact-value";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { ListPager } from "@/components/list-pager";
import { cardCell } from "@/components/table-card-labels";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { useTableSort, type ColumnSpec } from "@/components/use-table-sort";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { paginate } from "@/lib/pagination";
import { countLabel } from "@/lib/pluralize";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { formatCents } from "@/modules/payments/format-cents";
import { splitPaymentSchema, unallocatedCents, type SplitPaymentInput } from "@/modules/payments/split-payment-domain";
import type { SplitPaymentRecord } from "@/modules/payments/split-payment-repository";
import styles from "@/components/split-payments.module.css";

export type SplitPaymentCandidate = { registrationId: string; confirmationCode: string; name: string; balanceCents: number };

const toCents = (value: string) => Math.round(Number(value || 0) * 100);
/** More than two decimal places would be rounded without saying so. */
const partCents = (value: string) => Math.abs(Number(value || 0) * 100 - toCents(value)) > 1e-6;
const WHOLE_CENTS = "Use dollars and cents, for example 10.50.";
const receivedLabel = (iso: string) => formatInConferenceTime(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const PAGE_SIZE = 25;
const SORT: Record<"received" | "amount" | "unallocated" | "recordedBy" | "shares", ColumnSpec<SplitPaymentRecord>> = {
  received: { label: "Received", kind: "date", value: (split) => split.receivedAt },
  amount: { label: "Payment", kind: "number", noteLabel: "amount", value: (split) => split.amountCents },
  unallocated: { label: "Unallocated", kind: "number", value: (split) => split.unallocatedCents },
  recordedBy: { label: "Recorded by", value: (split) => split.recordedBy },
  shares: { label: "Shared between", kind: "number", noteLabel: "number of registrations", value: (split) => split.shares.length },
};

const OUTCOME_UNKNOWN = "The connection failed, so this may or may not have been saved. Check the list of shared payments before trying again. While this page stays open, trying again with the same details will not record it twice.";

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
  // The registrations as they were when the dialog opened: the page refreshing itself never drops a chosen share.
  const [held, setHeld] = useState<SplitPaymentCandidate[] | null>(null);
  const open = held !== null;
  // One key for each distinct reviewed content, kept until it is saved, so a retry never records a second check.
  const keys = useRef(new Map<string, string>());
  const [problems, setProblems] = useState<Record<string, string>>({});
  const { ref: summaryRef, items: summaryItems, show, clear, clearField } = useFormErrorSummary();
  const [page, setPage] = useState(1);
  const table = useTableSort(state.rows, SORT, "shared", { onChange: () => setPage(1) });
  const slice = paginate(table.rows, page, PAGE_SIZE);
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
    setHeld(null); setProblems({}); clear(); setAmount(""); setReference(""); setReason(""); setShares({}); setError(""); setReview(null); search.setValue("");
  }
  const dialogRef = useAccessibleDialog<HTMLElement>(open, () => { if (!review) close(); });

  const offered = held ?? [];
  const current = new Map(candidates.map((candidate) => [candidate.registrationId, candidate.balanceCents]));
  const chosen = offered.filter((candidate) => candidate.registrationId in shares);
  const shareCents = chosen.map((candidate) => toCents(shares[candidate.registrationId]!));
  const leftCents = unallocatedCents(toCents(amount), shareCents);
  const term = search.term.trim().toLowerCase();
  const listed = offered.filter((candidate) => candidate.registrationId in shares || `${candidate.name} ${candidate.confirmationCode}`.toLowerCase().includes(term));

  /** A field changed: its message and summary line go. */
  function changed(id: string) {
    clearField(id);
    setProblems((now) => (now[id] ? { ...now, [id]: "" } : now));
  }
  const fieldProps = (id: string) => ({ id, ...fieldErrorProps(`${id}-error`, problems[id]) });
  const fieldError = (id: string) => <FieldError id={`${id}-error`}>{problems[id]}</FieldError>;

  function toggle(candidate: SplitPaymentCandidate, on: boolean) {
    changed("split-search");
    changed(`split-share-${candidate.registrationId}`);
    setShares((now) => {
      const next = { ...now };
      if (on) next[candidate.registrationId] = (candidate.balanceCents / 100).toFixed(2);
      else delete next[candidate.registrationId];
      return next;
    });
  }

  function startReview(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const found: Array<[id: string, label: string, message: string]> = [];
    if (partCents(amount)) found.push(["split-amount", "Amount received", WHOLE_CENTS]);
    else if (toCents(amount) <= 0) found.push(["split-amount", "Amount received", "Enter the amount received."]);
    else if (leftCents < 0) found.push(["split-amount", "Amount received", "The shares add up to more than the amount received."]);
    if (reason.trim().length < 3) found.push(["split-reason", "Reason", "A reason is required."]);
    if (chosen.length < 2) found.push(["split-search", "Registrations", "Choose at least two registrations. For one registration, use Record payment."]);
    for (const candidate of chosen) {
      const value = toCents(shares[candidate.registrationId]!);
      const label = `Share for ${candidate.confirmationCode}`;
      if (partCents(shares[candidate.registrationId]!)) found.push([`split-share-${candidate.registrationId}`, label, WHOLE_CENTS]);
      else if (value <= 0) found.push([`split-share-${candidate.registrationId}`, label, "Enter an amount, or untick the registration."]);
      else if (value > candidate.balanceCents) found.push([`split-share-${candidate.registrationId}`, label, `No more than the ${formatCents(candidate.balanceCents)} owed.`]);
    }
    setProblems(Object.fromEntries(found.map(([id, , message]) => [id, message])));
    setError("");
    if (found.length) { show(found.map(([targetId, label, message]) => ({ targetId, message: summaryMessage(label, message) }))); return; }
    clear();
    const content = {
      amountCents: toCents(amount), method, reference: reference.trim(), reason: reason.trim(),
      portions: chosen.map((candidate) => ({ registrationId: candidate.registrationId, amountCents: toCents(shares[candidate.registrationId]!) }))
        .sort((left, right) => left.registrationId.localeCompare(right.registrationId)),
    };
    const signature = JSON.stringify(content);
    const idempotencyKey = keys.current.get(signature) ?? crypto.randomUUID();
    keys.current.set(signature, idempotencyKey);
    const parsed = splitPaymentSchema.safeParse({ ...content, idempotencyKey });
    if (!parsed.success) { setError(parsed.error.issues[0]!.message); return; }
    setReview(parsed.data);
  }

  async function save() {
    if (!review) return;
    setSaving(true); setError("");
    try {
      let response: Response;
      let result: { splitPayments?: SplitPaymentRecord[] | null; replayedAt?: string | null; message?: string };
      try {
        response = await fetch(`/api/events/${eventId}/split-payments`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(review),
        });
        result = await response.json();
      } catch {
        setError(OUTCOME_UNKNOWN);
        router.refresh();
        return;
      }
      // A server error, or a success without the list, does not say whether it was saved.
      if (response.status >= 500 || (response.ok && !result.splitPayments)) {
        setError(OUTCOME_UNKNOWN);
        router.refresh();
        return;
      }
      if (!response.ok || !result.splitPayments) {
        setError(result.message ?? "Unable to record payment.");
        router.refresh();
        return;
      }
      const rows = result.splitPayments;
      setState((now) => ({ ...now, rows }));
      setNotice(result.replayedAt
        ? `This ${formatCents(review.amountCents)} payment was already saved on ${receivedLabel(result.replayedAt)}. Nothing new was recorded. If this is a second payment, record it again.`
        : `Payment of ${formatCents(review.amountCents)} recorded.`);
      // Only this content's key: another one still waiting for an answer keeps its own.
      for (const [signature, key] of keys.current) if (key === review.idempotencyKey) keys.current.delete(signature);
      setPage(1);
      reset();
      router.refresh();
    } finally { setSaving(false); }
  }

  const listedAlready = review && state.rows.some((split) => split.amountCents === review.amountCents && split.method === review.method && split.reference === review.reference);

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="split-payments-heading">
      <h2 className={styles.heading} id="split-payments-heading">One payment for several registrations</h2>
      <p className={styles.note}>Each registration&apos;s share shows in its own payment history and is refunded there. Money not shared out stays listed here as unallocated; it is not on anyone&apos;s balance.</p>
      {enabled
        ? <button className={`secondary-button ${styles.open}`} type="button" onClick={() => { setNotice(""); setHeld(candidates); }}><Banknote aria-hidden="true" size={17} /> Record a shared payment</button>
        : <p className={styles.note}>Recording new shared payments is turned off. A system administrator can turn it on under Platform settings.</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
      {state.rows.length === 0 ? <p className={`quiet-copy ${styles.note}`}>No shared payments yet. Record one when a single check or cash payment covers more than one registration.</p> : (
        <>
          <div className={`table-wrap ${styles.records}`}>
            {table.note}
            <table role="table" className="report-table report-table-auto table-cards">
              <caption className="sr-only">Shared payments</caption>
              <thead role="rowgroup"><tr role="row">{table.header("received", "Received")}{table.header("amount", "Payment")}{table.header("unallocated", "Unallocated")}{table.header("recordedBy", "Recorded by")}{table.header("shares", "Shared between")}</tr></thead>
              <tbody role="rowgroup">
                {slice.items.map((split) => (
                  <tr role="row" key={split.id}>
                    <th role="rowheader" scope="row">{receivedLabel(split.receivedAt)}</th>
                    <td {...cardCell("Payment")}><Money cents={split.amountCents} /> · {split.method === "CHECK" ? "check" : "cash"}{split.reference ? <> <span translate="no">{split.reference}</span></> : null}</td>
                    <td {...cardCell("Unallocated")}><Money cents={split.unallocatedCents} /></td>
                    <td {...cardCell("Recorded by")}><span translate="no">{split.recordedBy}</span></td>
                    <td {...cardCell("Shared between")}>
                      <details>
                        <summary>{countLabel(split.shares.length, "registration")}</summary>
                        <ul className={styles.shares}>
                          {split.shares.map((share) => <li key={share.registrationId}><Money cents={share.amountCents} /> to <span translate="no">{share.confirmationCode} · {share.accountHolderName}</span></li>)}
                        </ul>
                        <p>Reason: {split.reason}</p>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ListPager label="Shared payments pages" noun="shared payments" nounOne="shared payment" onPage={setPage} slice={slice} />
        </>
      )}

      {open && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
          <section className={`modal-card ${styles.dialog}`} ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="split-payment-title" tabIndex={-1}>
            <div className="modal-head"><h2 id="split-payment-title">Record a shared payment</h2><button className="icon-button modal-close-button" type="button" onClick={close} aria-label="Close dialog"><X aria-hidden="true" size={18} /></button></div>
            <form className="form-stack" noValidate onSubmit={startReview}>
              {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} action="reviewing" />}
              <label>Amount received<input type="number" min="0.01" step="0.01" required value={amount} {...fieldProps("split-amount")} onChange={(event) => { changed("split-amount"); setAmount(event.target.value); }} />{fieldError("split-amount")}</label>
              <label>Method<select value={method} onChange={(event) => setMethod(event.target.value as "CHECK" | "CASH")}><option value="CHECK">Check</option><option value="CASH">Cash</option></select></label>
              <label>Check number or note<input maxLength={120} value={reference} onChange={(event) => setReference(event.target.value)} /></label>
              <label>Reason<textarea minLength={3} maxLength={300} rows={2} required value={reason} {...fieldProps("split-reason")} onChange={(event) => { changed("split-reason"); setReason(event.target.value); }} placeholder="For example: one family check for two registrations" />{fieldError("split-reason")}</label>
              <label className={`search-field ${styles.search}`}><Search aria-hidden="true" size={18} /><span className="sr-only">Search registrations with a balance</span><input {...search.inputProps} {...fieldProps("split-search")} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); search.applyNow(); } }} placeholder="Search payer name or confirmation code" /></label>
              {fieldError("split-search")}
              <SearchResultStatus message={`${listed.length} ${listed.length === 1 ? "registration" : "registrations"} shown.`} />
              {offered.length === 0
                ? <p className="quiet-copy">No registration in this event has a balance due, so there is nothing to share a payment across.</p>
                : listed.length === 0 ? <p className="quiet-copy">No registration with a balance matches this search. Clear it to see them all.</p> : (
                  <ul className={styles.candidates}>
                    {listed.map((candidate) => {
                      const picked = candidate.registrationId in shares;
                      return (
                        <li key={candidate.registrationId}>
                          <label className={styles.pick}><input type="checkbox" checked={picked} onChange={(event) => toggle(candidate, event.target.checked)} /><span><span translate="no">{candidate.name} · {candidate.confirmationCode}</span> · owes <Money cents={candidate.balanceCents} />{(current.get(candidate.registrationId) ?? 0) !== candidate.balanceCents ? <strong> · balance has changed to <Money cents={current.get(candidate.registrationId) ?? 0} /></strong> : null}</span></label>
                          {picked && <label>Share<input type="number" min="0.01" max={candidate.balanceCents / 100} step="0.01" required aria-label={`Share for ${candidate.confirmationCode}`} value={shares[candidate.registrationId]} {...fieldProps(`split-share-${candidate.registrationId}`)} onChange={(event) => { changed(`split-share-${candidate.registrationId}`); changed("split-amount"); setShares((now) => ({ ...now, [candidate.registrationId]: event.target.value })); }} />{fieldError(`split-share-${candidate.registrationId}`)}</label>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              {leftCents < 0
                ? <p className="form-error">{chosen.length} chosen. The shares are <Money cents={-leftCents} /> more than the amount received.</p>
                : <p className="inline-notice">{chosen.length} chosen. Unallocated: <Money cents={leftCents} /></p>}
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
            <p><Money cents={review.amountCents} /> {review.method === "CHECK" ? "check" : "cash"} for {countLabel(review.portions.length, "registration")}.</p>
            {listedAlready && <p className="form-error">A payment with this amount, method and number is already listed. Make sure this is not the same one.</p>}
            <ul className={styles.shares}>
              {review.portions.map((portion) => <li key={portion.registrationId}><Money cents={portion.amountCents} /> to <span translate="no">{offered.find((candidate) => candidate.registrationId === portion.registrationId)?.confirmationCode}</span></li>)}
            </ul>
            <p>Unallocated: <Money cents={unallocatedCents(review.amountCents, review.portions.map((portion) => portion.amountCents))} />. A recorded payment cannot be edited.</p>
          </>
        )}
      </ConfirmDialog>
    </section>
  );
}
