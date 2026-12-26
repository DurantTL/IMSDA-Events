"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Ban, Copy, Link2, Mail, Plus } from "lucide-react";
import { EmailInput } from "@/components/email-input";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";
import { dollarsToCents } from "@/modules/club-ledger/domain";
import { CLUB_CHARGE_DESCRIPTION_MAX, clubChargeRefundLabels, clubChargeStatusLabels, clubChargeStatusTones } from "@/modules/club-payments/charge-domain";
import { clubPaymentProviderLabels } from "@/modules/club-payments/domain";
import { formatCents } from "@/modules/payments/format-cents";
import type { ClubChargeRow, ClubChargesPage, ClubPaymentPlanRow, PlanEmailStatus } from "@/modules/club-payments/charge-repository";
import type { PartAutoState, PlanAutopayView } from "@/modules/club-payments/autopay-repository";
import { ClubPaymentPlanForm } from "@/components/club-payment-plan-form";
import { formatLongDate } from "@/modules/calendar/domain";
import { EmailValue, ExactValue, Money } from "@/components/exact-value";
import styles from "./club-charges.module.css";

/**
 * A club's Charges (#2094), for its director and deputy: make a charge (what for, amount, optional roster member, whether the
 * payer pays the card fee), copy its private pay link once, email it to one address, and cancel it while it is open. The pay
 * link is never read back: a lost link is replaced by a new one. The routes check the role and the feature again.
 */

type Issue = { path?: unknown[]; message?: string };

class RequestError extends Error {
  constructor(message: string, readonly issues: Issue[] = []) {
    super(message);
  }
}

async function send(url: string, body?: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({})) as { message?: string; issues?: Issue[]; charge?: { payUrl: string }; link?: { payUrl: string }; cancelled?: number; leftAlone?: number };
  if (!response.ok) throw new RequestError(result.message ?? "That could not be done.", result.issues);
  return result;
}

type FieldKey = "description" | "amount";
const FIELD_LABELS: Record<FieldKey, string> = { description: "What it is for", amount: "Amount" };
/** The server names the amount `amountCents`; the form calls it `amount`. */
const SERVER_FIELD: Record<string, FieldKey> = { amountCents: "amount" };
const fieldId = (key: FieldKey) => `club-charge-${key === "description" ? "what" : "amount"}`;

/** What the director is told about each automatically charged part still unpaid (#2366). */
const AUTO_PART_COPY: Record<PartAutoState, string> = {
  SCHEDULED: "Will be charged automatically",
  RETRYING: "The card was refused. It will be tried once more.",
  GAVE_UP: "Will not be charged automatically. The payer is sent a pay link.",
  UNCONFIRMED: "An automatic charge was sent and is not confirmed yet. It is not sent again. Check your payment account before asking the payer to pay another way.",
};

function autopayLine(autopay: PlanAutopayView | null): string {
  if (!autopay) return "Automatic charges are offered. The payer has not turned them on.";
  if (autopay.paused) return "Automatic charges are switched off, so the card is not being charged. Pay links are emailed.";
  if (autopay.status === "ACTIVE") return `Charges automatically${autopay.cardLabel ? ` to ${autopay.cardLabel}` : ""}.`;
  const why: Record<string, string> = { PAYER: "by the payer", DIRECTOR: "by the club", PLAN_CANCELLED: "when the plan was cancelled", DISCONNECTED: "when the payment account was disconnected", COMPLETED: "because nothing is left to charge" };
  return `Automatic charges stopped ${why[autopay.stopReason ?? ""] ?? ""}${autopay.stoppedAt ? ` on ${day(autopay.stoppedAt)}` : ""}.`.replace("  ", " ");
}

const day = (value: string) => conferenceDateFormat({ dateStyle: "medium" }).format(new Date(value));

export function ClubCharges({ organizationId, page }: { organizationId: string; page: ClubChargesPage }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/card-payments/charges`;
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [rosterMemberId, setRosterMemberId] = useState("");
  const [payerPaysCardFee, setPayerPaysCardFee] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  /** The one link shown right now (made or replaced), and which charge it is for. Never stored. */
  const [shown, setShown] = useState<{ chargeId: string | null; payUrl: string } | null>(null);
  const [emailFor, setEmailFor] = useState<string | null>(null);
  const [emailTo, setEmailTo] = useState("");
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelPlanId, setCancelPlanId] = useState<string | null>(null);
  /** The result of cancelling a plan's unpaid payments, shown by that plan. */
  const [planResult, setPlanResult] = useState<{ planId: string; message: string } | null>(null);
  const [stopPlanId, setStopPlanId] = useState<string | null>(null);
  // The button that was used goes away with the unpaid parts, so keyboard focus moves to the result. This runs after the
  // dialog has given focus back.
  const planResultRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (planResult) planResultRef.current?.focus();
  }, [planResult]);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  // An address only counts while its email form is still on screen.
  const allCharges = [...page.charges, ...page.plans.flatMap((plan) => plan.parts)];
  const emailFormOpen = emailFor !== null && allCharges.some((charge) => charge.id === emailFor && !charge.paymentInProgress);
  const dirty = description !== "" || amount !== "" || rosterMemberId !== "" || (emailFormOpen && emailTo !== "");
  useUnsavedChangesGuard(dirty, "You have an unsaved charge or email address. Leave this page and discard it?");

  function setField(key: FieldKey, value: string) {
    if (key === "description") setDescription(value);
    else setAmount(value);
    setFieldErrors((current) => ({ ...current, [key]: undefined }));
    clearSummaryField(fieldId(key));
  }

  function report(found: Partial<Record<FieldKey, string>>) {
    setFieldErrors(found);
    showSummary((Object.keys(found) as FieldKey[]).map((key) => ({ targetId: fieldId(key), message: summaryMessage(FIELD_LABELS[key], found[key]!) })));
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    setDone("");
    clearSummary();
    const cents = dollarsToCents(amount);
    const found: Partial<Record<FieldKey, string>> = {};
    if (!description.trim()) found.description = "Enter what the charge is for.";
    if (cents === null || cents < 100) found.amount = "Enter an amount of at least 1.00, like 25.00.";
    if (Object.keys(found).length > 0) {
      report(found);
      return;
    }
    setFieldErrors({});
    setBusy("create");
    try {
      const result = await send(base, { description, amountCents: cents, payerPaysCardFee, rosterMemberId });
      setShown({ chargeId: null, payUrl: result.charge?.payUrl ?? "" });
      setDescription("");
      setAmount("");
      setRosterMemberId("");
      setPayerPaysCardFee(true);
      setDone("Saved. Copy the pay link below now: it is shown only this once.");
      router.refresh();
    } catch (caught) {
      const mapped: Partial<Record<FieldKey, string>> = {};
      if (caught instanceof RequestError) {
        for (const issue of caught.issues) {
          const name = issue.path?.[0];
          const key = typeof name === "string" ? (SERVER_FIELD[name] ?? (name in FIELD_LABELS ? (name as FieldKey) : undefined)) : undefined;
          if (key && !mapped[key]) mapped[key] = issue.message ?? "Check this field.";
        }
      }
      if (Object.keys(mapped).length > 0) report(mapped);
      else setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(null);
    }
  }

  async function newLink(chargeId: string) {
    setError("");
    setDone("");
    setBusy(`link:${chargeId}`);
    try {
      const result = await send(`${base}/${encodeURIComponent(chargeId)}/link`);
      setShown({ chargeId, payUrl: result.link?.payUrl ?? "" });
      setDone("Here is the new pay link. The earlier link no longer works.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(null);
    }
  }

  async function email(event: FormEvent, chargeId: string) {
    event.preventDefault();
    setError("");
    setDone("");
    setBusy(`email:${chargeId}`);
    try {
      await send(`${base}/${encodeURIComponent(chargeId)}/email`, { recipientEmail: emailTo });
      setEmailFor(null);
      setEmailTo("");
      setShown(null);
      setDone("Sent. The link was emailed in your club's name. Any link you copied earlier no longer works.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(null);
    }
  }

  async function cancel(chargeId: string) {
    setError("");
    setBusy(`cancel:${chargeId}`);
    try {
      await send(`${base}/${encodeURIComponent(chargeId)}/cancel`);
      setCancelId(null);
      setShown(null);
      setDone("Cancelled. The pay link no longer works.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(null);
    }
  }

  async function cancelPlan(planId: string) {
    setError("");
    setDone("");
    setPlanResult(null);
    setBusy(`cancel:${planId}`);
    try {
      const response = await send(`${base.replace(/charges$/, "plans")}/${encodeURIComponent(planId)}/cancel`);
      setCancelPlanId(null);
      setShown(null);
      setPlanResult({
        planId,
        message: response.leftAlone
          ? `Cancelled ${response.cancelled} unpaid ${response.cancelled === 1 ? "payment" : "payments"}. ${response.leftAlone} ${response.leftAlone === 1 ? "has" : "have"} a card payment being confirmed and ${response.leftAlone === 1 ? "was" : "were"} left as it is. Check again in a few minutes.`
          : "Cancelled the unpaid payments. Their pay links no longer work.",
      });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(null);
    }
  }

  async function stopAutopay(planId: string) {
    setError("");
    setDone("");
    setPlanResult(null);
    setBusy(`stop:${planId}`);
    try {
      await send(`${base.replace(/charges$/, "plans")}/${encodeURIComponent(planId)}/autopay/stop`);
      setStopPlanId(null);
      setPlanResult({ planId, message: "Stopped automatic charges. Pay links are emailed for the payments still to come. A charge already sent may still go through." });
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be done.");
    } finally {
      setBusy(null);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setDone("Copied.");
    } catch {
      setError("Your browser would not copy it. Select the link and copy it by hand.");
    }
  }

  const linkBox = (chargeId: string | null) => shown && shown.chargeId === chargeId ? (
    <div className={styles.linkBox}>
      <p className={styles.linkText}>{shown.payUrl}</p>
      <div className={styles.actions}>
        <button className="secondary-button" onClick={() => void copy(shown.payUrl)} type="button"><Copy aria-hidden="true" size={16} /> Copy link</button>
      </div>
    </div>
  ) : null;

  /** One charge, or one part of a plan: the same amounts, status and actions. `name` tells the action buttons apart. */
  const chargeItem = (charge: ClubChargeRow, heading: ReactNode, name = charge.description, note: ReactNode = null) => (
    <li className={styles.charge} key={charge.id}>
      {heading}
      <span className={`status-chip ${styles.chip} ${charge.refundState === "FULL" ? "neutral" : clubChargeStatusTones[charge.status]}`}>{charge.refundState === "FULL" ? clubChargeRefundLabels.FULL : clubChargeStatusLabels[charge.status]}</span>
      <p className={styles.amount}>
        <Money cents={charge.amountCents} />
        {charge.payerPaysCardFee ? <> (payer total with card fee <Money cents={charge.quote.totalCents} />)</> : " (club pays the card fee)"}
      </p>
      <p className={styles.meta}>{charge.memberName ? <>For <ExactValue>{charge.memberName}</ExactValue>, </> : null}{[`Made ${day(charge.createdAt)}`, charge.paidAt ? `paid ${day(charge.paidAt)}` : null, charge.refundState !== "NONE" ? `${charge.refundState === "FULL" ? "refunded" : "partly refunded"} ${formatCents(charge.refundedCents)}${charge.refundedAt ? ` on ${day(charge.refundedAt)}` : ""}` : null].filter(Boolean).join(", ")}</p>
      {note}
      {charge.status === "OPEN" && (
        <>
          {charge.paymentInProgress && <p className="inline-notice">A card payment is being confirmed. Cancelling, new links and emailing the link are paused until it is.</p>}
          <div className={styles.actions}>
            <button aria-label={`Make a new pay link for ${name}`} className="secondary-button" disabled={busy !== null || charge.paymentInProgress} onClick={() => void newLink(charge.id)} type="button">
              <Link2 aria-hidden="true" size={16} /> {busy === `link:${charge.id}` ? "Making…" : "New pay link"}
            </button>
            <button aria-label={`Email the pay link for ${name}`} className="secondary-button" disabled={charge.paymentInProgress} onClick={() => { setEmailFor(emailFor === charge.id ? null : charge.id); setEmailTo(""); }} type="button">
              <Mail aria-hidden="true" size={16} /> Email link
            </button>
            <button aria-label={`Cancel ${name}`} className="secondary-button" disabled={busy !== null || charge.paymentInProgress} onClick={() => setCancelId(charge.id)} type="button">
              <Ban aria-hidden="true" size={16} /> Cancel charge
            </button>
          </div>
          {linkBox(charge.id)}
          {emailFor === charge.id && !charge.paymentInProgress && (
            <form className={styles.form} noValidate onSubmit={(event) => void email(event, charge.id)}>
              <div className={styles.field}>
                <label htmlFor={`club-charge-email-${charge.id}`}>Send the link to</label>
                <EmailInput autoComplete="off" id={`club-charge-email-${charge.id}`} label="Email" onValueChange={setEmailTo} value={emailTo} />
                <small className={styles.help}>It is sent in your club&apos;s name and makes a new link, so a link you copied earlier stops working.</small>
              </div>
              <div className={styles.actions}>
                <SubmitButton icon={<Mail aria-hidden="true" size={16} />} label="Send link" submitting={busy === `email:${charge.id}`} submittingLabel="Sending…" />
              </div>
            </form>
          )}
        </>
      )}
    </li>
  );

  const emailLine = (email: PlanEmailStatus | null, what: "Link" | "Reminder", open: boolean) => {
    if (!email) return null;
    // Nothing to fix on a part that is paid or cancelled.
    if (email.state === "UNDELIVERED") {
      return open ? <p className="inline-notice error">{`The ${what === "Link" ? "link" : "reminder"} email couldn't be delivered. Use Email link to send it to another address. To change the address for later payments, cancel the unpaid payments and make a new plan.`}</p> : null;
    }
    if (email.state === "NOT_RECORDED") return <p className={styles.meta}>{`${what} email of ${day(email.at)}: delivery no longer recorded`}</p>;
    return <p className={styles.meta}>{email.state === "QUEUED" ? `${what} email queued` : `${what} emailed ${day(email.at)}`}</p>;
  };

  const planItem = (plan: ClubPaymentPlanRow) => (
    <li className={styles.plan} key={plan.id}>
      <h4 className={styles.title}>{plan.description}</h4>
      <p className={styles.amount}>
        <span>Paid </span><Money cents={plan.paidCents} /><span>, left </span><Money cents={plan.leftCents} /><span> of </span><Money cents={plan.totalCents} />
        {plan.refundedCents > 0 ? <><span>, refunded </span><Money cents={plan.refundedCents} /></> : null}
      </p>
      <p className={styles.meta}>
        {plan.memberName ? <><span>For </span><ExactValue>{plan.memberName}</ExactValue><span>, </span></> : null}
        <span>{`Made ${day(plan.createdAt)}`}</span>
        {plan.payerEmail ? <><span>, emails go to </span><EmailValue address={plan.payerEmail} /></> : null}
        {plan.cancelledAt ? <span>{`, unpaid payments cancelled ${day(plan.cancelledAt)}`}</span> : null}
      </p>
      {plan.autopayOffered && <p className={styles.meta}>{autopayLine(plan.autopay ?? null)}</p>}
      <ol className={styles.list}>
        {plan.parts.map((part) => {
          const auto = plan.autopay?.parts[part.id];
          const label = `Payment ${part.sequence} of ${plan.partCount}`;
          return chargeItem(part, <h5 className={styles.title}>{`${label}, due ${formatLongDate(part.dueDate)}`}</h5>, `${label} for ${plan.description}`, <>{auto ? <p className={auto === "GAVE_UP" || auto === "UNCONFIRMED" ? "inline-notice error" : styles.meta}>{AUTO_PART_COPY[auto]}</p> : null}{emailLine(part.dueEmail, "Link", part.status === "OPEN")}{emailLine(part.reminderEmail, "Reminder", part.status === "OPEN")}</>);
        })}
      </ol>
      {plan.parts.some((part) => part.status === "OPEN") && (
        <div className={styles.actions}>
          <button aria-label={`Cancel unpaid payments for ${plan.description}`} className="secondary-button" disabled={busy !== null} onClick={() => setCancelPlanId(plan.id)} type="button">
            <Ban aria-hidden="true" size={16} /> Cancel unpaid payments
          </button>
        </div>
      )}
      {plan.autopay?.status === "ACTIVE" && (
        <div className={styles.actions}>
          <button aria-label={`Stop automatic charges for ${plan.description}`} className="secondary-button" disabled={busy !== null} onClick={() => setStopPlanId(plan.id)} type="button">
            <Ban aria-hidden="true" size={16} /> Stop automatic charges
          </button>
        </div>
      )}
      {planResult?.planId === plan.id && (
        <div ref={planResultRef} tabIndex={-1}>
          <FormMessage message={planResult.message} tone="success" />
        </div>
      )}
    </li>
  );

  return (
    <div className={styles.stack}>
      {page.canCreate ? (
        <form className={styles.panel} noValidate onSubmit={(event) => void create(event)}>
          {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
          <h3 className={styles.panelTitle}>Make a charge</h3>
          <div className={styles.field}>
            <label htmlFor="club-charge-what">What it is for</label>
            <input id="club-charge-what" maxLength={CLUB_CHARGE_DESCRIPTION_MAX} onChange={(event) => setField("description", event.target.value)} type="text" value={description} {...fieldErrorProps("club-charge-what-error", fieldErrors.description)} />
            <FieldError id="club-charge-what-error">{fieldErrors.description}</FieldError>
          </div>
          <div className={styles.row}>
            <div className={styles.field}>
              <label htmlFor="club-charge-amount">Amount</label>
              <input id="club-charge-amount" inputMode="decimal" onChange={(event) => setField("amount", event.target.value)} type="text" value={amount} {...fieldErrorProps("club-charge-amount-error", fieldErrors.amount, "club-charge-amount-help")} />
              <small className={styles.help} id="club-charge-amount-help">Your club&apos;s price, like 25.00.</small>
              <FieldError id="club-charge-amount-error">{fieldErrors.amount}</FieldError>
            </div>
            <div className={styles.field}>
              <label htmlFor="club-charge-member">For (optional)</label>
              <select id="club-charge-member" onChange={(event) => setRosterMemberId(event.target.value)} value={rosterMemberId}>
                <option value="">No one in particular</option>
                {page.roster.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
              </select>
            </div>
          </div>
          <label className={styles.check}>
            <input checked={payerPaysCardFee} onChange={(event) => setPayerPaysCardFee(event.target.checked)} type="checkbox" />
            <span>The payer pays the card fee. Your club receives the full amount; the payer sees the fee added before they pay.</span>
          </label>
          <div className={styles.actions}>
            <SubmitButton icon={<Plus aria-hidden="true" size={16} />} label="Make charge" submitting={busy === "create"} submittingLabel="Saving…" />
          </div>
          {linkBox(null)}
        </form>
      ) : (
        <p className="inline-notice">New charges can be made once the conference has approved your {page.provider ? clubPaymentProviderLabels[page.provider] : "payment"} connection.</p>
      )}
      {page.canCreate && <ClubPaymentPlanForm autopay={page.autopay} organizationId={organizationId} roster={page.roster} today={page.today} />}
      <FormMessage message={error || done} tone={error ? "error" : "success"} />
      {page.plans.length > 0 && (
        <>
          <h3 className={styles.panelTitle}>Payment plans</h3>
          <ul className={styles.list}>{page.plans.map(planItem)}</ul>
        </>
      )}
      <h3 className={styles.panelTitle}>Single charges</h3>
      {page.charges.length === 0 ? (
        <p className={`inline-notice ${styles.empty}`}>No charges yet.</p>
      ) : (
        <ul className={styles.list}>
          {page.charges.map((charge) => chargeItem(charge, <h4 className={styles.title}>{charge.description}</h4>))}
        </ul>
      )}
      <ConfirmDialog
        busy={busy?.startsWith("cancel:") ?? false}
        busyLabel="Cancelling…"
        confirmLabel="Cancel charge"
        destructive
        error={error}
        onCancel={() => setCancelId(null)}
        onConfirm={() => { if (cancelId) void cancel(cancelId); }}
        open={cancelId !== null}
        title="Cancel this charge?"
      >
        <p>The pay link stops working right away. Nothing has been charged. The change is recorded.</p>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy?.startsWith("cancel:") ?? false}
        busyLabel="Cancelling…"
        confirmLabel="Cancel unpaid payments"
        destructive
        error={error}
        onCancel={() => setCancelPlanId(null)}
        onConfirm={() => { if (cancelPlanId) void cancelPlan(cancelPlanId); }}
        open={cancelPlanId !== null}
        title="Cancel the unpaid payments?"
      >
        <p>Their pay links stop working and no more emails are sent. Payments already made stay paid. The change is recorded.</p>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy?.startsWith("stop:") ?? false}
        busyLabel="Stopping…"
        confirmLabel="Stop automatic charges"
        destructive
        error={error}
        onCancel={() => setStopPlanId(null)}
        onConfirm={() => { if (stopPlanId) void stopAutopay(stopPlanId); }}
        open={stopPlanId !== null}
        title="Stop automatic charges?"
      >
        <p>The saved card is not charged again for this plan. Pay links are emailed for the payments still to come. A charge already sent may still go through. The change is recorded.</p>
      </ConfirmDialog>
    </div>
  );
}
