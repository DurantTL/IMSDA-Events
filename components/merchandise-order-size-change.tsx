"use client";

import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { EditorDialog } from "@/components/editor-dialog";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { merchandiseEndpoint } from "@/components/merchandise-admin-ui";
import type { StaffMerchandiseOrder } from "@/modules/merchandise/order-list-domain";
import styles from "./merchandise-orders-panel.module.css";

/**
 * Change one item's size on an unpaid order (#148). Shown only for a pending order to staff who may act on orders;
 * the server checks the order's status, the access and the stock again. The reason is required and kept in the order history.
 */
export function MerchandiseOrderSizeChange({ eventId, orderId, purchaserName, lines, sizeOptions }: {
  eventId: string;
  orderId: string;
  purchaserName: string;
  lines: StaffMerchandiseOrder["lines"];
  sizeOptions: Record<string, Array<{ id: string; label: string }>>;
}) {
  const router = useRouter();
  const changeable = lines.filter((line) => line.productId && (sizeOptions[line.productId] ?? []).some((option) => option.id !== line.variantId));
  const [open, setOpen] = useState(false);
  const [lineId, setLineId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(open && dirty);
  // One id per opened form, kept for a retry of the same submission so a second tap cannot apply it twice.
  const requestId = useRef("");
  if (changeable.length === 0) return null;
  const line = changeable.find((candidate) => candidate.id === lineId) ?? changeable[0]!;
  const options = (sizeOptions[line.productId ?? ""] ?? []).filter((option) => option.id !== line.variantId);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(merchandiseEndpoint(eventId, `/orders/${encodeURIComponent(orderId)}/size`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientRequestId: requestId.current, lineId: line.id, variantId: String(form.get("variantId") ?? ""), reason: String(form.get("reason") ?? "").trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message ?? "The size could not be changed.");
      setDirty(false);
      setOpen(false);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "The size could not be changed."));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <div className={styles.actions}>
        <button className="secondary-button" type="button" onClick={() => { requestId.current = crypto.randomUUID(); setLineId(""); setError(""); setDirty(false); setOpen(true); }}>Change size<span className="sr-only"> for {purchaserName}</span></button>
      </div>
      {open && (
        <EditorDialog closeLabel="Close" eyebrow={purchaserName} onRequestClose={() => !submitting && setOpen(false)} title="Change size">
          <form className="form-stack" onInput={() => setDirty(true)} onSubmit={submit}>
            <p className={styles.note}>The price stays the same. A paid order&apos;s items can&apos;t be changed here.</p>
            {changeable.length > 1 && (
              <label>Item
                <select name="lineId" value={line.id} onChange={(event) => setLineId(event.target.value)}>
                  {changeable.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.productName} {candidate.variantLabel}</option>)}
                </select>
              </label>
            )}
            <label>New size
              <select name="variantId" key={line.id} required defaultValue="">
                <option disabled value="">Choose a size</option>
                {options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </label>
            <label>Reason<textarea name="reason" required minLength={3} maxLength={300} rows={3} /></label>
            <div className="form-actions">
              <button className="secondary-button" type="button" disabled={submitting} onClick={() => setOpen(false)}>Back</button>
              <SubmitButton label="Change size" submitting={submitting} submittingLabel="Saving…" />
            </div>
            <FormMessage tone="error" message={error} />
          </form>
        </EditorDialog>
      )}
    </>
  );
}
