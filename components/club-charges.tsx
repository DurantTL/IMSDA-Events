"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Ban, Copy, Link2, Mail, Plus } from "lucide-react";
import { EmailInput } from "@/components/email-input";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { conferenceDateFormat } from "@/modules/calendar/conference-format";
import { dollarsToCents } from "@/modules/club-ledger/domain";
import { CLUB_CHARGE_DESCRIPTION_MAX, clubChargeStatusLabels, clubChargeStatusTones } from "@/modules/club-payments/charge-domain";
import type { ClubChargesPage } from "@/modules/club-payments/charge-repository";
import { formatCents } from "@/modules/payments/format-cents";
import styles from "./club-charges.module.css";

/**
 * A club's Charges (#2094), for its director and deputy: make a charge (what for, amount, optional roster member, whether the
 * payer pays the card fee), copy its private pay link once, email it to one address, and cancel it while it is open. The pay
 * link is never read back: a lost link is replaced by a new one. The routes check the role and the feature again.
 */

async function send(url: string, body?: unknown) {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({})) as { message?: string; charge?: { payUrl: string }; link?: { payUrl: string } };
  if (!response.ok) throw new Error(result.message ?? "That could not be done.");
  return result;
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

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    setDone("");
    const cents = dollarsToCents(amount);
    if (!description.trim()) return setError(notSavedMessage("Enter what the charge is for."));
    if (cents === null || cents < 100) return setError(notSavedMessage("Enter an amount of at least 1.00, like 25.00."));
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
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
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

  return (
    <div className={styles.stack}>
      {page.canCreate ? (
        <form className={styles.panel} noValidate onSubmit={(event) => void create(event)}>
          <h3 className={styles.panelTitle}>Make a charge</h3>
          <div className={styles.field}>
            <label htmlFor="club-charge-what">What it is for</label>
            <input id="club-charge-what" maxLength={CLUB_CHARGE_DESCRIPTION_MAX} onChange={(event) => setDescription(event.target.value)} type="text" value={description} />
          </div>
          <div className={styles.row}>
            <div className={styles.field}>
              <label htmlFor="club-charge-amount">Amount</label>
              <input id="club-charge-amount" inputMode="decimal" onChange={(event) => setAmount(event.target.value)} type="text" value={amount} />
              <small>Your club&apos;s price, like 25.00.</small>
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
        <p className="inline-notice">New charges can be made once the conference has approved your Square connection.</p>
      )}
      <FormMessage message={error || done} tone={error ? "error" : "success"} />
      {page.charges.length === 0 ? (
        <p className={`inline-notice ${styles.empty}`}>No charges yet.</p>
      ) : (
        <ul className={styles.list}>
          {page.charges.map((charge) => (
            <li className={styles.charge} key={charge.id}>
              <h3 className={styles.title}>{charge.description}</h3>
              <span className={`status-chip ${clubChargeStatusTones[charge.status]}`}>{clubChargeStatusLabels[charge.status]}</span>
              <p className={styles.amount}>
                {formatCents(charge.amountCents)}
                {charge.payerPaysCardFee ? ` (payer total with card fee ${formatCents(charge.quote.totalCents)})` : " (club pays the card fee)"}
              </p>
              <p className={styles.meta}>{[charge.memberName ? `For ${charge.memberName}` : null, `Made ${day(charge.createdAt)}`, charge.paidAt ? `paid ${day(charge.paidAt)}` : null].filter(Boolean).join(", ")}</p>
              {charge.status === "OPEN" && (
                <>
                  {charge.paymentInProgress && <p className="inline-notice">A card payment is being confirmed. Cancelling is paused until it is.</p>}
                  <div className={styles.actions}>
                    <button aria-label={`Make a new pay link for ${charge.description}`} className="secondary-button" disabled={busy !== null} onClick={() => void newLink(charge.id)} type="button">
                      <Link2 aria-hidden="true" size={16} /> {busy === `link:${charge.id}` ? "Making…" : "New pay link"}
                    </button>
                    <button aria-label={`Email the pay link for ${charge.description}`} className="secondary-button" onClick={() => { setEmailFor(emailFor === charge.id ? null : charge.id); setEmailTo(""); }} type="button">
                      <Mail aria-hidden="true" size={16} /> Email link
                    </button>
                    <button aria-label={`Cancel ${charge.description}`} className="secondary-button" disabled={busy !== null || charge.paymentInProgress} onClick={() => setCancelId(charge.id)} type="button">
                      <Ban aria-hidden="true" size={16} /> Cancel charge
                    </button>
                  </div>
                  {linkBox(charge.id)}
                  {emailFor === charge.id && (
                    <form className={styles.form} noValidate onSubmit={(event) => void email(event, charge.id)}>
                      <div className={styles.field}>
                        <label htmlFor={`club-charge-email-${charge.id}`}>Send the link to</label>
                        <EmailInput autoComplete="off" id={`club-charge-email-${charge.id}`} label="Email" onValueChange={setEmailTo} value={emailTo} />
                        <small>It is sent in your club&apos;s name and makes a new link, so a link you copied earlier stops working.</small>
                      </div>
                      <div className={styles.actions}>
                        <SubmitButton icon={<Mail aria-hidden="true" size={16} />} label="Send link" submitting={busy === `email:${charge.id}`} submittingLabel="Sending…" />
                      </div>
                    </form>
                  )}
                </>
              )}
            </li>
          ))}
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
    </div>
  );
}
