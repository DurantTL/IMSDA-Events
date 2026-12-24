"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Plus } from "lucide-react";
import { EmailInput } from "@/components/email-input";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { Money } from "@/components/exact-value";
import { addDays, formatLongDate } from "@/modules/calendar/domain";
import { dollarsToCents } from "@/modules/club-ledger/domain";
import { CLUB_CHARGE_DESCRIPTION_MAX } from "@/modules/club-payments/charge-domain";
import { createClubPaymentPlanSchema, PLAN_DUE_DAYS_MAX, PLAN_PART_MIN_CENTS, PLAN_PARTS_MAX, PLAN_PARTS_MIN, splitPlanTotal } from "@/modules/club-payments/plan-domain";
import styles from "./club-charges.module.css";

/**
 * Makes a payment plan (#2289): a total split into equal dated payments, shown before saving. The server splits the total
 * again with the same function and checks every rule.
 */

type Errors = Record<string, string | undefined>;

const PART_COUNTS = Array.from({ length: PLAN_PARTS_MAX - PLAN_PARTS_MIN + 1 }, (_, index) => PLAN_PARTS_MIN + index);
const fieldId = (key: string) => `club-plan-${key.replace(".", "-")}`;
const labelFor = (key: string) => key.startsWith("dueDates.")
  ? `Due date for payment ${Number(key.split(".")[1]) + 1}`
  : ({ description: "What the plan is for", totalCents: "Total", payerEmail: "Payer's email" } as Record<string, string>)[key] ?? "Payment plan";

export function ClubPaymentPlanForm({ organizationId, roster, today, autopay }: { organizationId: string; roster: { id: string; name: string }[]; today: string; autopay?: { available: boolean; needsReconnect: boolean } }) {
  const router = useRouter();
  const [description, setDescription] = useState("");
  const [total, setTotal] = useState("");
  const [count, setCount] = useState(PLAN_PARTS_MIN);
  const [dates, setDates] = useState<string[]>([]);
  const [email, setEmail] = useState("");
  const [rosterMemberId, setRosterMemberId] = useState("");
  const [payerPaysCardFee, setPayerPaysCardFee] = useState(true);
  const [autopayOffered, setAutopayOffered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField } = useFormErrorSummary();
  useUnsavedChangesGuard(description !== "" || total !== "" || email !== "" || rosterMemberId !== "" || autopayOffered || dates.some(Boolean), "You have an unsaved payment plan. Leave this page and discard it?");

  const cents = dollarsToCents(total);
  const latest = addDays(today, PLAN_DUE_DAYS_MAX);
  const preview = cents !== null && cents >= PLAN_PART_MIN_CENTS * count ? splitPlanTotal(cents, count) : null;

  function changed(key: string) {
    setErrors((current) => ({ ...current, [key]: undefined }));
    clearField(fieldId(key));
  }

  /** Clears the due dates from `first` on: a date's error can depend on the dates before it. */
  function datesChanged(first: number) {
    for (let index = first; index < PLAN_PARTS_MAX; index += 1) changed(`dueDates.${index}`);
  }

  function report(found: Errors) {
    setErrors(found);
    showSummary(Object.entries(found).map(([key, message]) => ({ targetId: fieldId(key), message: summaryMessage(labelFor(key), message!) })));
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    setError("");
    setDone("");
    clearSummary();
    const body = {
      description,
      totalCents: cents ?? Number.NaN,
      payerPaysCardFee,
      rosterMemberId,
      payerEmail: email,
      autopayOffered: Boolean(autopay?.available) && autopayOffered,
      dueDates: Array.from({ length: count }, (_, index) => dates[index] ?? ""),
    };
    const checked = createClubPaymentPlanSchema.safeParse(body);
    const found: Errors = {};
    for (const issue of checked.success ? [] : checked.error.issues) found[issue.path.join(".")] ??= issue.message;
    if (body.dueDates[0] && body.dueDates[0] < today) found["dueDates.0"] ??= "The first due date can't be in the past.";
    body.dueDates.forEach((date, index) => {
      if (date > latest) found[`dueDates.${index}`] ??= "Due dates must be within one year from today.";
    });
    if (Object.keys(found).length > 0) {
      report(found);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/card-payments/plans`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
      setDescription("");
      setTotal("");
      setDates([]);
      setEmail("");
      setRosterMemberId("");
      setPayerPaysCardFee(true);
      setAutopayOffered(false);
      setDone("Saved. Each pay link is emailed on the morning of its due date.");
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.panel} noValidate onSubmit={(event) => void create(event)}>
      {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
      <h3 className={styles.panelTitle}>Payment plan</h3>
      <div className={styles.field}>
        <label htmlFor={fieldId("description")}>What the plan is for</label>
        <input id={fieldId("description")} maxLength={CLUB_CHARGE_DESCRIPTION_MAX} onChange={(event) => { setDescription(event.target.value); changed("description"); }} type="text" value={description} {...fieldErrorProps(`${fieldId("description")}-error`, errors.description)} />
        <FieldError id={`${fieldId("description")}-error`}>{errors.description}</FieldError>
      </div>
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={fieldId("totalCents")}>Total</label>
          <input id={fieldId("totalCents")} inputMode="decimal" onChange={(event) => { setTotal(event.target.value); changed("totalCents"); }} type="text" value={total} {...fieldErrorProps(`${fieldId("totalCents")}-error`, errors.totalCents, `${fieldId("totalCents")}-help`)} />
          <small className={styles.help} id={`${fieldId("totalCents")}-help`}>Each payment must be at least $10.00.</small>
          <FieldError id={`${fieldId("totalCents")}-error`}>{errors.totalCents}</FieldError>
        </div>
        <div className={styles.field}>
          <label htmlFor="club-plan-count">Number of payments</label>
          <select id="club-plan-count" onChange={(event) => { setCount(Number(event.target.value)); changed("totalCents"); datesChanged(0); }} value={count}>
            {PART_COUNTS.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
      </div>
      <div className={styles.row}>
        {Array.from({ length: count }, (_, index) => {
          const key = `dueDates.${index}`;
          return (
            <div className={styles.field} key={key}>
              <label htmlFor={fieldId(key)}>{`Due date, payment ${index + 1}`}</label>
              <input id={fieldId(key)} max={latest} min={index === 0 ? today : dates[index - 1] || today} onChange={(event) => { setDates((current) => { const next = [...current]; next[index] = event.target.value; return next; }); datesChanged(index); }} type="date" value={dates[index] ?? ""} {...fieldErrorProps(`${fieldId(key)}-error`, errors[key])} />
              <FieldError id={`${fieldId(key)}-error`}>{errors[key]}</FieldError>
            </div>
          );
        })}
      </div>
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={fieldId("payerEmail")}>Payer&apos;s email</label>
          <EmailInput autoComplete="off" id={fieldId("payerEmail")} label="Email" onValueChange={(value) => { setEmail(value); changed("payerEmail"); }} value={email} error={errors.payerEmail ?? ""} errorId={`${fieldId("payerEmail")}-error`} />
        </div>
        <div className={styles.field}>
          <label htmlFor="club-plan-member">For (optional)</label>
          <select id="club-plan-member" onChange={(event) => setRosterMemberId(event.target.value)} value={rosterMemberId}>
            <option value="">No one in particular</option>
            {roster.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </select>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={payerPaysCardFee} onChange={(event) => setPayerPaysCardFee(event.target.checked)} type="checkbox" />
        <span>The payer pays the card fee on each payment. They see it added before they pay.</span>
      </label>
      {autopay?.available && (
        <label className={styles.check}>
          <input checked={autopayOffered} onChange={(event) => setAutopayOffered(event.target.checked)} type="checkbox" />
          <span>Offer automatic card charges. While paying one payment, the payer may choose to have the later ones charged on their due dates.</span>
        </label>
      )}
      {autopay?.needsReconnect && <p className="inline-notice">To offer automatic card charges, disconnect Square on the <Link href={`/account/clubs/${organizationId}/card-payments`}>Card payments page</Link> and connect it again. The conference has to approve the new connection. Pay links keep working until then.</p>}
      {preview && (
        <ol aria-label="The payments" className={styles.parts}>
          {preview.map((amount, index) => (
            <li key={index}><span>{`Payment ${index + 1} of ${count}: `}</span><Money cents={amount} /><span>{dates[index] ? `, due ${formatLongDate(dates[index]!)}` : ""}</span></li>
          ))}
        </ol>
      )}
      <div className={styles.actions}>
        <SubmitButton icon={<Plus aria-hidden="true" size={16} />} label="Make payment plan" submitting={busy} submittingLabel="Saving…" />
      </div>
      <FormMessage message={error || done} tone={error ? "error" : "success"} />
    </form>
  );
}
