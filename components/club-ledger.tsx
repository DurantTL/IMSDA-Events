"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Ban, FileText, Paperclip, Pencil, Plus, Receipt, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { GetFilterForm } from "@/components/get-filter-form";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  CLUB_LEDGER_CATEGORIES,
  CLUB_LEDGER_COUNTERPARTY_MAX,
  CLUB_LEDGER_DESCRIPTION_MAX,
  CLUB_LEDGER_KINDS,
  CLUB_LEDGER_VOID_REASON_MAX,
  centsToDollarsText,
  clubLedgerKindLabels,
  conferenceToday,
  dollarsToCents,
  type ClubLedgerKind,
  type LedgerEntryView,
} from "@/modules/club-ledger/domain";
import {
  CLUB_LEDGER_RECEIPT_ACCEPT,
  CLUB_LEDGER_RECEIPT_MAX_BYTES,
  clubLedgerReceiptFileMessages,
  clubLedgerReceiptKeepNotice,
  isClubLedgerReceiptExpired,
} from "@/modules/club-ledger/receipt-rules";
import type { ClubLedgerPageView } from "@/modules/club-ledger/repository";
import { Money } from "@/components/exact-value";
import { formatCents } from "@/modules/payments/format-cents";
import styles from "./club-ledger.module.css";

/**
 * The club ledger page's body (#1693): the year's money in, money out and balance, a year filter, the lines newest first
 * with the running balance, an add form, and an edit and a void (with a reason) on each line. Amounts are typed as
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

type FieldKey = "kind" | "amount" | "occurredOn" | "category" | "description" | "counterparty";
const FIELD_LABELS: Record<FieldKey, string> = { kind: "Type", amount: "Amount", occurredOn: "Date", category: "Category", description: "Description", counterparty: "Paid to or received from" };
/** The server names the amount `amountCents`; the form calls it `amount`. */
const SERVER_FIELD: Record<string, FieldKey> = { amountCents: "amount" };
type Values = Record<FieldKey, string>;
const emptyValues = (date = ""): Values => ({ kind: "INCOME", amount: "", occurredOn: date, category: "Dues", description: "", counterparty: "" });

function EntryForm({ organizationId, entry, defaultDate = "", onDone }: { organizationId: string; entry?: LedgerEntryView; defaultDate?: string; onDone?: () => void }) {
  const router = useRouter();
  const idBase = `club-ledger-${entry?.id ?? "new"}`;
  // A dues payment stays money in under Dues, so what a member has paid and the ledger agree (void it to change that).
  const isDues = Boolean(entry?.duesRosterMemberId);
  const fieldId = (key: FieldKey) => `${idBase}-${key}`;
  const [values, setValues] = useState<Values>(() => entry
    ? { kind: entry.kind, amount: centsToDollarsText(entry.amountCents), occurredOn: entry.occurredOn, category: entry.category, description: entry.description, counterparty: entry.counterparty ?? "" }
    : emptyValues(defaultDate));
  const [errors, setErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const [saved, setSaved] = useState("");
  const [dirty, setDirty] = useState(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  useUnsavedChangesGuard(dirty, entry ? "You have unsaved changes to this ledger line. Leave this page and discard them?" : "You have an unsaved ledger line. Leave this page and discard it?");

  function set(key: FieldKey, value: string) {
    setDirty(true);
    setValues((current) => ({ ...current, [key]: value }));
    setErrors((current) => ({ ...current, [key]: undefined }));
    clearSummaryField(fieldId(key));
  }

  function report(found: Partial<Record<FieldKey, string>>) {
    setErrors(found);
    showSummary((Object.keys(found) as FieldKey[]).map((key) => ({ targetId: fieldId(key), message: summaryMessage(FIELD_LABELS[key], found[key]!) })));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setFailed("");
    setSaved("");
    clearSummary();
    const found: Partial<Record<FieldKey, string>> = {};
    const cents = dollarsToCents(values.amount);
    if (cents === null || cents < 1) found.amount = "Enter an amount like 25.00.";
    if (!values.occurredOn) found.occurredOn = "Enter a date.";
    if (!values.description.trim()) found.description = "Enter a description.";
    if (Object.keys(found).length > 0) {
      report(found);
      return;
    }
    setErrors({});
    setBusy(true);
    try {
      const url = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/ledger${entry ? `/${encodeURIComponent(entry.id)}` : ""}`;
      await request(url, {
        method: entry ? "PATCH" : "POST",
        body: JSON.stringify({ kind: values.kind, amountCents: cents, occurredOn: values.occurredOn, category: values.category, description: values.description, counterparty: values.counterparty }),
      });
      setDirty(false);
      if (!entry) setValues(emptyValues(defaultDate));
      setSaved(savedMessage());
      router.refresh();
      onDone?.();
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
      else setFailed(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  const props = (key: FieldKey) => ({ id: fieldId(key), ...fieldErrorProps(`${fieldId(key)}-error`, errors[key]) });
  const error = (key: FieldKey) => <FieldError id={`${fieldId(key)}-error`}>{errors[key]}</FieldError>;

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={fieldId("kind")}>Type</label>
          <select {...props("kind")} disabled={isDues} onChange={(event) => set("kind", event.target.value)} value={values.kind}>
            {CLUB_LEDGER_KINDS.map((kind) => <option key={kind} value={kind}>{clubLedgerKindLabels[kind]}</option>)}
          </select>
          {error("kind")}
        </div>
        <div className={styles.field}>
          <label htmlFor={fieldId("amount")}>Amount in dollars</label>
          <input {...props("amount")} inputMode="decimal" onChange={(event) => set("amount", event.target.value)} placeholder="25.00" value={values.amount} />
          {error("amount")}
        </div>
      </div>
      <div className={styles.row}>
        <div className={styles.field}>
          <label htmlFor={fieldId("occurredOn")}>Date</label>
          <input {...props("occurredOn")} onChange={(event) => set("occurredOn", event.target.value)} type="date" value={values.occurredOn} />
          {error("occurredOn")}
        </div>
        <div className={styles.field}>
          <label htmlFor={fieldId("category")}>Category</label>
          <select {...props("category")} disabled={isDues} onChange={(event) => set("category", event.target.value)} value={values.category}>
            {CLUB_LEDGER_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
          {error("category")}
        </div>
      </div>
      <div className={styles.field}>
        <label htmlFor={fieldId("description")}>Description</label>
        <input {...props("description")} maxLength={CLUB_LEDGER_DESCRIPTION_MAX} onChange={(event) => set("description", event.target.value)} value={values.description} />
        {error("description")}
      </div>
      <div className={styles.field}>
        <label htmlFor={fieldId("counterparty")}>Paid to or received from (optional)</label>
        <input {...props("counterparty")} maxLength={CLUB_LEDGER_COUNTERPARTY_MAX} onChange={(event) => set("counterparty", event.target.value)} value={values.counterparty} />
        {error("counterparty")}
      </div>
      <div>
        <SubmitButton icon={entry ? <Pencil aria-hidden="true" size={16} /> : <Plus aria-hidden="true" size={16} />} label={entry ? "Save changes" : "Add to ledger"} submitting={busy} submittingLabel="Saving…" />
        <FormMessage message={failed || saved} tone={failed ? "error" : "success"} />
      </div>
    </form>
  );
}

/**
 * One line's paper receipt (#1693, piece 3): "Attach receipt" while there is none, then a link to open it and "Remove
 * receipt" (with the shared confirm dialog). A voided line keeps its receipt, so the link and Remove stay; attaching to a
 * voided line is not offered. The file's type and size are checked again on the server.
 */
function ReceiptControls({ organizationId, entry, expiryOn, onChanged }: { organizationId: string; entry: LedgerEntryView; expiryOn: boolean; onChanged: (text: string) => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const attachRef = useRef<HTMLButtonElement>(null);
  // Which action is running, so Replace and Remove never both look busy and Remove is off while a replacement uploads.
  const [working, setWorking] = useState<"attach" | "replace" | "remove" | null>(null);
  const busy = working !== null;
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  const [removeError, setRemoveError] = useState("");
  const hasReceipt = Boolean(entry.receiptFileName);
  const what = `${clubLedgerKindLabels[entry.kind].toLowerCase()} line, ${entry.description}`;
  const receiptUrl = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/ledger/${encodeURIComponent(entry.id)}/receipt`;
  // A line in a year whose receipts are no longer kept would lose a new receipt at the next clean-up, so Attach and Replace are not offered.
  const keepOver = expiryOn && isClubLedgerReceiptExpired(entry.occurredOn, conferenceToday(new Date()));
  if (!hasReceipt && (entry.isVoided || keepOver)) return null;

  async function attach(file: File | undefined, replace = false) {
    if (!file) return;
    setError("");
    if (file.size === 0) return setError(notSavedMessage(clubLedgerReceiptFileMessages.FILE_EMPTY));
    if (file.size > CLUB_LEDGER_RECEIPT_MAX_BYTES) return setError(notSavedMessage(clubLedgerReceiptFileMessages.FILE_TOO_LARGE));
    setWorking(replace ? "replace" : "attach");
    try {
      const body = new FormData();
      body.append("file", file);
      if (replace) body.append("replace", "1");
      const response = await fetch(receiptUrl, { method: "POST", body });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "The receipt could not be saved.");
      onChanged(replace ? `Receipt replaced on ${entry.description}.` : `Receipt attached to ${entry.description}.`);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "The receipt could not be saved."));
    } finally {
      setWorking(null);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove() {
    setWorking("remove");
    setRemoveError("");
    try {
      const response = await fetch(receiptUrl, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "The receipt could not be removed.");
      setRemoving(false);
      onChanged(`Receipt removed from ${entry.description}.`);
      router.refresh();
      // The Remove button goes away with the receipt: focus lands on this line's Attach button when it is there.
      window.setTimeout(() => attachRef.current?.focus(), 150);
    } catch (caught) {
      setRemoveError(notSavedMessage(caught instanceof Error ? caught.message : "The receipt could not be removed."));
    } finally {
      setWorking(null);
    }
  }

  return (
    <>
      <div className={styles.actions}>
        {hasReceipt ? (
          <>
            <a className="secondary-button" href={receiptUrl} rel="noopener" target="_blank">
              <FileText aria-hidden="true" size={16} /> Attached receipt<span className="sr-only">{` for ${what}, ${entry.receiptFileName}. ${entry.receiptContentType === "application/pdf" ? "Downloads the PDF" : "Opens in a new tab"}`}</span>
            </a>
            {entry.isVoided || keepOver ? null : (
              <>
                <input accept={CLUB_LEDGER_RECEIPT_ACCEPT} aria-hidden="true" className="sr-only" onChange={(event) => void attach(event.target.files?.[0], true)} ref={inputRef} tabIndex={-1} type="file" />
                <button className="secondary-button" disabled={busy} onClick={() => inputRef.current?.click()} type="button">
                  <Paperclip aria-hidden="true" size={16} /> {working === "replace" ? "Replacing…" : "Replace receipt"}<span className="sr-only">{` for ${what}`}</span>
                </button>
              </>
            )}
            <button className={`secondary-button ${styles.removeButton}`} disabled={busy} onClick={() => { setRemoveError(""); setRemoving(true); }} type="button">
              <Trash2 aria-hidden="true" size={16} /> Remove receipt<span className="sr-only">{` for ${what}`}</span>
            </button>
          </>
        ) : (
          <>
            <input accept={CLUB_LEDGER_RECEIPT_ACCEPT} aria-hidden="true" className="sr-only" onChange={(event) => void attach(event.target.files?.[0])} ref={inputRef} tabIndex={-1} type="file" />
            <button className="secondary-button" disabled={busy} onClick={() => inputRef.current?.click()} ref={attachRef} type="button">
              <Paperclip aria-hidden="true" size={16} /> {working === "attach" ? "Attaching…" : "Attach receipt"}<span className="sr-only">{` to ${what}`}</span>
            </button>
          </>
        )}
      </div>
      {hasReceipt && expiryOn ? <p className={`quiet-copy ${styles.receiptKeep}`}>{clubLedgerReceiptKeepNotice}</p> : null}
      {error ? <p className="inline-notice error" role="alert">{error}</p> : null}
      <ConfirmDialog
        busy={working === "remove"}
        busyLabel="Removing…"
        confirmLabel="Remove receipt"
        destructive
        error={removeError}
        onCancel={() => setRemoving(false)}
        onConfirm={() => void remove()}
        open={removing}
        title="Remove this receipt?"
      >
        <p>The attached file is deleted. The ledger line stays as it is, and you can attach a receipt again.</p>
      </ConfirmDialog>
    </>
  );
}

function EntryActions({ organizationId, entry, onVoided }: { organizationId: string; entry: LedgerEntryView; onVoided: () => void }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const restoreEditFocus = useRef(false);
  // Saving an edit closes the editor, which held focus: put it back on this line's Edit button.
  useEffect(() => {
    if (!editing && restoreEditFocus.current) {
      restoreEditFocus.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);
  const what = `${clubLedgerKindLabels[entry.kind].toLowerCase()} line, ${entry.description}`;

  async function voidEntry() {
    setBusy(true);
    setError("");
    try {
      await request(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/ledger/${encodeURIComponent(entry.id)}/void`, { method: "POST", body: JSON.stringify({ reason }) });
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
    <>
      <div className={styles.actions}>
        <button aria-expanded={editing} className="secondary-button" onClick={() => setEditing((open) => !open)} ref={editButtonRef} type="button">
          <Pencil aria-hidden="true" size={16} /> {editing ? "Close editor" : "Edit"}<span className="sr-only">{` ${what}`}</span>
        </button>
        {entry.kind === "INCOME" ? (
          <Link className="secondary-button" href={`/account/clubs/${organizationId}/ledger/receipts/${entry.id}`}>
            <Receipt aria-hidden="true" size={16} /> Receipt<span className="sr-only">{` for ${what}`}</span>
          </Link>
        ) : null}
        <button className={`secondary-button ${styles.removeButton}`} onClick={() => { setError(""); setVoiding(true); }} type="button">
          <Ban aria-hidden="true" size={16} /> Void<span className="sr-only">{` ${what}`}</span>
        </button>
      </div>
      {editing ? <EntryForm entry={entry} onDone={() => { restoreEditFocus.current = true; setEditing(false); }} organizationId={organizationId} /> : null}
      <ConfirmDialog
        busy={busy}
        busyLabel="Voiding…"
        confirmDisabled={reason.trim() === ""}
        confirmLabel="Void line"
        destructive
        error={error}
        initialFocus={() => reasonRef.current}
        onCancel={() => setVoiding(false)}
        onConfirm={() => void voidEntry()}
        open={voiding}
        title={`Void ${formatCents(entry.amountCents)} ${clubLedgerKindLabels[entry.kind].toLowerCase()}?`}
      >
        <p>The line stays in your ledger with your reason, but it no longer counts in the balance. A voided line can&apos;t be changed or brought back; add a new line instead.</p>
        <div className={styles.field}>
          <label htmlFor={`club-ledger-void-${entry.id}`}>Why is it being voided?</label>
          <textarea id={`club-ledger-void-${entry.id}`} maxLength={CLUB_LEDGER_VOID_REASON_MAX} onChange={(event) => setReason(event.target.value)} ref={reasonRef} value={reason} />
        </div>
      </ConfirmDialog>
    </>
  );
}

function EntryRow({ organizationId, entry, receiptExpiry, onVoided, onReceipt }: { organizationId: string; entry: LedgerEntryView; receiptExpiry: boolean; onVoided: () => void; onReceipt: (text: string) => void }) {
  const kind: ClubLedgerKind = entry.kind;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusAfterVoid = useRef(false);
  // The Void button goes away once the line is voided, so focus moves to this line's heading when the refreshed list arrives.
  useEffect(() => {
    if (entry.isVoided && focusAfterVoid.current) {
      focusAfterVoid.current = false;
      headingRef.current?.focus();
    }
  }, [entry.isVoided]);
  const sign = kind === "INCOME" ? "+" : "-";
  return (
    <li className={`${styles.entry} ${entry.isVoided ? styles.voided : kind === "INCOME" ? styles.income : styles.expense}`}>
      <p className={styles.label}>{entry.isVoided ? `Voided, was ${clubLedgerKindLabels[kind].toLowerCase()}` : clubLedgerKindLabels[kind]}</p>
      <h3 className={styles.title} ref={headingRef} tabIndex={-1}>{entry.description}</h3>
      <p className={`${styles.amount} ${entry.isVoided ? styles.struck : ""}`}>
        <span className="sr-only">{`${clubLedgerKindLabels[kind]}: `}</span>{sign}<Money cents={entry.amountCents} />
      </p>
      <p className={styles.meta}>{`${dayLabel(entry.occurredOn)}, ${entry.category}`}</p>
      {entry.counterparty ? <p className={styles.meta}>{`${kind === "INCOME" ? "From" : "To"} ${entry.counterparty}`}</p> : null}
      {entry.runningBalanceCents !== null ? <p className={styles.meta}>Balance after this line: <Money cents={entry.runningBalanceCents} /></p> : null}
      {entry.isVoided && entry.voidReason ? <p className={styles.meta}>{`Reason: ${entry.voidReason}`}</p> : null}
      {entry.isVoided ? null : <EntryActions entry={entry} onVoided={() => { focusAfterVoid.current = true; onVoided(); }} organizationId={organizationId} />}
      <ReceiptControls entry={entry} expiryOn={receiptExpiry} onChanged={onReceipt} organizationId={organizationId} />
    </li>
  );
}

export function ClubLedger({ organizationId, view }: { organizationId: string; view: ClubLedgerPageView }) {
  const base = `/account/clubs/${organizationId}/ledger`;
  const [announcement, setAnnouncement] = useState("");
  // Cleared first, so a second void is announced even if the text matches the last one.
  const announce = (text: string) => {
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(text), 50);
  };
  return (
    <>
      <dl aria-label={`Totals for ${view.year}`} className={styles.summary}>
        <div className={styles.stat}><dt className={styles.statLabel}>Carried in from earlier years</dt><dd className={styles.statValue}><Money cents={view.openingBalanceCents} /></dd></div>
        <div className={styles.stat}><dt className={styles.statLabel}>Money in</dt><dd className={styles.statValue}><Money cents={view.summary.incomeCents} /></dd></div>
        <div className={styles.stat}><dt className={styles.statLabel}>Money out</dt><dd className={styles.statValue}><Money cents={view.summary.expenseCents} /></dd></div>
        <div className={styles.stat}><dt className={styles.statLabel}>{`Balance at end of ${view.year}`}</dt><dd className={styles.statValue}><Money cents={view.closingBalanceCents} /></dd></div>
      </dl>
      {/* One year picker, as on the Clubs year selector: with no ?year the current year shows, so there is nothing to clear. Only the select is keyed by the year, so it follows the address after Back without the form losing focus. */}
      <GetFilterForm action={base} className={styles.filter}>
        <div className={styles.filterField}>
          <label htmlFor="club-ledger-year">Year</label>
          <select defaultValue={String(view.year)} id="club-ledger-year" key={view.year} name="year">
            {view.years.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
        </div>
        <button className="secondary-button" type="submit">Show year</button>
      </GetFilterForm>
      <p aria-live="polite" className="sr-only" role="status">{announcement}</p>
      {view.entries.length === 0
        ? <p className="inline-notice">{`Nothing recorded for ${view.year}.`} Add a line below.</p>
        : (
          <ul aria-label={`Ledger lines for ${view.year}, newest first`} className={styles.list}>
            {view.entries.map((entry) => <EntryRow entry={entry} receiptExpiry={view.receiptExpiry} key={entry.id} onReceipt={announce} onVoided={() => announce(`Line voided: ${entry.description}.`)} organizationId={organizationId} />)}
          </ul>
        )}
      <details className={`${styles.panel} ${styles.add}`}>
        <summary><Plus aria-hidden="true" size={16} /> Add money in or money out</summary>
        <EntryForm defaultDate={view.today} organizationId={organizationId} />
      </details>
    </>
  );
}
