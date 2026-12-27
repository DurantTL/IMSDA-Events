"use client";

import { Money } from "@/components/exact-value";
import { formatPersonName } from "@/lib/person-name";
import { formatCents } from "@/modules/payments/format-cents";
import { StaffPageHeader } from "@/components/staff-page-header";
import { RegistrationMealsHistory } from "@/components/registration-meals-history";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { formHasEdits } from "@/components/form-has-edits";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { BadgePercent, Banknote, Building2, CircleDollarSign, ReceiptText, RotateCcw, Search, WalletCards, X } from "lucide-react";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RefundReviewFacts, refundReasonError } from "@/components/refund-review-summary";
import { ScholarshipFundAwardFields } from "@/components/scholarship-fund-award-fields";
import type { RegistrationsSync } from "@/modules/registrations/finance-view";
import type { RegistrationRecord } from "@/modules/registrations/repository";
import {
  activeFinancialStatuses,
  adjustmentWording,
  attendeeBalanceCents,
  canApplyRefreshedRegistrations,
  syncAfterLocalSave,
  syncRefreshedRegistrations,
  churchBillingFinalNote,
  groupBillingFinalNote,
  financeDetailFacts,
  financeFilters,
  matchesFinanceFilter,
  summarizeFinanceTotals,
} from "@/modules/registrations/finance-view";
import {
  attendeeSummaryLabel,
  registrationMatchesSearch,
} from "@/modules/registrations/search";
import { registrationMoneyStatus, registrationStatusWord, registrationStatusWords } from "@/modules/registrations/status-words";
import { EmptyState, NoMatchesState } from "@/components/empty-state";

type PaymentRecord = RegistrationRecord["payments"][number];
type AdjustmentRecord = RegistrationRecord["adjustments"][number];
type AdjustmentKind = "SCHOLARSHIP" | "DISCOUNT" | "PROMO_CODE" | "CORRECTION" | "MEAL" | "ASSET" | "PRICE_OVERRIDE" | "SESSION_FEE";

const adjustmentKindLabels: Record<AdjustmentKind, string> = {
  SCHOLARSHIP: "Scholarship",
  DISCOUNT: "Discount",
  PROMO_CODE: "Promo code",
  CORRECTION: "Correction",
  MEAL: "Meals",
  SESSION_FEE: "Session fee",
  ASSET: "Keys and items",
  PRICE_OVERRIDE: "Price override",
};

export function FinanceWorkspace({
  eventId,
  initialRegistrations,
  canManage,
  initialFilter = "ALL",
  initialRegistrationId,
}: {
  eventId: string;
  initialRegistrations: RegistrationRecord[];
  canManage: boolean;
  initialFilter?: string;
  initialRegistrationId?: string;
}) {
  const initialSelected = initialRegistrations.find((row) => row.id === initialRegistrationId) ?? null;
  const router = useRouter();
  const [sync, setSync] = useState<RegistrationsSync<RegistrationRecord>>({ seen: initialRegistrations, rows: initialRegistrations });
  const registrations = sync.rows;
  // The newest props, so a save marks as seen whatever a refresh delivered while the save request was running.
  const latestProps = useRef(initialRegistrations);
  useEffect(() => { latestProps.current = initialRegistrations; });
  const search = useClientSearch();
  const query = search.term;
  const [filter, setFilter] = useState(initialFilter);
  const [selected, setSelected] = useState<RegistrationRecord | null>(initialSelected);
  const [selectedPayment, setSelectedPayment] = useState<PaymentRecord | null>(null);
  /** Whether the payment form opened from the reservation-deposit line (#415), so it starts as a deposit. */
  const [depositFirst, setDepositFirst] = useState(false);
  const [modal, setModalState] = useState<"detail" | "payment" | "refund" | "adjust" | "reverse" | null>(initialSelected ? "detail" : null);
  // Typed work in the open payment, refund, adjustment or reversal form: any field off its starting value. Moving to another
  // view (Back, close, or a successful save) clears it; a failed save keeps what was typed (#1468).
  const [formEdited, setFormEdited] = useState(false);
  const [fundEdited, setFundEdited] = useState(false);
  function setModal(next: typeof modal) { setModalState(next); setFormEdited(false); }
  const trackForm = (event: FormEvent<HTMLFormElement>) => setFormEdited(formHasEdits(event.currentTarget, { ignore: ["adjustKind", "useFund", "fundOrganizationId", "fundSponsorName", "fundPledged"] }));
  const [adjustKind, setAdjustKind] = useState<AdjustmentKind>("SCHOLARSHIP");
  /** The person chosen for a price override (#1509), so their current price shows beside the new one. */
  const [overrideAttendeeId, setOverrideAttendeeId] = useState("");
  // The fund fields and the adjustment Type are controlled, so they are counted from their own state, not from the form.
  useUnsavedChangesGuard(formEdited || (modal === "adjust" && (adjustKind !== "SCHOLARSHIP" || fundEdited)));
  const [selectedAdjustment, setSelectedAdjustment] = useState<AdjustmentRecord | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [pendingRefund, setPendingRefund] = useState<{ amountCents: number; reason: string; idempotencyKey: string } | null>(null);
  const [refundReviewError, setRefundReviewError] = useState("");
  // Both dialogs listen for Escape on the document; while the refund confirm
  // is open, Escape belongs to it alone and must not also close this modal.
  const dialogRef = useAccessibleDialog<HTMLElement>(Boolean(modal), () => { if (!pendingRefund) closeModal(); });

  // The page refreshes itself every 30 seconds (#1577), so a payment taken at a check-in station shows here. New rows
  // replace the list only while nothing is open or being typed; otherwise they wait until it closes. The selected
  // registration, filter and search are separate state and stay as they are.
  const canApplyRefresh = canApplyRefreshedRegistrations({
    dialogOpen: modal !== null,
    typedWork: formEdited || fundEdited || (modal === "adjust" && adjustKind !== "SCHOLARSHIP"),
    saving,
    reviewingRefund: pendingRefund !== null,
  });
  const synced = syncRefreshedRegistrations(sync, initialRegistrations, canApplyRefresh);
  if (synced !== sync) {
    setSync(synced);
    setSelected((current) => (current ? initialRegistrations.find((row) => row.id === current.id) ?? current : current));
  }

  const totals = useMemo(() => summarizeFinanceTotals(registrations), [registrations]);
  const wording = adjustmentWording(Boolean(selected?.isDeferredOrganizationBilling), Boolean(selected?.isGroup));
  const hasChurchBilled = registrations.some((registration) => registration.isDeferredOrganizationBilling);
  // Groups (#650) are billed to their own contacts, and counted with the churches' estimates only in this one total.
  const hasGroups = registrations.some((registration) => registration.isGroup);

  const visible = useMemo(() => registrations.filter((registration) => (
    registrationMatchesSearch(registration, query) && matchesFinanceFilter(registration, filter)
  )), [filter, query, registrations]);

  function openDetail(registration: RegistrationRecord) { setSelected(registration); setSelectedPayment(null); setError(""); setModal("detail"); }
  function closeModal() { if (!saving) { setModal(null); setError(""); setPendingRefund(null); setRefundReviewError(""); } }
  function applyRegistration(registration: RegistrationRecord) {
    setSync((current) => syncAfterLocalSave(current, latestProps.current, registration));
    setSelected(registration);
    // Ask for a list newer than this save, so the next one the page takes in already includes it.
    router.refresh();
  }

  async function recordPayment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true); setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(`/api/events/${eventId}/registrations/${selected.id}/payments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          amountCents: Math.round(Number(form.get("amount") ?? 0) * 100),
          method: form.get("method"),
          reference: form.get("reference"),
          isDeposit: form.get("isDeposit") === "on",
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Unable to record payment.");
      applyRegistration(result.registration);
      setModal("detail");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to record payment."); }
    finally { setSaving(false); }
  }

  /**
   * The form only builds the review (#472); nothing is recorded until the
   * confirm dialog below is explicitly confirmed, which repeats the amount,
   * reason, registration, and payment one more time.
   */
  function reviewRefund(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedPayment) return;
    const form = new FormData(event.currentTarget);
    const amountCents = Math.round(Number(form.get("amount") ?? 0) * 100);
    const reason = String(form.get("reason") ?? "").trim();
    const reasonError = refundReasonError(reason);
    if (reasonError) { setError(reasonError); return; }
    setError("");
    setRefundReviewError("");
    // One key per opened review, reused on every retry of this confirmation (#525).
    setPendingRefund({ amountCents, reason, idempotencyKey: crypto.randomUUID() });
  }

  function cancelRefundReview() {
    if (saving) return;
    setPendingRefund(null);
    setRefundReviewError("");
  }

  async function confirmRefund() {
    if (!selectedPayment || !pendingRefund) return;
    setSaving(true); setRefundReviewError("");
    try {
      const response = await fetch(`/api/events/${eventId}/payments/${selectedPayment.id}/refunds`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pendingRefund),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Unable to record refund.");
      applyRegistration(result.registration);
      setSelectedPayment(null);
      setPendingRefund(null);
      setModal("detail");
    } catch (caught) { setRefundReviewError(caught instanceof Error ? caught.message : "Unable to record refund."); }
    finally { setSaving(false); }
  }

  /** Scholarship, discount, late promo code, or correction (#396). */
  async function saveAdjustment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setSaving(true); setError("");
    const form = new FormData(event.currentTarget);
    const amountCents = Math.round(Number(form.get("amount") ?? 0) * 100);
    const reason = String(form.get("reason") ?? "");
    const attendeeId = String(form.get("attendeeId") ?? "") || undefined;
    const body = adjustKind === "PROMO_CODE"
      ? { kind: adjustKind, code: String(form.get("code") ?? ""), reason, attendeeId }
      : adjustKind === "PRICE_OVERRIDE"
        ? { kind: adjustKind, attendeeId, priceCents: Math.round(Number(form.get("price") ?? 0) * 100), reason }
      : adjustKind === "CORRECTION"
        ? { kind: adjustKind, amountCents: form.get("direction") === "RAISE" ? amountCents : -amountCents, reason, attendeeId }
        : adjustKind === "SCHOLARSHIP" && form.get("useFund") === "on"
          ? {
            kind: adjustKind,
            amountCents,
            reason,
            attendeeId,
            fundAward: {
              pledged: form.get("fundPledged") === "on",
              organizationId: String(form.get("fundOrganizationId") ?? "") || undefined,
              sponsorName: String(form.get("fundSponsorName") ?? "").trim() || undefined,
            },
          }
          : { kind: adjustKind, amountCents, reason, attendeeId };
    try {
      const response = await fetch(`/api/events/${eventId}/registrations/${selected.id}/adjustments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? wording.error);
      applyRegistration(result.registration);
      setModal("detail");
    } catch (caught) { setError(caught instanceof Error ? caught.message : wording.error); }
    finally { setSaving(false); }
  }

  async function reverseAdjustment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !selectedAdjustment) return;
    setSaving(true); setError("");
    const form = new FormData(event.currentTarget);
    try {
      const response = await fetch(`/api/events/${eventId}/registrations/${selected.id}/adjustments/${selectedAdjustment.id}/reverse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: String(form.get("reason") ?? "") }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message ?? "Unable to reverse the adjustment.");
      applyRegistration(result.registration);
      setSelectedAdjustment(null);
      setModal("detail");
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to reverse the adjustment."); }
    finally { setSaving(false); }
  }

  return (
    <section className="page-stack">
      <StaffPageHeader
        description="Search by attendee or payer, record offline payments, review Square card payments, and track confirmed refunds."
        extra={<span className="count-badge"><WalletCards aria-hidden="true" size={17} /> {registrations.length} {registrations.length === 1 ? "registration" : "registrations"}</span>}
        tools={[
          { href: `/finance/money-report?event=${eventId}`, label: "Event money report" },
          { href: `/finance/money-report/events?event=${eventId}`, label: "Money across events" },
          { href: `/finance/closeout?event=${eventId}`, label: "Event closeout" },
          { href: `/finance/church-owed?event=${eventId}`, label: "Owed by churches" },
          { href: `/finance/billing-responsibility?event=${eventId}`, label: "Billing responsibility" },
          { href: `/finance/attendance-reconciliation?event=${eventId}`, label: "Attendance reconciliation" },
          { href: `/finance/scholarship-fund?event=${eventId}`, label: "Scholarship fund" },
          { href: `/finance/invoices?event=${eventId}`, label: "Invoices" },
          { href: `/more/promo-codes?event=${eventId}`, label: "Promo codes" },
          { href: `/finance/cancellation-policy?event=${eventId}`, label: "Cancellation rules" },
          { href: `/finance/cancellation-requests?event=${eventId}`, label: "Cancellation requests" },
          { href: `/finance/square-payments?event=${eventId}`, label: "Unmatched Square payments" },
          { href: `/more/ledger-health?event=${eventId}`, label: "Ledger check" },
        ]}
      />
      <section className="finance-summary" aria-label="Financial summary">
        <article className="finance-stat"><span><ReceiptText aria-hidden="true" size={18} /></span><small>Active billed</small><strong><Money cents={totals.billed} /></strong></article>
        <article className="finance-stat"><span><Banknote aria-hidden="true" size={18} /></span><small>Net received</small><strong><Money cents={totals.received} /></strong></article>
        <article className="finance-stat warning"><span><CircleDollarSign aria-hidden="true" size={18} /></span><small>Outstanding</small><strong><Money cents={totals.outstanding} /></strong></article>
        {hasChurchBilled && <article className="finance-stat"><span><Building2 aria-hidden="true" size={18} /></span><small>{hasGroups ? "Billed to churches and group contacts (estimated, all registrations)" : "Billed to churches (estimated, all registrations)"}</small><strong><Money cents={totals.churchBilled} /></strong></article>}
        <article className="finance-stat muted"><span><RotateCcw aria-hidden="true" size={18} /></span><small>Refunded</small><strong><Money cents={totals.refunded} /></strong></article>
      </section>
      <div className="toolbar panel">
        <label className="search-field"><Search aria-hidden="true" size={18} /><span className="sr-only">Search financial records</span><input {...search.inputProps} placeholder="Search attendee or payer name, email, or confirmation code" /></label>
        <SearchResultStatus message={`${visible.length} financial ${visible.length === 1 ? "record" : "records"} shown.`} />
        <label className="filter-field"><span className="sr-only">Filter financial records</span><select value={filter} onChange={(event) => setFilter(event.target.value)}>{financeFilters.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
      </div>
      <section className="panel finance-list">
        <div className="finance-row finance-row-cards finance-head"><span>Registration</span><span>Total</span><span>Received</span><span>Balance</span><span /></div>
        {visible.map((registration) => (
          <button className="finance-row finance-row-cards finance-record" type="button" key={registration.id} onClick={() => openDetail(registration)}>
            <span className="meta-stack"><strong>{registration.accountHolder.firstName} {registration.accountHolder.lastName}</strong><small>{registration.confirmationCode} · {registrationStatusWord({ status: registration.status, attendeeBalanceCents: attendeeBalanceCents(registration), deferredBilling: registration.isDeferredOrganizationBilling })} · {registration.attendeeCount} {registration.attendeeCount === 1 ? "person" : "people"}{registration.isDeferredOrganizationBilling ? (registration.isGroup ? " · group, billed to the contact" : ` · ${registrationMoneyStatus({ totalCents: 0, balanceCents: 0, deferredBilling: true, audience: "staff" })}`) : ""}</small>{attendeeSummaryLabel(registration) && <small className="finance-attendee-names">{attendeeSummaryLabel(registration)}</small>}</span>
            <span data-label="Total"><Money cents={registration.totalAmountCents} /></span><span data-label="Received"><Money cents={registration.paidCents} /></span>{registration.isDeferredOrganizationBilling ? <span className="paid-balance" data-label="Balance">{registrationMoneyStatus({ totalCents: registration.totalAmountCents, balanceCents: 0, deferredBilling: true, isGroup: registration.isGroup, audience: "staff" })}</span> : <span className={attendeeBalanceCents(registration) > 0 ? "balance-due" : "paid-balance"} data-label="Balance"><Money cents={registration.balanceCents} /></span>}<span>View</span>
          </button>
        ))}
        {visible.length === 0 && (registrations.length === 0
          ? <EmptyState hint="Records appear here once people register for this event." icon={<Search aria-hidden="true" size={24} />} title="No financial records yet">Nobody has registered for this event.</EmptyState>
          : <NoMatchesState clear={{ onClick: () => { search.setValue(""); setFilter("ALL"); } }} known={`This event has ${registrations.length} ${registrations.length === 1 ? "registration" : "registrations"}. Search covers the payer, every attendee, and the confirmation code.`} noun="financial records" query={query} />)}
      </section>

      {modal && selected && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeModal(); }}>
          <section className="modal-card" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="finance-modal-title" tabIndex={-1}>
            <div className="modal-head"><div><p className="eyebrow">{selected.confirmationCode}</p><h2 id="finance-modal-title">{modal === "payment" ? "Record a payment" : modal === "refund" ? "Record a refund" : modal === "adjust" ? wording.title : modal === "reverse" ? "Reverse adjustment" : `${selected.accountHolder.firstName} ${selected.accountHolder.lastName}`}</h2></div><button className="icon-button modal-close-button" type="button" onClick={closeModal} aria-label="Close dialog"><X aria-hidden="true" size={18} /></button></div>
            {modal === "detail" ? (
              <div className="detail-stack">
                {selected.isDeferredOrganizationBilling && !selected.isGroup && (
                  <div className="inline-notice">This registration is billed to the church after the event, not paid online. The estimated church amount is owed by the church, not an attendee balance. {churchBillingFinalNote}</div>
                )}
                {selected.isDeferredOrganizationBilling && selected.isGroup && (
                  <div className="inline-notice">This group registration is billed to its contact, {selected.accountHolder.firstName} {selected.accountHolder.lastName}{selected.accountHolder.email ? ` (${selected.accountHolder.email})` : ""}, after the event, not paid online. It is not billed to any club or church. The estimated amount is not an attendee balance. {groupBillingFinalNote}</div>
                )}
                {selected.deposit && !selected.isDeferredOrganizationBilling && (
                  <div className="inline-notice" data-testid="reservation-deposit">
                    {/* Held = paid at least the deposit, however it was paid, so paid in full is held (owner decision, #415). A label only: it gates nothing. */}
                    {selected.deposit.held
                      ? (selected.deposit.paidInFull
                        ? <><strong>Reservation held — paid in full.</strong></>
                        : <><strong>Reservation held.</strong> {selected.deposit.recordedCents > 0 ? `Deposit recorded: ${formatCents(selected.deposit.recordedCents)}.` : "The deposit amount has been paid."}</>)
                      : <><strong>Reservation not held yet.</strong> The deposit of <Money cents={selected.deposit.dueCents} /> has not been paid.</>}
                    {canManage && !selected.deposit.held && selected.deposit.dueCents > 0 && activeFinancialStatuses.has(selected.status) && (
                      <> <button className="text-button" type="button" onClick={() => { setDepositFirst(true); setError(""); setModal("payment"); }}>Record deposit</button></>
                    )}
                  </div>
                )}
                <div className="detail-grid">{financeDetailFacts(selected).map((fact) => <span key={fact.value}><small>{fact.label}</small><strong>{fact.value === "payments" ? selected.payments.length : formatCents(fact.value === "total" ? selected.totalAmountCents : fact.value === "received" ? selected.paidCents : selected.balanceCents)}</strong></span>)}</div>
                <div><p className="eyebrow">Attendees on this registration</p><ul className="finance-attendee-list">{selected.attendees.map((attendee) => <li key={attendee.id}><span><strong>{attendee.firstName} {attendee.lastName}</strong><small>{attendee.attendeeType.toLowerCase()}{attendee.email ? ` · ${attendee.email}` : ""}</small></span></li>)}</ul>{selected.attendees.length === 0 && <p className="quiet-copy">No attendees are recorded on this registration.</p>}</div>
                <div><p className="eyebrow">Payment history</p>{selected.payments.map((payment) => { const available = payment.amountCents - payment.refundedCents; const squareManaged = payment.method === "CARD_REFERENCE"; return <div className="payment-history" key={payment.id}><span className="payment-icon"><Banknote aria-hidden="true" size={17} /></span><span><strong><Money cents={payment.amountCents} /> · {squareManaged ? "Square card" : payment.method.toLowerCase()}{payment.isDeposit ? " · reservation deposit" : ""}</strong><small>{payment.receivedAt ? new Date(payment.receivedAt).toLocaleString() : "Recorded manually"}{payment.refundedCents ? <> · <Money cents={payment.refundedCents} /> refunded</> : ""}{squareManaged && available > 0 ? " · refund through Square Dashboard" : ""}</small></span>{canManage && available > 0 && !squareManaged && <button className="text-button" type="button" onClick={() => { setSelectedPayment(payment); setError(""); setModal("refund"); }}>Refund</button>}</div>; })}{selected.payments.length === 0 && <p className="quiet-copy">No payments have been recorded.</p>}</div>
                {canManage ? <RegistrationMealsHistory key={selected.id} eventId={eventId} registrationId={selected.id} /> : null}
                {(selected.adjustments.length > 0 || (canManage && activeFinancialStatuses.has(selected.status))) && (
                  <div>
                    <p className="eyebrow">Adjustments</p>
                    {selected.adjustments.map((adjustment) => (
                      <div className="payment-history" key={adjustment.id}>
                        <span className="payment-icon"><BadgePercent aria-hidden="true" size={17} /></span>
                        <span>
                          <strong>
                            {adjustment.amountCents < 0 ? "−" : "+"}<Money cents={Math.abs(adjustment.amountCents)} /> · {adjustmentKindLabels[adjustment.kind]}
                            {adjustment.promoCode ? ` ${adjustment.promoCode}` : ""}
                            {adjustment.attendeeName ? ` · ${adjustment.attendeeName}` : ""}
                            {adjustment.fundAward ? ` · from the scholarship fund${adjustment.fundAward.pledged && !adjustment.fundAward.settled ? " (pledged, not yet received)" : ""}` : ""}
                            {adjustment.reversesAdjustmentId ? " (reversal)" : adjustment.reversed ? " (reversed)" : ""}
                          </strong>
                          <small>{adjustment.reason} · {adjustment.createdBy} · {new Date(adjustment.createdAt).toLocaleDateString()}</small>
                        </span>
                        {canManage && adjustment.kind !== "MEAL" && adjustment.kind !== "ASSET" && adjustment.kind !== "SESSION_FEE" && !adjustment.reversesAdjustmentId && !adjustment.reversed && (activeFinancialStatuses.has(selected.status) || (selected.status === "CANCELLED" && adjustment.kind === "SCHOLARSHIP" && Boolean(adjustment.fundAward))) && (
                          <button className="text-button" type="button" onClick={() => { setSelectedAdjustment(adjustment); setError(""); setModal("reverse"); }}>Reverse</button>
                        )}
                      </div>
                    ))}
                    {selected.adjustments.length === 0 && <p className="quiet-copy">No scholarships, discounts, or corrections.</p>}
                    {canManage && activeFinancialStatuses.has(selected.status) && (
                      <button className="secondary-button full-button" type="button" onClick={() => { setError(""); setAdjustKind("SCHOLARSHIP"); setModal("adjust"); }}>
                        <BadgePercent aria-hidden="true" size={17} /> {wording.button}
                      </button>
                    )}
                  </div>
                )}
                {canManage && selected.balanceCents > 0 && activeFinancialStatuses.has(selected.status) && <button className="primary-button full-button" type="button" onClick={() => { setDepositFirst(false); setError(""); setModal("payment"); }}><Banknote aria-hidden="true" size={17} /> Record payment</button>}
                {!activeFinancialStatuses.has(selected.status) && <div className="inline-notice">This registration is {registrationStatusWords[selected.status].toLowerCase()}. New payments are disabled, but existing payment and refund history remains available.</div>}
              </div>
            ) : modal === "adjust" ? (
              <form className="form-stack" onChange={trackForm} onSubmit={saveAdjustment}>
                <div className="inline-notice">{selected.isDeferredOrganizationBilling ? `Current estimated ${selected.isGroup ? "amount" : "church amount"} ${formatCents(selected.totalAmountCents)}. ${selected.isGroup ? groupBillingFinalNote : churchBillingFinalNote}` : `Current total ${formatCents(selected.totalAmountCents)} · paid ${formatCents(selected.paidCents)} · balance ${formatCents(selected.balanceCents)}`}</div>
                <label>Type
                  <select name="adjustKind" value={adjustKind} onChange={(event) => { setAdjustKind(event.target.value as AdjustmentKind); setOverrideAttendeeId(""); setError(""); }}>
                    <option value="SCHOLARSHIP">{`Scholarship — ${wording.lowers}`}</option>
                    <option value="DISCOUNT">{`Discount — ${wording.lowers}`}</option>
                    <option value="PROMO_CODE">Promo code — apply an event code now</option>
                    <option value="CORRECTION">Correction — fix a wrong amount either way</option>
                    <option value="PRICE_OVERRIDE">Set this person&apos;s price — charge one person a different price</option>
                  </select>
                </label>
                {adjustKind === "PRICE_OVERRIDE" && (
                  <>
                    <label>Person
                      <select name="attendeeId" required value={overrideAttendeeId} onChange={(event) => { setOverrideAttendeeId(event.target.value); setError(""); }}>
                        <option value="">Choose a person</option>
                        {selected.attendees.map((attendee) => <option key={attendee.id} value={attendee.id}>{formatPersonName(attendee)}{typeof attendee.currentPriceCents !== "number" ? " (no per-person price on file)" : ""}</option>)}
                      </select>
                    </label>
                    {(() => {
                      const person = selected.attendees.find((attendee) => attendee.id === overrideAttendeeId);
                      if (!person) return null;
                      return typeof person.currentPriceCents !== "number"
                        ? <p className="quiet-copy">There is no per-person price on file for {formatPersonName(person)}. Use a discount or a correction instead.</p>
                        : <p className="quiet-copy">Current price for {formatPersonName(person)}: <strong><Money cents={person.currentPriceCents} /></strong>, with their discounts and corrections (not meals or items). The total changes by the difference.</p>;
                    })()}
                    <label>New price<input name="price" type="number" min="0" step="0.01" required /></label>
                  </>
                )}
                {adjustKind !== "PRICE_OVERRIDE" && selected.attendees.length > 1 && (
                  <label>For
                    <select name="attendeeId" defaultValue="">
                      <option value="">{adjustKind === "PROMO_CODE" ? "Whole registration" : "Whole registration (not one person)"}</option>
                      {selected.attendees.map((attendee) => <option key={attendee.id} value={attendee.id}>{attendee.firstName} {attendee.lastName}</option>)}
                    </select>
                    {adjustKind === "PROMO_CODE" && <small className="quiet-copy">Codes are per person: pick someone to price the code on their share only. Each person can have one code.</small>}
                  </label>
                )}
                {adjustKind === "PRICE_OVERRIDE" ? null : adjustKind === "PROMO_CODE" ? (
                  <label>Promo code<input name="code" maxLength={40} required autoComplete="off" placeholder="EARLYBIRD" />
                    <small className="quiet-copy">Checked against the price and the date they registered, and counts as one use of the code.</small>
                  </label>
                ) : (
                  <>
                    {adjustKind === "CORRECTION" && (
                      <label>Direction<select name="direction" defaultValue="LOWER"><option value="LOWER">{wording.lower}</option><option value="RAISE">{wording.raise}</option></select></label>
                    )}
                    <label>Amount<input name="amount" type="number" min="0.01" step="0.01" required /></label>
                    {adjustKind === "SCHOLARSHIP" && !selected.isDeferredOrganizationBilling && <ScholarshipFundAwardFields eventId={eventId} onEdited={setFundEdited} />}
                  </>
                )}
                <label>Reason<textarea name="reason" minLength={3} maxLength={500} rows={3} required placeholder="For example: WR26 scholarship approved by the committee" /></label>
                {error && <p className="form-error" role="alert">{error}</p>}
                <div className="form-actions"><button className="secondary-button" type="button" onClick={() => setModal("detail")}>Back</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving…" : "Save adjustment"}</button></div>
              </form>
            ) : modal === "reverse" ? (
              <form className="form-stack" onChange={trackForm} onSubmit={reverseAdjustment}>
                <div className="inline-notice">
                  This adds an opposite line of <Money cents={Math.abs(selectedAdjustment?.amountCents ?? 0)} />. The original stays on record.
                </div>
                <label>Reason<textarea name="reason" minLength={3} maxLength={500} rows={3} required placeholder="Why is this being reversed?" /></label>
                {error && <p className="form-error" role="alert">{error}</p>}
                <div className="form-actions"><button className="secondary-button" type="button" onClick={() => setModal("detail")}>Back</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving…" : "Reverse adjustment"}</button></div>
              </form>
            ) : modal === "payment" ? (
              <form className="form-stack" onChange={trackForm} onSubmit={recordPayment}><label>Amount<input name="amount" type="number" min="0.01" step="0.01" required defaultValue={(depositFirst && selected.deposit ? selected.deposit.dueCents : Math.max(selected.balanceCents, 0)) / 100} /></label>{selected.deposit && !selected.deposit.held && <label className="checkbox-row"><input name="isDeposit" type="checkbox" defaultChecked={depositFirst} /> This is the reservation deposit (holds the reservation)</label>}<label>Method<select name="method" defaultValue="CHECK"><option value="CHECK">Check</option><option value="CASH">Cash</option><option value="MANUAL">Other manual payment</option></select></label><label>Reference or note<input name="reference" maxLength={120} placeholder="Check number or staff note" /></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="form-actions"><button className="secondary-button" type="button" onClick={() => setModal("detail")}>Back</button><button className="primary-button" type="submit" disabled={saving}>{saving ? "Saving…" : "Record payment"}</button></div></form>
            ) : (
              <form className="form-stack" onChange={trackForm} onSubmit={reviewRefund}><div className="inline-notice">Refundable on this payment: <Money cents={(selectedPayment?.amountCents ?? 0) - (selectedPayment?.refundedCents ?? 0)} /></div><label>Refund amount<input name="amount" type="number" min="0.01" max={((selectedPayment?.amountCents ?? 0) - (selectedPayment?.refundedCents ?? 0)) / 100} step="0.01" required /></label><label>Reason<textarea name="reason" minLength={3} maxLength={300} rows={4} required placeholder="Why is this refund being recorded?" /></label>{error && <p className="form-error" role="alert">{error}</p>}<div className="form-actions"><button className="secondary-button" type="button" onClick={() => setModal("detail")}>Back</button><button className="primary-button" type="submit" disabled={saving}>Review refund</button></div></form>
            )}
          </section>
        </div>
      )}

      <ConfirmDialog
        busy={saving}
        busyLabel="Recording…"
        confirmLabel="Record this refund"
        error={refundReviewError}
        onCancel={cancelRefundReview}
        onConfirm={() => void confirmRefund()}
        open={Boolean(pendingRefund && selected && selectedPayment)}
        title="Confirm this refund"
      >
        {pendingRefund && selected && selectedPayment && (
          <RefundReviewFacts
            amountCents={pendingRefund.amountCents}
            reason={pendingRefund.reason}
            registrationLabel={`${selected.confirmationCode} · ${selected.accountHolder.firstName} ${selected.accountHolder.lastName}`}
            paymentAmountCents={selectedPayment.amountCents}
            paymentMethod={selectedPayment.method}
          />
        )}
      </ConfirmDialog>
    </section>
  );
}
