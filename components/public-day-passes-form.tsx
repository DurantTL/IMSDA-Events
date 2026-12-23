"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { EmailInput, emailBlockingMessage } from "@/components/email-input";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { HoneypotField } from "@/components/honeypot-field";
import { SecurityCheck, type SecurityCheckConfig, type SecurityCheckHandle } from "@/components/security-check/security-check";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { dateTimeInZone } from "@/lib/format-date-time";
import { DAY_PASS_BUYER_RETENTION_DAYS, formatDayPassDate, formatDayPassMoney, MAX_PER_TYPE_PER_ORDER } from "@/modules/day-passes/domain";
import styles from "./public-day-passes-form.module.css";

type PassOption = { id: string; name: string; validOn: string; priceCents: number; remaining: number };
type Confirmation = {
  confirmationCode: string; totalCents: number; holdExpiresAt: string; holdMinutes: number | null; timeZone: string;
  lines: Array<{ name: string; validOn: string; quantity: number; unitPriceCents: number; lineTotalCents: number }>;
};
type Errors = { items?: string; name?: string; email?: string };

/**
 * The public day pass order: a name, an email and a quantity for each pass, never a name per pass. It places an unpaid
 * order and shows the code to quote to the office; it takes no payment. Stock and every rule are the server's.
 */
export function PublicDayPassesForm({ eventSlug, eventName, passes, securityCheck = null }: {
  eventSlug: string; eventName: string; passes: PassOption[]; securityCheck?: SecurityCheckConfig;
}) {
  const check = useRef<SecurityCheckHandle>(null);
  const ids = useId();
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const [errors, setErrors] = useState<Errors>({});
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const confirmationHeading = useRef<HTMLHeadingElement>(null);
  // One key per basket: a retry of the same submission replays; a changed basket gets a new key.
  const requestKey = useRef<{ fingerprint: string; id: string } | null>(null);

  const firstOpenPass = passes.find((pass) => pass.remaining > 0)?.id;
  const chosen = passes.map((pass) => ({ pass, quantity: Number(quantities[pass.id] ?? 0) || 0 })).filter((entry) => entry.quantity > 0);
  const totalCents = chosen.reduce((sum, entry) => sum + entry.pass.priceCents * entry.quantity, 0);
  // Something typed or chosen and not yet sent: leaving the page asks first. Once the order is placed there is nothing to lose.
  useUnsavedChangesGuard(confirmation === null && (chosen.length > 0 || name.trim() !== "" || email.trim() !== ""));
  useEffect(() => { if (confirmation) confirmationHeading.current?.focus(); }, [confirmation]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: Errors = {};
    if (chosen.length === 0) next.items = firstOpenPass ? "Choose how many of at least one pass you want." : "No passes are available right now.";
    if (name.trim().length < 2) next.name = "Enter your name.";
    const emailProblem = email.trim() ? emailBlockingMessage("Email", email) : "Enter your email address.";
    if (emailProblem) next.email = emailProblem;
    setErrors(next);
    if (Object.keys(next).length > 0) {
      showSummary([
        ...(next.items ? [{ targetId: firstOpenPass ? `${ids}-qty` : null, message: firstOpenPass ? next.items : "No passes are available right now." }] : []),
        ...(next.name ? [{ targetId: `${ids}-name`, message: summaryMessage("Name", next.name) }] : []),
        ...(next.email ? [{ targetId: `${ids}-email-field`, message: summaryMessage("Email", next.email) }] : []),
      ]);
      return;
    }
    clearSummary();
    if (!check.current?.require("Place order")) return;
    const buyerName = name.trim();
    const buyerEmail = email.trim();
    const items = chosen.map((entry) => ({ typeId: entry.pass.id, quantity: entry.quantity }));
    const fingerprint = JSON.stringify([buyerName, buyerEmail.toLowerCase(), items]);
    if (requestKey.current?.fingerprint !== fingerprint) requestKey.current = { fingerprint, id: crypto.randomUUID() };
    setSubmitting(true);
    try {
      const response = await fetch(`/api/public/events/${encodeURIComponent(eventSlug)}/day-passes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...check.current?.headers() },
        body: JSON.stringify({ clientRequestId: requestKey.current.id, buyerName, buyerEmail, items, website }),
      });
      const result = await response.json().catch(() => ({}));
      check.current?.settle(result);
      if (!response.ok && check.current?.isRejection(result)) return;
      if (!response.ok) throw new Error(typeof result.message === "string" ? result.message : "Your order could not be placed.");
      setConfirmation(result.confirmation as Confirmation);
    } catch (caught) {
      check.current?.settle();
      showSummary([{ targetId: null, message: caught instanceof Error ? caught.message : "Your order could not be placed." }]);
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmation) {
    const holdEnds = dateTimeInZone(confirmation.holdExpiresAt, confirmation.timeZone);
    return (
      <div className={styles.fields} role="status">
        <h2 className={styles.confirmTitle} ref={confirmationHeading} tabIndex={-1}>Your order is held</h2>
        <p className={styles.lead}>Your order code is <span className={styles.code}>{confirmation.confirmationCode}</span>. Keep it: the office asks for it when you pay.</p>
        <ul className={styles.summary}>
          {confirmation.lines.map((line) => <li key={`${line.name}-${line.validOn}`}>{line.quantity} × {line.name}, {formatDayPassDate(line.validOn)}, {formatDayPassMoney(line.lineTotalCents)}</li>)}
        </ul>
        <p className={styles.total}><span>Total due</span><span>{formatDayPassMoney(confirmation.totalCents)}</span></p>
        <p className={styles.lead}>Nothing has been charged. Pay the {eventName} office with this code before {holdEnds}. After that your passes are released for others to buy, and you would need to order again.</p>
      </div>
    );
  }

  return (
    <form className={styles.fields} noValidate onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary action="placing your order" heading={summaryItems.every((item) => item.targetId === null) ? "Your order was not placed" : undefined} items={summaryItems} ref={summaryRef} />}
      <fieldset className={styles.group} aria-describedby={errors.items ? `${ids}-items` : undefined}>
        <legend className="sr-only">Passes</legend>
        <ul className={styles.list}>
          {passes.map((pass) => {
            const soldOut = pass.remaining === 0;
            const max = Math.min(MAX_PER_TYPE_PER_ORDER, pass.remaining);
            return (
              <li className={styles.pass} key={pass.id}>
                <div className={styles.passHead}>
                  <span className={styles.passName}>{pass.name}</span>
                  <span className={styles.passName}>{formatDayPassMoney(pass.priceCents)}</span>
                </div>
                <p className={styles.facts}>Valid {formatDayPassDate(pass.validOn)}</p>
                {soldOut ? <span className={styles.soldOut}>None available right now</span> : (
                  <label className={styles.quantity}>
                    <span>Quantity <small>({pass.remaining} available)</small><span className="sr-only"> of {pass.name}</span></span>
                    <input inputMode="numeric" max={max} min={0} onChange={(event) => setQuantities((current) => ({ ...current, [pass.id]: event.target.value }))} type="number" value={quantities[pass.id] ?? ""} placeholder="0" id={pass.id === firstOpenPass ? `${ids}-qty` : undefined} {...fieldErrorProps(`${ids}-items`, errors.items)} />
                  </label>
                )}
              </li>
            );
          })}
        </ul>
        <FieldError id={`${ids}-items`}>{errors.items}</FieldError>
      </fieldset>
      <p className={styles.total}><span>Total</span><span>{formatDayPassMoney(totalCents)}</span></p>
      <label>Your name
        <input autoComplete="name" id={`${ids}-name`} maxLength={120} name="buyerName" onChange={(event) => setName(event.target.value)} required value={name} {...fieldErrorProps(`${ids}-name-error`, errors.name)} />
        <FieldError id={`${ids}-name-error`}>{errors.name}</FieldError>
      </label>
      <label>Your email
        <EmailInput error={errors.email} errorId={`${ids}-email`} id={`${ids}-email-field`} label="Email" name="buyerEmail" onValueChange={setEmail} required showNow={Boolean(errors.email)} value={email} />
      </label>
      <p className={styles.facts}>We keep your name and email with this order, and delete them {DAY_PASS_BUYER_RETENTION_DAYS} days after the event ends. The order itself and its payment record stay.</p>
      <HoneypotField onChange={setWebsite} value={website} />
      <SecurityCheck action="registration" config={securityCheck} handleRef={check} />
      <SubmitButton label="Place order" submitting={submitting} submittingLabel="Placing order…" />
    </form>
  );
}
