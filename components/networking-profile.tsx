"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import styles from "@/components/networking.module.css";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { BLOCK_RETENTION_TEXT, NETWORKING_RETENTION_TEXT, SAFETY_REPORT_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { CHURCH_MAX, DISPLAY_NAME_MAX, HEADLINE_MAX, INTERESTS_MAX } from "@/modules/networking/domain";

type Profile = { displayName: string; headline: string; interests: string; church: string };
type Message = { tone: "success" | "error"; text: string } | null;

const fields = [
  { key: "displayName", label: "Name others will see", max: DISPLAY_NAME_MAX },
  { key: "headline", label: "Short headline (optional)", max: HEADLINE_MAX },
  { key: "interests", label: "Interest words (optional)", max: INTERESTS_MAX },
  { key: "church", label: "Church (optional)", max: CHURCH_MAX },
] as const;

/** The opt-in profile (#87): only these four lines are ever shown to anyone. */
export function NetworkingProfileForm({ eventId, profile }: { eventId: string; profile: Profile | null }) {
  const router = useRouter();
  const saved = profile ?? { displayName: "", headline: "", interests: "", church: "" };
  const [values, setValues] = useState<Profile>(saved);
  const [agreed, setAgreed] = useState(Boolean(profile));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const dirty = fields.some((field) => values[field.key] !== saved[field.key]);
  useUnsavedChangesGuard(dirty && !busy, "Your networking profile isn't saved. Leave this page?");

  async function save(event: FormEvent) {
    event.preventDefault();
    setMessage(null);
    clearSummary();
    if (!agreed) {
      showSummary([{ targetId: "networking-agree", message: summaryMessage("Agreement", "Tick the box to show your profile.") }]);
      return;
    }
    setBusy(true);
    const result = await submitJson("/api/attendee/networking/profile", { eventId, ...values, confirm: true }, { fallbackMessage: "Your profile was not saved.", idempotent: true });
    setBusy(false);
    if (result.ok) {
      setMessage({ tone: "success", text: savedMessage(profile ? "Your profile is updated." : "You've joined networking.") });
      router.refresh();
      return;
    }
    const issues = result.body.issues as Array<{ field: string; message: string }> | undefined;
    const known = issues?.filter((issue) => fields.some((field) => field.key === issue.field)) ?? [];
    if (known.length) showSummary(known.map((issue) => ({ targetId: `networking-${issue.field}`, message: summaryMessage(fields.find((field) => field.key === issue.field)!.label, issue.message) })));
    else setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) });
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => { void save(event); }}>
      {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} action="saving" />}
      {fields.map((field) => (
        <label key={field.key}>
          {field.label}
          <input autoComplete="off" id={`networking-${field.key}`} maxLength={field.max} onChange={(event) => { setValues((current) => ({ ...current, [field.key]: event.target.value })); clearSummary(); }} type="text" value={values[field.key]} />
        </label>
      ))}
      <label className={styles.check}>
        <input checked={agreed} id="networking-agree" onChange={(event) => { setAgreed(event.target.checked); clearSummary(); }} type="checkbox" />
        Show these to other adults who joined networking for this event
      </label>
      <p className={`field-help ${styles.help}`}>Your email, phone, photo, room and registration are never shown. {NETWORKING_RETENTION_TEXT} {SAFETY_REPORT_RETENTION_TEXT} {BLOCK_RETENTION_TEXT}</p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : profile ? "Save profile" : "Join networking"}</button>
      </div>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
    </form>
  );
}

/** Leaving works even after the event team turns networking off. */
export function LeaveNetworkingButton({ eventId }: { eventId: string }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  async function leave() {
    const sure = await confirm({ title: "Leave networking", body: "Your profile is deleted and your meeting requests and meetings are cancelled.", confirmLabel: "Leave networking", destructive: true });
    if (!sure) return;
    setBusy(true);
    setMessage(null);
    const result = await submitJson("/api/attendee/networking/profile", { eventId }, { method: "DELETE", fallbackMessage: "You were not removed." });
    setBusy(false);
    if (!result.ok) { setMessage({ tone: "error", text: notSavedMessage(String(result.body.message ?? "Try again.")) }); return; }
    setMessage({ tone: "success", text: savedMessage("You left networking.") });
    router.refresh();
  }

  return (
    <div className={styles.actions}>
      <button className="secondary-button" disabled={busy} onClick={() => { void leave(); }} type="button">Leave networking</button>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {confirmDialog}
    </div>
  );
}
