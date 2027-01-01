"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EditorDialog } from "@/components/editor-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  centsToDollarsText,
  DAY_PASS_RECORDED_METHOD_LABELS,
  dollarsToCents,
  formatDayPassMoney,
  HOLD_MINUTES_MAX,
  HOLD_MINUTES_MIN,
  MAX_UNPAID_PER_EMAIL_MAX,
  type DayPassRecordedMethod,
} from "@/modules/day-passes/domain";
import styles from "./day-passes-staff.module.css";

type TypeRow = { id: string; name: string; validOn: string; priceCents: number; quantityLimit: number; unpaidHoldLimit: number; isActive: boolean; hasOrders: boolean };
type FieldErrors = Partial<Record<"name" | "validOn" | "price" | "quantityLimit" | "unpaidHoldLimit" | "holdMinutes" | "maxUnpaidPerEmail" | "reference" | "reason", string>>;

/** A failed request, with the server's code so a rule about one field can be shown at that field. */
class SendError extends Error {
  constructor(message: string, readonly code: string) { super(message); }
}

async function send(url: string, method: "PUT" | "POST" | "PATCH", body: unknown) {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new SendError(typeof result.message === "string" ? result.message : "That could not be saved.", typeof result.error === "string" ? result.error : "");
  return result;
}

/** Which field a server rule is about, so the message shows at that field and in the summary. */
const SERVER_FIELD_CODES: Record<string, keyof FieldErrors> = {
  DATE_OUTSIDE_EVENT: "validOn",
  DATE_LOCKED: "validOn",
  DUPLICATE_TYPE: "name",
  LIMIT_BELOW_SOLD: "quantityLimit",
  UNPAID_LIMIT_ABOVE_QUANTITY: "unpaidHoldLimit",
};

/** The summary items for a set of field errors, in form order, each linking to its control (`${ids}-${key}`). */
function summaryFor(ids: string, errors: FieldErrors, labels: Array<[keyof FieldErrors, string]>): ErrorSummaryItem[] {
  return labels.flatMap(([key, label]) => (errors[key] ? [{ targetId: `${ids}-${key}`, message: summaryMessage(label, errors[key] as string) }] : []));
}

/**
 * Closing a dialog that has typed values asks first (Close, Back and Escape all come here); nothing closes mid-save, so a
 * failure shows in the open dialog.
 */
function useDiscardClose(dirty: boolean, submitting: boolean, close: () => void) {
  const [asking, setAsking] = useState(false);
  const requestClose = () => {
    if (submitting) return;
    if (dirty) { setAsking(true); return; }
    close();
  };
  const dialog = (
    <ConfirmDialog cancelLabel="Keep editing" confirmLabel="Discard changes" destructive onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); close(); }} open={asking} title="Discard your changes?">
      <p>You have unsaved edits. If you close now they are lost. Keep editing to save them first.</p>
    </ConfirmDialog>
  );
  return { requestClose, dialog };
}

const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : null);

/** The hold time and the most unpaid passes one buyer may hold. Nothing is on sale until both are set. */
export function DayPassSettingsForm({ eventId, holdMinutes, maxUnpaidPerEmail }: { eventId: string; holdMinutes: number | null; maxUnpaidPerEmail: number | null }) {
  const router = useRouter();
  const ids = useId();
  const [submitting, setSubmitting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  useUnsavedChangesGuard(dirty);
  const fp = (key: keyof FieldErrors) => ({ id: `${ids}-${key}`, ...fieldErrorProps(`${ids}-${key}-error`, errors[key]) });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const hold = wholeNumber(String(form.get("holdMinutes") ?? ""));
    const limit = wholeNumber(String(form.get("maxUnpaidPerEmail") ?? ""));
    setMessage(null);
    const next: FieldErrors = {};
    if (hold === null || hold < HOLD_MINUTES_MIN || hold > HOLD_MINUTES_MAX) next.holdMinutes = `Enter a whole number of minutes from ${HOLD_MINUTES_MIN} to ${HOLD_MINUTES_MAX}.`;
    if (limit === null || limit < 1 || limit > MAX_UNPAID_PER_EMAIL_MAX) next.maxUnpaidPerEmail = `Enter a whole number from 1 to ${MAX_UNPAID_PER_EMAIL_MAX}.`;
    setErrors(next);
    if (Object.keys(next).length > 0) { showSummary(summaryFor(ids, next, [["holdMinutes", "Hold time"], ["maxUnpaidPerEmail", "Order limit"]])); return; }
    clearSummary();
    setSubmitting(true);
    setMessage(null);
    try {
      await send(`/api/events/${encodeURIComponent(eventId)}/day-passes/settings`, "PUT", { holdMinutes: hold, maxUnpaidPerEmail: limit });
      setDirty(false);
      setMessage({ tone: "success", text: savedMessage() });
      router.refresh();
    } catch (caught) {
      showSummary([{ targetId: null, message: notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved.") }]);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form className={styles.stack} noValidate onInput={() => setDirty(true)} onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      <div className={styles.row}>
        <label>Minutes an unpaid order holds its passes
          <input defaultValue={holdMinutes ?? ""} inputMode="numeric" name="holdMinutes" required type="number" {...fp("holdMinutes")} />
          <FieldError id={`${ids}-holdMinutes-error`}>{errors.holdMinutes}</FieldError>
        </label>
        <label>Most unpaid passes one buyer can hold at once
          <input defaultValue={maxUnpaidPerEmail ?? ""} inputMode="numeric" name="maxUnpaidPerEmail" required type="number" {...fp("maxUnpaidPerEmail")} />
          <FieldError id={`${ids}-maxUnpaidPerEmail-error`}>{errors.maxUnpaidPerEmail}</FieldError>
        </label>
        <SubmitButton label="Save settings" submitting={submitting} submittingLabel="Saving…" />
      </div>
      <p className={styles.note}>The hold time is between {HOLD_MINUTES_MIN} minutes and 7 days. After it, an unpaid order stops holding its passes and they can be bought again. It applies to orders placed from now on. The order limit is counted by buyer email, across all passes, while orders are unpaid.</p>
      <FormMessage message={message?.text ?? ""} tone={message?.tone ?? "error"} />
    </form>
  );
}

/** Adds a pass type, or edits one. Price is typed in dollars here and sent as whole cents. */
export function DayPassTypeEditor({ eventId, type }: { eventId: string; type?: TypeRow }) {
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [dirty, setDirty] = useState(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const { requestClose, dialog: discardDialog } = useDiscardClose(dirty, submitting, () => setOpen(false));
  useUnsavedChangesGuard(open && dirty);
  const fp = (key: keyof FieldErrors) => ({ id: `${ids}-${key}`, ...fieldErrorProps(`${ids}-${key}-error`, errors[key]) });

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const priceCents = dollarsToCents(text("price"));
    const limit = wholeNumber(text("quantityLimit"));
    const unpaid = wholeNumber(text("unpaidHoldLimit"));
    const next: FieldErrors = {};
    if (text("name").length < 2) next.name = "Enter a name for the pass.";
    if (!type?.hasOrders && !text("validOn")) next.validOn = "Choose the day the pass is valid.";
    if (priceCents === null || priceCents < 1) next.price = "Enter the price in dollars above zero, for example 15 or 15.50.";
    if (limit === null || limit < 1) next.quantityLimit = "Enter how many passes can be sold, as a whole number.";
    if (unpaid === null || unpaid < 1) next.unpaidHoldLimit = "Enter how many can be held unpaid, as a whole number.";
    else if (limit !== null && unpaid > limit) next.unpaidHoldLimit = "This can't be more than the quantity limit.";
    setErrors(next);
    if (Object.keys(next).length > 0) { showSummary(summaryFor(ids, next, [["name", "Name"], ["validOn", "Valid on"], ["price", "Price"], ["quantityLimit", "Quantity limit"], ["unpaidHoldLimit", "Unpaid hold limit"]])); return; }
    clearSummary();
    const body = { name: text("name"), ...(type?.hasOrders ? {} : { validOn: text("validOn") }), priceCents, quantityLimit: limit, unpaidHoldLimit: unpaid };
    setSubmitting(true);
    try {
      const base = `/api/events/${encodeURIComponent(eventId)}/day-passes/types`;
      if (type) await send(`${base}/${encodeURIComponent(type.id)}`, "PATCH", body);
      else await send(base, "POST", body);
      setDirty(false);
      setOpen(false);
      router.refresh();
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : "That could not be saved.";
      const field = caught instanceof SendError ? SERVER_FIELD_CODES[caught.code] : undefined;
      if (field) {
        const fieldErrors: FieldErrors = { [field]: message };
        setErrors(fieldErrors);
        showSummary(summaryFor(ids, fieldErrors, [["name", "Name"], ["validOn", "Valid on"], ["price", "Price"], ["quantityLimit", "Quantity limit"], ["unpaidHoldLimit", "Unpaid hold limit"]]));
      } else {
        showSummary([{ targetId: null, message: notSavedMessage(message) }]);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <button className={type ? "secondary-button" : "primary-button"} type="button" onClick={() => { clearSummary(); setErrors({}); setDirty(false); setOpen(true); }}>
        {type ? <>Edit<span className="sr-only"> {type.name}</span></> : "Add a pass"}
      </button>
      {open && (
        <EditorDialog closeLabel="Close" eyebrow={type ? type.name : undefined} onRequestClose={requestClose} title={type ? "Edit this pass" : "Add a pass"}>
          <form className="form-stack" noValidate onInput={() => setDirty(true)} onSubmit={submit}>
            {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
            <label>Name
              <input autoComplete="off" defaultValue={type?.name ?? ""} maxLength={80} name="name" required {...fp("name")} />
              <FieldError id={`${ids}-name-error`}>{errors.name}</FieldError>
            </label>
            <label>Valid on
              <input defaultValue={type?.validOn ?? ""} disabled={type?.hasOrders} name="validOn" required type="date" {...fp("validOn")} />
              <FieldError id={`${ids}-validOn-error`}>{errors.validOn}</FieldError>
            </label>
            <p className={styles.note}>{type?.hasOrders ? "This pass already has orders, so its day can't change. Switch it off and add a new pass for another day." : "It must be a day the event is held."}</p>
            <label>Price in dollars
              <input autoComplete="off" defaultValue={type ? centsToDollarsText(type.priceCents) : ""} inputMode="decimal" name="price" required {...fp("price")} />
              <FieldError id={`${ids}-price-error`}>{errors.price}</FieldError>
            </label>
            {type && <p className={styles.note}>A new price applies to orders placed after you save. Orders already placed keep their price.</p>}
            <label>Quantity limit
              <input defaultValue={type?.quantityLimit ?? ""} inputMode="numeric" name="quantityLimit" required type="number" {...fp("quantityLimit")} />
              <FieldError id={`${ids}-quantityLimit-error`}>{errors.quantityLimit}</FieldError>
            </label>
            <label>Most that unpaid orders can hold at once
              <input defaultValue={type?.unpaidHoldLimit ?? ""} inputMode="numeric" name="unpaidHoldLimit" required type="number" {...fp("unpaidHoldLimit")} />
              <FieldError id={`${ids}-unpaidHoldLimit-error`}>{errors.unpaidHoldLimit}</FieldError>
            </label>
            <div className="form-actions">
              <button className="secondary-button" disabled={submitting} type="button" onClick={requestClose}>Back</button>
              <SubmitButton label={type ? "Save pass" : "Add pass"} submitting={submitting} submittingLabel="Saving…" />
            </div>
          </form>
        </EditorDialog>
      )}
      {discardDialog}
    </>
  );
}

export function DayPassTypeToggle({ eventId, type }: { eventId: string; type: TypeRow }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  async function toggle() {
    setBusy(true);
    setMessage(null);
    try {
      await send(`/api/events/${encodeURIComponent(eventId)}/day-passes/types/${encodeURIComponent(type.id)}`, "PATCH", { isActive: !type.isActive });
      setMessage({ tone: "success", text: savedMessage() });
      router.refresh();
    } catch (caught) {
      setMessage({ tone: "error", text: notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved.") });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="secondary-button" disabled={busy} type="button" onClick={toggle}>{type.isActive ? "Switch off" : "Switch on"}<span className="sr-only"> {type.name}</span></button>
      <FormMessage message={message?.text ?? ""} tone={message?.tone ?? "error"} />
    </>
  );
}

type OrderAction = "MARK_PAID" | "CANCEL" | "CLEAR_BUYER";
const titles: Record<OrderAction, string> = { MARK_PAID: "Mark paid", CANCEL: "Cancel this order", CLEAR_BUYER: "Clear buyer details" };
const buttonLabels: Record<OrderAction, string> = { MARK_PAID: "Mark paid", CANCEL: "Cancel order", CLEAR_BUYER: "Clear buyer details" };

/** Mark paid (a payment already received), cancel an unpaid order, or clear the buyer's details from one never paid. Never charges anyone. */
export function DayPassOrderActions({ eventId, orderId, code, status, totalCents, canClearBuyer, buyerCleared }: { eventId: string; orderId: string; code: string; status: "PENDING" | "PAID" | "CANCELLED"; totalCents: number; canClearBuyer: boolean; buyerCleared: boolean }) {
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState<OrderAction | null>(null);
  const [method, setMethod] = useState<DayPassRecordedMethod>("CASH");
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [done, setDone] = useState("");
  const [dirty, setDirty] = useState(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const { requestClose, dialog: discardDialog } = useDiscardClose(dirty, submitting, () => setOpen(null));
  useUnsavedChangesGuard(open !== null && dirty);
  const fp = (key: keyof FieldErrors) => ({ id: `${ids}-${key}`, ...fieldErrorProps(`${ids}-${key}-error`, errors[key]) });
  // One id per opened form, kept for a retry so a second tap cannot apply the action twice.
  const requestId = useRef("");
  // An order whose buyer details were deleted can no longer be changed, so it offers nothing.
  const actions: OrderAction[] = buyerCleared ? [] : [...(status === "PENDING" ? (["MARK_PAID", "CANCEL"] as const) : []), ...(canClearBuyer ? (["CLEAR_BUYER"] as const) : [])];

  function openForm(action: OrderAction) {
    requestId.current = crypto.randomUUID();
    setMethod("CASH");
    clearSummary();
    setErrors({});
    setDirty(false);
    setDone("");
    setOpen(action);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => String(form.get(name) ?? "").trim();
    const next: FieldErrors = {};
    if (open === "MARK_PAID" && method !== "CASH" && !text("reference")) next.reference = method === "CHECK" ? "Enter the check number." : "Enter the Square receipt or transaction reference.";
    if (open === "CANCEL" && text("reason").length < 3) next.reason = "Enter a reason.";
    setErrors(next);
    if (Object.keys(next).length > 0) { showSummary(summaryFor(ids, next, [["reference", method === "CHECK" ? "Check number" : "Payment reference"], ["reason", "Reason"]])); return; }
    clearSummary();
    const body = open === "MARK_PAID"
      ? { action: open, clientRequestId: requestId.current, method, reference: text("reference") || undefined }
      : open === "CANCEL" ? { action: open, clientRequestId: requestId.current, reason: text("reason"), emailReason: true } : { action: open, clientRequestId: requestId.current };
    setSubmitting(true);
    try {
      await send(`/api/events/${encodeURIComponent(eventId)}/day-passes/orders/${encodeURIComponent(orderId)}/actions`, "POST", body);
      setDirty(false);
      setOpen(null);
      setDone(savedMessage());
      router.refresh();
    } catch (caught) {
      showSummary([{ targetId: null, message: notSavedMessage(caught instanceof Error ? caught.message : "The order could not be changed.") }]);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {actions.length === 0 ? <span className={styles.note}>No actions</span> : (
        <div className={styles.actions}>
          {actions.map((action) => <button className="secondary-button" key={action} type="button" onClick={() => openForm(action)}>{buttonLabels[action]}<span className="sr-only"> for {code}</span></button>)}
        </div>
      )}
      <FormMessage message={done} tone="success" />
      {open && (
        <EditorDialog closeLabel="Close" eyebrow={code} onRequestClose={requestClose} title={titles[open]}>
          <form className="form-stack" noValidate onInput={() => setDirty(true)} onSubmit={submit}>
            {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
            {open === "MARK_PAID" && (
              <>
                <p className={styles.note}>This records a payment you already received. It does not charge anyone. Amount: {formatDayPassMoney(totalCents)}, the full order total.</p>
                <label>Payment method
                  <select name="method" value={method} onChange={(event) => setMethod(event.target.value as DayPassRecordedMethod)}>
                    {(Object.keys(DAY_PASS_RECORDED_METHOD_LABELS) as DayPassRecordedMethod[]).map((key) => <option key={key} value={key}>{DAY_PASS_RECORDED_METHOD_LABELS[key]}</option>)}
                  </select>
                </label>
                {method !== "CASH" && (
                  <label>{method === "CHECK" ? "Check number" : "Square receipt or transaction reference"}
                    <input autoComplete="off" maxLength={60} name="reference" required {...fp("reference")} aria-describedby={errors.reference ? `${ids}-reference-help ${ids}-reference-error` : `${ids}-reference-help`} />
                    <span className="field-help" id={`${ids}-reference-help`}>Number only, no names.</span>
                    <FieldError id={`${ids}-reference-error`}>{errors.reference}</FieldError>
                  </label>
                )}
              </>
            )}
            {open === "CANCEL" && (
              <>
                <p className={styles.note}>This frees the passes. A paid order can&apos;t be cancelled here, because that would be a refund.</p>
                <label>Reason <small>Emailed to the buyer</small>
                  <textarea maxLength={300} name="reason" required rows={3} {...fp("reason")} />
                  <FieldError id={`${ids}-reason-error`}>{errors.reason}</FieldError>
                </label>
              </>
            )}
            {open === "CLEAR_BUYER" && <p className={styles.note}>This removes the buyer&apos;s name and email from this order, which was never paid. The order, its passes and its total stay for the record, and a typed cancel reason is removed too. It can&apos;t be undone.</p>}
            <div className="form-actions">
              <button className="secondary-button" disabled={submitting} type="button" onClick={requestClose}>Back</button>
              <SubmitButton label={buttonLabels[open]} submitting={submitting} submittingLabel="Saving…" />
            </div>
          </form>
        </EditorDialog>
      )}
      {discardDialog}
    </>
  );
}
