"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Ban, Banknote, Pencil, Receipt, Save } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Money, ExactValue } from "@/components/exact-value";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { GetFilterForm } from "@/components/get-filter-form";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { formatPersonName } from "@/lib/person-name";
import { CLUB_LEDGER_VOID_REASON_MAX, centsToDollarsText, dollarsToCents } from "@/modules/club-ledger/domain";
import {
  CLUB_DUES_CHECK_NUMBER_MAX,
  CLUB_DUES_MEMBER_TYPES,
  CLUB_DUES_METHODS,
  clubDuesMemberTypeLabels,
  clubDuesMethodLabels,
  duesStatusLabels,
  filterDuesRows,
  type ClubDuesFilter,
  type ClubDuesMemberType,
  type ClubDuesMethod,
  type DuesPaymentView,
  type DuesRowView,
} from "@/modules/club-ledger/dues-domain";
import type { ClubDuesPageView } from "@/modules/club-ledger/dues-repository";
import { formatCents } from "@/modules/payments/format-cents";
import styles from "./club-dues.module.css";

/**
 * The Dues page's body (#1693, piece 2): the club year's dues amounts, who has paid and who still owes, a "who still owes"
 * filter, a payment form for each member (a payment is a ledger line), and each member's own amount. Amounts are typed as
 * dollars. The routes check the role and the feature again and record every change.
 */

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "short", day: "numeric" });

class RequestError extends Error {
  constructor(message: string, readonly issues: Array<{ path?: unknown[]; message?: string }> = []) {
    super(message);
  }
}

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const result = await response.json().catch(() => ({})) as { message?: string; issues?: Array<{ path?: unknown[]; message?: string }> };
  if (!response.ok) throw new RequestError(result.message ?? "That could not be saved.", result.issues);
}

/** A key made once for each payment the form sends, so pressing the button twice, or a retry, adds one line. */
function newPaymentKey() {
  const random = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  return random.replace(/[^A-Za-z0-9_-]/g, "");
}

/** Field problems from the server, by the form's own field names. */
function serverProblems<K extends string>(caught: unknown, map: (path: unknown[]) => K | undefined): Partial<Record<K, string>> {
  const mapped: Partial<Record<K, string>> = {};
  if (caught instanceof RequestError) {
    for (const issue of caught.issues) {
      const key = map(issue.path ?? []);
      if (key && !mapped[key]) mapped[key] = issue.message ?? "Check this field.";
    }
  }
  return mapped;
}

const baseUrl = (organizationId: string) => `/api/attendee/clubs/${encodeURIComponent(organizationId)}/ledger/dues`;

/* ---------- The club's dues amounts ---------- */

type SettingKey = "default" | ClubDuesMemberType;
const settingLabel = (key: SettingKey) => key === "default" ? "Dues for everyone" : `Dues for ${clubDuesMemberTypeLabels[key].toLowerCase()} members`;

function DuesAmountsForm({ organizationId, view }: { organizationId: string; view: ClubDuesPageView }) {
  const router = useRouter();
  const idBase = "club-dues-amounts";
  const fieldId = (key: SettingKey) => `${idBase}-${key}`;
  const [values, setValues] = useState<Record<SettingKey, string>>(() => ({
    default: view.rates ? centsToDollarsText(view.rates.defaultAmountCents) : "",
    ...(Object.fromEntries(CLUB_DUES_MEMBER_TYPES.map((type) => {
      const cents = view.rates?.byType[type];
      return [type, cents === undefined ? "" : centsToDollarsText(cents)];
    })) as Record<ClubDuesMemberType, string>),
  }));
  const [errors, setErrors] = useState<Partial<Record<SettingKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  // Open on its own until dues are set; after that it stays as the person left it, also through the refresh after saving.
  const [open, setOpen] = useState(!view.isSet);
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, "You have unsaved changes to the dues. Leave this page and discard them?");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();

  function set(key: SettingKey, value: string) {
    setDirty(true);
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    clearSummaryField(fieldId(key));
  }

  function report(found: Partial<Record<SettingKey, string>>) {
    setErrors(found);
    showSummary((Object.keys(found) as SettingKey[]).map((key) => ({ targetId: fieldId(key), message: summaryMessage(settingLabel(key), found[key]!) })));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailed("");
    setSaved("");
    clearSummary();
    const found: Partial<Record<SettingKey, string>> = {};
    const base = dollarsToCentsOrZero(values.default);
    if (base === null) found.default = "Enter an amount like 25.00, or 0 for no dues.";
    const typeAmounts: Partial<Record<ClubDuesMemberType, number>> = {};
    for (const type of CLUB_DUES_MEMBER_TYPES) {
      if (values[type].trim() === "") continue;
      const cents = dollarsToCentsOrZero(values[type]);
      if (cents === null) found[type] = "Enter an amount like 25.00, or leave it empty to use the amount for everyone.";
      else typeAmounts[type] = cents;
    }
    if (Object.keys(found).length > 0) {
      report(found);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await request(baseUrl(organizationId), { method: "PUT", body: JSON.stringify({ clubYear: view.clubYear, defaultAmountCents: base, typeAmountsCents: typeAmounts }) });
      setDirty(false);
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      const mapped = serverProblems<SettingKey>(caught, (path) => {
        if (path[0] === "defaultAmountCents") return "default";
        const type = path[1];
        return path[0] === "typeAmountsCents" && typeof type === "string" && (CLUB_DUES_MEMBER_TYPES as readonly string[]).includes(type) ? (type as ClubDuesMemberType) : undefined;
      });
      if (Object.keys(mapped).length > 0) report(mapped);
      else setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  const props = (key: SettingKey) => ({ id: fieldId(key), ...fieldErrorProps(`${fieldId(key)}-error`, errors[key]) });
  const error = (key: SettingKey) => <FieldError id={`${fieldId(key)}-error`}>{errors[key]}</FieldError>;

  return (
    <details className={styles.panel} onToggle={(event) => setOpen(event.currentTarget.open)} open={open}>
      <summary><Pencil aria-hidden="true" size={16} /> {view.isSet ? `Change the dues for ${view.clubYear}` : `Set the dues for ${view.clubYear}`}</summary>
      <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
        {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
        <div className={styles.field}>
          <label htmlFor={fieldId("default")}>{settingLabel("default")}, in dollars</label>
          <input {...props("default")} inputMode="decimal" onChange={(event) => set("default", event.target.value)} placeholder="25.00" value={values.default} />
          {error("default")}
        </div>
        <p className={styles.help}>Only fill in a member type below if its dues are different. A member&apos;s own amount, set on their card, beats both.</p>
        <div className={styles.row}>
          {CLUB_DUES_MEMBER_TYPES.map((type) => (
            <div className={styles.field} key={type}>
              <label htmlFor={fieldId(type)}>{`${clubDuesMemberTypeLabels[type]} members (optional)`}</label>
              <input {...props(type)} inputMode="decimal" onChange={(event) => set(type, event.target.value)} value={values[type]} />
              {error(type)}
            </div>
          ))}
        </div>
        <div>
          <SubmitButton icon={<Save aria-hidden="true" size={16} />} label="Save dues" submitting={busy} submittingLabel="Saving…" />
          <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
        </div>
      </form>
    </details>
  );
}

/** "0" and "0.00" are fine here (no dues); everything else follows the ledger's dollars rule. */
function dollarsToCentsOrZero(text: string): number | null {
  const trimmed = text.trim();
  if (/^\$?0+(?:\.0{1,2})?$/.test(trimmed)) return 0;
  return dollarsToCents(trimmed);
}

/* ---------- Recording a payment ---------- */

type PaymentKey = "amount" | "occurredOn" | "method" | "checkNumber";
const PAYMENT_LABELS: Record<PaymentKey, string> = { amount: "Amount", occurredOn: "Date", method: "Method", checkNumber: "Check number" };

function PaymentForm({ organizationId, row, today }: { organizationId: string; row: DuesRowView; today: string }) {
  const router = useRouter();
  const idBase = `club-dues-pay-${row.memberId}`;
  const fieldId = (key: PaymentKey) => `${idBase}-${key}`;
  const [values, setValues] = useState({ amount: row.owedCents > 0 ? centsToDollarsText(row.owedCents) : "", occurredOn: today, method: "CASH" as ClubDuesMethod, checkNumber: "" });
  // One key for this payment: it is only replaced after the payment is saved.
  const [key, setKey] = useState(newPaymentKey);
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, "You have an unsaved dues payment. Leave this page and discard it?");
  const [errors, setErrors] = useState<Partial<Record<PaymentKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();

  function set<K extends PaymentKey>(field: K, value: (typeof values)[K]) {
    setDirty(true);
    setValues((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    clearSummaryField(fieldId(field));
  }

  function report(found: Partial<Record<PaymentKey, string>>) {
    setErrors(found);
    showSummary((Object.keys(found) as PaymentKey[]).map((field) => ({ targetId: fieldId(field), message: summaryMessage(PAYMENT_LABELS[field], found[field]!) })));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setFailed("");
    setSaved("");
    clearSummary();
    const found: Partial<Record<PaymentKey, string>> = {};
    const cents = dollarsToCents(values.amount);
    if (cents === null || cents < 1) found.amount = "Enter an amount like 25.00.";
    if (!values.occurredOn) found.occurredOn = "Enter a date.";
    if (Object.keys(found).length > 0) {
      report(found);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      await request(`${baseUrl(organizationId)}/members/${encodeURIComponent(row.memberId)}/payments`, {
        method: "POST",
        body: JSON.stringify({ amountCents: cents, occurredOn: values.occurredOn, method: values.method, checkNumber: values.method === "CHECK" ? values.checkNumber : "", idempotencyKey: key }),
      });
      setKey(newPaymentKey());
      setDirty(false);
      setValues((current) => ({ ...current, amount: "", checkNumber: "" }));
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      const mapped = serverProblems<PaymentKey>(caught, (path) => (typeof path[0] === "string" && path[0] === "amountCents" ? "amount" : typeof path[0] === "string" && path[0] in PAYMENT_LABELS ? (path[0] as PaymentKey) : undefined));
      if (Object.keys(mapped).length > 0) report(mapped);
      else setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  const props = (field: PaymentKey) => ({ id: fieldId(field), ...fieldErrorProps(`${fieldId(field)}-error`, errors[field]) });
  const error = (field: PaymentKey) => <FieldError id={`${fieldId(field)}-error`}>{errors[field]}</FieldError>;
  const who = formatPersonName(row);

  return (
    <details className={styles.panel}>
      <summary><Banknote aria-hidden="true" size={16} /> Record a payment<span className="sr-only">{` from ${who}`}</span></summary>
      <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
        {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
        <div className={styles.row}>
          <div className={styles.field}>
            <label htmlFor={fieldId("amount")}>Amount in dollars</label>
            <input {...props("amount")} inputMode="decimal" onChange={(event) => set("amount", event.target.value)} placeholder={row.owedCents > 0 ? centsToDollarsText(row.owedCents) : "25.00"} value={values.amount} />
            {error("amount")}
          </div>
          <div className={styles.field}>
            <label htmlFor={fieldId("occurredOn")}>Date</label>
            <input {...props("occurredOn")} onChange={(event) => set("occurredOn", event.target.value)} type="date" value={values.occurredOn} />
            {error("occurredOn")}
          </div>
        </div>
        <div className={styles.row}>
          <div className={styles.field}>
            <label htmlFor={fieldId("method")}>Paid by</label>
            <select {...props("method")} onChange={(event) => set("method", event.target.value as ClubDuesMethod)} value={values.method}>
              {CLUB_DUES_METHODS.map((method) => <option key={method} value={method}>{clubDuesMethodLabels[method]}</option>)}
            </select>
            {error("method")}
          </div>
          {values.method === "CHECK" ? (
            <div className={styles.field}>
              <label htmlFor={fieldId("checkNumber")}>Check number (optional)</label>
              <input {...props("checkNumber")} maxLength={CLUB_DUES_CHECK_NUMBER_MAX} onChange={(event) => set("checkNumber", event.target.value)} value={values.checkNumber} />
              {error("checkNumber")}
            </div>
          ) : null}
        </div>
        <p className={styles.help}>A part payment is fine. This adds a money-in line under Dues to the ledger.</p>
        <div>
          <SubmitButton icon={<Banknote aria-hidden="true" size={16} />} label="Record payment" submitting={busy} submittingLabel="Saving…" />
          <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
        </div>
      </form>
    </details>
  );
}

/* ---------- A member's own amount ---------- */

function OwnAmountForm({ organizationId, row }: { organizationId: string; row: DuesRowView }) {
  const router = useRouter();
  const fieldId = `club-dues-own-${row.memberId}`;
  const [value, setValue] = useState(row.hasOwnAmount ? centsToDollarsText(row.dueCents) : "");
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty, "You have an unsaved dues amount. Leave this page and discard it?");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailed("");
    setSaved("");
    const empty = value.trim() === "";
    const cents = empty ? null : dollarsToCentsOrZero(value);
    if (!empty && cents === null) {
      setError("Enter an amount like 25.00, or 0 to waive the dues.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      await request(`${baseUrl(organizationId)}/members/${encodeURIComponent(row.memberId)}`, { method: "PUT", body: JSON.stringify({ amountCents: cents }) });
      setDirty(false);
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      const mapped = serverProblems<"amount">(caught, (path) => (path[0] === "amountCents" ? "amount" : undefined));
      if (mapped.amount) setError(mapped.amount);
      else setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className={styles.panel}>
      <summary><Pencil aria-hidden="true" size={16} /> Own dues amount<span className="sr-only">{` for ${formatPersonName(row)}`}</span></summary>
      <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
        <div className={styles.field}>
          <label htmlFor={fieldId}>Dues for this member, in dollars</label>
          <input {...fieldErrorProps(`${fieldId}-error`, error)} id={fieldId} inputMode="decimal" onChange={(event) => { setDirty(true); setValue(event.target.value); setError(""); }} placeholder="Same as the club" value={value} />
          <FieldError id={`${fieldId}-error`}>{error}</FieldError>
          <p className={styles.help}>Use 0 to waive the dues. Leave it empty to use the club&apos;s amount.</p>
        </div>
        <div>
          <SubmitButton icon={<Save aria-hidden="true" size={16} />} label="Save amount" submitting={busy} submittingLabel="Saving…" />
          <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
        </div>
      </form>
    </details>
  );
}

/* ---------- A payment, and voiding it ---------- */

function PaymentItem({ organizationId, payment, onVoided }: { organizationId: string; payment: DuesPaymentView; onVoided: () => void }) {
  const router = useRouter();
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const itemRef = useRef<HTMLLIElement>(null);
  const focusAfterVoid = useRef(false);
  // The Void button goes away once the payment is voided, so focus moves to this payment when the refreshed list arrives.
  useEffect(() => {
    if (payment.isVoided && focusAfterVoid.current) {
      focusAfterVoid.current = false;
      itemRef.current?.focus();
    }
  }, [payment.isVoided]);
  const method = payment.method && payment.method in clubDuesMethodLabels ? clubDuesMethodLabels[payment.method as ClubDuesMethod] : "";
  const what = `${formatCents(payment.amountCents)} payment on ${dayLabel(payment.occurredOn)}`;

  async function voidPayment() {
    setBusy(true);
    setError("");
    try {
      await request(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/ledger/${encodeURIComponent(payment.entryId)}/void`, { method: "POST", body: JSON.stringify({ reason }) });
      focusAfterVoid.current = true;
      setVoiding(false);
      setReason("");
      onVoided();
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be voided."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={styles.payment} ref={itemRef} tabIndex={-1}>
      <p className={`${styles.meta} ${payment.isVoided ? styles.struck : ""}`}>
        {payment.isVoided ? "Voided payment: " : "Paid: "}<Money cents={payment.amountCents} />{` on ${dayLabel(payment.occurredOn)}`}
        {method ? `, ${method}` : ""}
        {payment.checkNumber ? <>{", check "}<ExactValue>{payment.checkNumber}</ExactValue></> : null}
      </p>
      {payment.isVoided ? null : (
        <div className={styles.actions}>
          <Link className={styles.link} href={`/account/clubs/${organizationId}/ledger/receipts/${payment.entryId}`}>
            <Receipt aria-hidden="true" size={16} />&nbsp;Receipt<span className="sr-only">{` for the ${what}`}</span>
          </Link>
          <button className="secondary-button" onClick={() => { setError(""); setVoiding(true); }} type="button">
            <Ban aria-hidden="true" size={16} /> Void<span className="sr-only">{` the ${what}`}</span>
          </button>
        </div>
      )}
      <ConfirmDialog
        busy={busy}
        busyLabel="Voiding…"
        confirmDisabled={reason.trim() === ""}
        confirmLabel="Void payment"
        destructive
        error={error}
        initialFocus={() => reasonRef.current}
        onCancel={() => setVoiding(false)}
        onConfirm={() => void voidPayment()}
        open={voiding}
        title={`Void ${formatCents(payment.amountCents)} payment?`}
      >
        <p>The member goes back to owing this amount. The line stays in your ledger with your reason, and a voided line can&apos;t be brought back; record the payment again if needed.</p>
        <div className={styles.field}>
          <label htmlFor={`club-dues-void-${payment.entryId}`}>Why is it being voided?</label>
          <textarea id={`club-dues-void-${payment.entryId}`} maxLength={CLUB_LEDGER_VOID_REASON_MAX} onChange={(event) => setReason(event.target.value)} ref={reasonRef} value={reason} />
        </div>
      </ConfirmDialog>
    </li>
  );
}

/* ---------- A member ---------- */

function MemberCard({ organizationId, row, today, onVoided }: { organizationId: string; row: DuesRowView; today: string; onVoided: (text: string) => void }) {
  const name = formatPersonName(row);
  const tone = row.status === "OWES" || row.status === "PARTIAL" ? styles.owes : row.status === "PAID" ? styles.paid : styles.quiet;
  const type = row.attendeeType in clubDuesMemberTypeLabels ? clubDuesMemberTypeLabels[row.attendeeType as ClubDuesMemberType] : row.attendeeType;
  return (
    <li className={`${styles.member} ${tone}`}>
      <p className={styles.status}>{duesStatusLabels[row.status]}</p>
      <h3 className={styles.name}><ExactValue>{name}</ExactValue></h3>
      <p className={styles.meta}>{`${type}${row.hasOwnAmount ? ", own amount" : ""}${row.active ? "" : ", no longer on the active roster"}`}</p>
      <dl className={styles.figures}>
        <div><dt>Due</dt><dd><Money cents={row.dueCents} /></dd></div>
        <div><dt>Paid</dt><dd><Money cents={row.paidCents} /></dd></div>
        <div><dt>Still owed</dt><dd><Money cents={row.owedCents} /></dd></div>
      </dl>
      {row.creditCents > 0 ? <p className={styles.meta}>{"Paid "}<Money cents={row.creditCents} />{" more than is due."}</p> : null}
      {row.payments.length > 0 ? (
        <ul aria-label={`Payments from ${name}`} className={styles.payments}>
          {row.payments.map((payment) => <PaymentItem key={payment.entryId} onVoided={() => onVoided(`Payment voided for ${name}.`)} organizationId={organizationId} payment={payment} />)}
        </ul>
      ) : null}
      {row.active ? <PaymentForm organizationId={organizationId} row={row} today={today} /> : null}
      {row.active ? <OwnAmountForm organizationId={organizationId} row={row} /> : null}
    </li>
  );
}

export function ClubDues({ organizationId, view, filter }: { organizationId: string; view: ClubDuesPageView; filter: ClubDuesFilter }) {
  const base = `/account/clubs/${organizationId}/ledger/dues`;
  const [announcement, setAnnouncement] = useState("");
  // Cleared first, so a second void is announced even if the text matches the last one.
  const announce = (text: string) => {
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(text), 50);
  };
  const rows = filterDuesRows(view.rows, filter);
  return (
    <>
      <dl aria-label={`Dues totals for ${view.clubYear}`} className={styles.summary}>
        <div className={styles.stat}><dt className={styles.statLabel}>Members</dt><dd className={styles.statValue}>{view.totals.members}</dd></div>
        <div className={styles.stat}><dt className={styles.statLabel}>Dues due</dt><dd className={styles.statValue}><Money cents={view.totals.dueCents} /></dd></div>
        <div className={styles.stat}><dt className={styles.statLabel}>Collected</dt><dd className={styles.statValue}><Money cents={view.totals.paidCents} /></dd></div>
        <div className={styles.stat}><dt className={styles.statLabel}>{`Still owed (${view.totals.membersOwing} ${view.totals.membersOwing === 1 ? "member" : "members"})`}</dt><dd className={styles.statValue}><Money cents={view.totals.owedCents} /></dd></div>
      </dl>
      <DuesAmountsForm key={view.clubYear} organizationId={organizationId} view={view} />
      <GetFilterForm action={base} className={styles.filter}>
        <div className={styles.filterField}>
          <label htmlFor="club-dues-year">Club year</label>
          <select defaultValue={view.clubYear} id="club-dues-year" key={view.clubYear} name="clubYear">
            {view.clubYearChoices.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </div>
        <div className={styles.filterField}>
          <label htmlFor="club-dues-filter">Show</label>
          <select defaultValue={filter} id="club-dues-filter" key={filter} name="filter">
            <option value="all">Everyone</option>
            <option value="owing">Who still owes</option>
          </select>
        </div>
        <button className="secondary-button" type="submit">Show</button>
      </GetFilterForm>
      <p aria-live="polite" className="sr-only" role="status">{announcement}</p>
      {!view.isSet ? <p className="inline-notice">{`No dues are set for ${view.clubYear} yet. Set the amount above; until then nobody owes anything.`}</p> : null}
      {view.rows.length === 0
        ? <p className="inline-notice">{`Nobody is on the ${view.clubYear} roster yet.`}</p>
        : rows.length === 0
          ? <p className="inline-notice">Nobody still owes dues for this club year.</p>
          : (
            <ul aria-label={filter === "owing" ? `Members who still owe dues for ${view.clubYear}` : `Members and their dues for ${view.clubYear}`} className={styles.list}>
              {rows.map((row) => <MemberCard key={row.memberId} onVoided={announce} organizationId={organizationId} row={row} today={view.today} />)}
            </ul>
          )}
    </>
  );
}
