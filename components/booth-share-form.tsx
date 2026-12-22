"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { PhoneInput } from "@/components/phone-input";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "@/components/exhibitor-leads.module.css";
import { submitJson } from "@/lib/submit-json";
import { SHARED_CARD_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { LEAD_CHURCH_MAX } from "@/modules/exhibitor-leads/domain";

type Card = { name: string; email: string; phone: string };
type Shared = { leadId: string; name: string; email: string; phone: string; church: string } | null;

/** The card exactly as it will be shared (#87): name and email, plus phone and church only when the person ticks them. */
export function BoothShareForm({ token, exhibitorName, card, shared }: { token: string; exhibitorName: string; card: Card; shared: Shared }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [sharePhone, setSharePhone] = useState(Boolean(shared?.phone));
  const [shareChurch, setShareChurch] = useState(Boolean(shared?.church));
  const [phone, setPhone] = useState(shared?.phone || card.phone);
  const [church, setChurch] = useState(shared?.church ?? "");
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [phoneError, setPhoneError] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  useUnsavedChangesGuard(dirty && !busy, "You changed what to share and haven't saved it. Leave this page?");

  async function share(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    setPhoneError("");
    clearSummary();
    const result = await submitJson("/api/attendee/booth-shares", {
      token, phone: sharePhone ? phone : "", church: shareChurch ? church : "", confirm: true,
    }, { fallbackMessage: "Your card was not shared.", idempotent: true });
    setBusy(false);
    if (result.ok) {
      setDirty(false);
      setMessage({ tone: "success", text: savedMessage(`${exhibitorName} can now see your card.`) });
      router.refresh();
      return;
    }
    const text = String(result.body.message ?? "Try again.");
    const issues = result.body.issues as Array<{ field: string }> | undefined;
    if (issues?.some((issue) => issue.field === "phone")) {
      setPhoneError(text);
      showSummary([{ targetId: "booth-phone", message: summaryMessage("Phone", text) }]);
      return;
    }
    setMessage({ tone: "error", text: notSavedMessage(text) });
  }

  async function withdraw() {
    if (!shared) return;
    const sure = await confirm({ title: `Stop sharing with ${exhibitorName}`, body: "They will no longer see your card, and the details are cleared.", confirmLabel: "Stop sharing", destructive: true });
    if (!sure) return;
    setBusy(true);
    setMessage(null);
    const result = await submitJson("/api/attendee/booth-shares", { leadId: shared.leadId }, { method: "DELETE", fallbackMessage: "Your share was not removed." });
    setBusy(false);
    if (!result.ok) { setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) }); return; }
    setDirty(false);
    setMessage({ tone: "success", text: savedMessage("You stopped sharing.") });
    router.refresh();
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => { void share(event); }}>
      {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} action="sharing" />}
      <div>
        <p><strong>Name:</strong> <span translate="no">{shared ? shared.name : card.name}</span></p>
        <p><strong>Email:</strong> <span translate="no">{shared ? shared.email : card.email}</span></p>
        {shared && (shared.name !== card.name || shared.email !== card.email) && (
          <p className={`field-help ${styles.help}`}>If you update, they get your current details: <span translate="no">{card.name}, {card.email}</span></p>
        )}
      </div>
      <label className={styles.check}>
        <input checked={sharePhone} onChange={(event) => { setSharePhone(event.target.checked); setDirty(true); }} type="checkbox" />
        Also share my phone number
      </label>
      {sharePhone && (
        <label htmlFor="booth-phone">
          Phone
          <PhoneInput error={phoneError} id="booth-phone" label="Phone" onValueChange={(value) => { setPhone(value); setPhoneError(""); clearSummary(); setDirty(true); }} value={phone} />
        </label>
      )}
      <label className={styles.check}>
        <input checked={shareChurch} onChange={(event) => { setShareChurch(event.target.checked); setDirty(true); }} type="checkbox" />
        Also share my church
      </label>
      {shareChurch && (
        <label>
          Church
          <input autoComplete="off" maxLength={LEAD_CHURCH_MAX} onChange={(event) => { setChurch(event.target.value); setDirty(true); }} type="text" value={church} />
        </label>
      )}
      <p className={`field-help ${styles.help}`}>Nothing else from your registration is shared. You can stop sharing at any time. {SHARED_CARD_RETENTION_TEXT}</p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : shared ? "Update what I share" : "Share my card"}</button>
        {shared && <button className="secondary-button" disabled={busy} onClick={() => { void withdraw(); }} type="button">Stop sharing</button>}
      </div>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {confirmDialog}
    </form>
  );
}
