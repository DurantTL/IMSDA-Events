"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { announceClubForms } from "@/components/club-forms-status";
import { savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { madeFormSendOutcomeText, type MadeFormSendOutcome } from "@/modules/club-made-forms/domain";
import styles from "./club-made-form.module.css";

type SendResult = { memberId: string; name: string; outcome: MadeFormSendOutcome };

const apiBase = (organizationId: string, formId: string) => `/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/made/${encodeURIComponent(formId)}`;

async function post(url: string, body?: Record<string, unknown>) {
  const response = await fetch(url, { method: "POST", ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => ({})) as { message?: string; sent?: number; results?: SendResult[]; reopened?: boolean };
  return { ok: response.ok, result };
}

/**
 * Sends the form to the chosen members (#2098): a child's parent or guardian, or an adult's own email. Each address gets its own email. A
 * member with no email to send to can't be picked.
 */
export function SendMadeFormPanel({ organizationId, formId, choices, defaultDays, rosterHref }: {
  organizationId: string;
  formId: string;
  choices: Array<{ id: string; name: string; adult: boolean; hasEmail: boolean }>;
  defaultDays: number;
  rosterHref: string;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([]);
  const [days, setDays] = useState(String(defaultDays));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<SendResult[]>([]);
  useUnsavedChangesGuard(selected.length > 0, "You have not sent this form yet. Leave this page and discard your choices?");
  const sendable = choices.filter((choice) => choice.hasEmail);
  const allSelected = sendable.length > 0 && selected.length === sendable.length;

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setResults([]);
    try {
      const { ok, result } = await post(`${apiBase(organizationId, formId)}/send`, { memberIds: selected, expiresInDays: Number(days) });
      if (!ok) {
        setError(result.message ?? "The form could not be sent.");
        return;
      }
      setResults(result.results ?? []);
      setSelected([]);
      announceClubForms(`${result.sent ?? 0} ${result.sent === 1 ? "form" : "forms"} sent.`);
      router.refresh();
    } catch {
      setError("The form could not be sent. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="form-stack" noValidate onSubmit={send}>
      {choices.length === 0 ? (
        <p className="field-help">Every member on this year&apos;s roster already has this form. Use Resend below to send one again.</p>
      ) : (
        <>
          <p className="field-help">Choose the members. A child&apos;s parent or guardian gets the private link; an adult gets it at their own email. Each gets their own link by email. A link works once and shows nothing else about the club. Sending locks the questions.</p>
          <label className="checkbox-label">
            <input checked={allSelected} disabled={sendable.length === 0} onChange={(event) => setSelected(event.target.checked ? sendable.map((choice) => choice.id) : [])} type="checkbox" />
            Choose everyone with an email on file ({sendable.length})
          </label>
          <ul className={styles.choices}>
            {choices.map((choice) => (
              <li key={choice.id}>
                <label className="checkbox-label">
                  <input
                    checked={selected.includes(choice.id)}
                    disabled={!choice.hasEmail}
                    onChange={(event) => setSelected((current) => (event.target.checked ? [...current, choice.id] : current.filter((id) => id !== choice.id)))}
                    type="checkbox"
                  />
                  <span translate="no">{choice.name}</span>
                  {!choice.hasEmail && <small className="field-help"> {choice.adult ? "No email on file" : "No parent or emergency contact email on the roster"}</small>}
                </label>
              </li>
            ))}
          </ul>
          {choices.some((choice) => !choice.hasEmail) && <p className="field-help"><a href={rosterHref}>Add an email on the roster</a>, then come back to send.</p>}
          <label>Links expire after (days)
            <input max={30} min={1} onChange={(event) => setDays(event.target.value)} required type="number" value={days} />
          </label>
        </>
      )}
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {results.length > 0 && (
        <ul aria-label="Send results" className={styles.results} role="status">
          {results.map((result) => <li key={result.memberId}><span translate="no">{result.name || "Unknown member"}</span>: {madeFormSendOutcomeText[result.outcome]}</li>)}
        </ul>
      )}
      {choices.length > 0 && (
        <div className="intro-actions">
          <SubmitButton className="primary-button" disabled={selected.length === 0} icon={<Send aria-hidden="true" size={14} />} label={`Send to ${selected.length} ${selected.length === 1 ? "family" : "families"}`} submitting={saving} submittingLabel="Sending…" />
        </div>
      )}
    </form>
  );
}

/** Sends one member's form again: a lost email, or a link that expired. Only the newest link works. */
export function ResendMadeFormButton({ organizationId, formId, memberId, name }: { organizationId: string; formId: string; memberId: string; name: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  async function resend() {
    setSaving(true);
    setMessage("");
    setFailed(false);
    try {
      const { ok, result } = await post(`${apiBase(organizationId, formId)}/send`, { memberIds: [memberId], resend: true });
      const outcome = result.results?.[0]?.outcome;
      if (!ok || outcome !== "SENT") {
        setFailed(true);
        setMessage(!ok ? result.message ?? "The form could not be sent." : outcome ? madeFormSendOutcomeText[outcome] : "The form could not be sent.");
        return;
      }
      setMessage("Sent again.");
      announceClubForms("Form sent again.");
      router.refresh();
    } catch {
      setFailed(true);
      setMessage("The form could not be sent. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button className="secondary-button" disabled={saving} onClick={resend} type="button">
        <Send aria-hidden="true" size={13} /> {saving ? "Sending…" : "Resend"}<span className="sr-only"> for {name}</span>
      </button>
      {message && <small className={failed ? "club-report-problem" : "field-help"} role={failed ? "alert" : "status"}>{message}</small>}
    </>
  );
}

/** Withdraws one family's open link. */
export function RevokeMadeFormLinkButton({ organizationId, formId, linkId, name }: { organizationId: string; formId: string; linkId: string; name: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function revoke() {
    if (!(await askConfirm({
      title: `Withdraw the link for ${name}`,
      body: <p>The link in their email will stop working. You can send the form again with Resend.</p>,
      confirmLabel: "Withdraw link",
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const { ok, result } = await post(`${apiBase(organizationId, formId)}/links/${encodeURIComponent(linkId)}/revoke`);
      if (!ok) {
        setError(result.message ?? "The link could not be withdrawn.");
        return;
      }
      announceClubForms("Link withdrawn.");
      router.refresh();
    } catch {
      setError("The link could not be withdrawn. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={revoke} type="button">{saving ? "Withdrawing…" : "Revoke"}<span className="sr-only"> the link for {name}</span></button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** Deletes one family's answer and their link, so the form can be sent to them again. The server refuses an answer paid by card. */
export function DeleteMadeFormReplyButton({ organizationId, formId, replyId, name, markedPaid = false }: { organizationId: string; formId: string; replyId: string; name: string; markedPaid?: boolean }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function remove() {
    if (!(await askConfirm({
      title: `Delete the answer from ${name}`,
      body: <p>This deletes their answers and their link. You can send the form to them again afterwards.{markedPaid && " It is ticked Paid: that mark is deleted with the answer, so keep your own record of the payment."} This can&apos;t be undone.</p>,
      confirmLabel: "Delete answer",
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const { ok, result } = await post(`${apiBase(organizationId, formId)}/replies/${encodeURIComponent(replyId)}/delete`);
      if (!ok) {
        setError(result.message ?? "The answer could not be deleted.");
        return;
      }
      announceClubForms("Answer deleted.");
      router.refresh();
    } catch {
      setError("The answer could not be deleted. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={remove} type="button">{saving ? "Deleting…" : "Delete"}<span className="sr-only"> the answer from {name}</span></button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** Closes the form: links still open stop working and nothing more can be sent. Answers already in stay. */
export function CloseMadeFormButton({ organizationId, formId, waitingCount }: { organizationId: string; formId: string; waitingCount: number }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function close() {
    if (!(await askConfirm({
      title: "Close this form",
      body: <p>{waitingCount > 0 ? `${waitingCount} ${waitingCount === 1 ? "link that hasn't" : "links that haven't"} been answered will stop working. ` : ""}Answers already in stay. You can&apos;t send this form to more families.</p>,
      confirmLabel: "Close form",
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const { ok, result } = await post(`${apiBase(organizationId, formId)}/close`);
      if (!ok) {
        setError(result.message ?? "The form could not be closed.");
        return;
      }
      announceClubForms("Form closed.");
      router.refresh();
    } catch {
      setError("The form could not be closed. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={close} type="button">{saving ? "Closing…" : "Close form"}</button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** The director's own Paid tick for one reply. It records what the director collected by hand; no money moves here. */
export function PaidTick({ organizationId, formId, replyId, paid, name, closesCardCharge = false }: { organizationId: string; formId: string; replyId: string; paid: boolean; name: string; closesCardCharge?: boolean }) {
  const router = useRouter();
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  // Moves at once, is held while saving and goes back if the save fails.
  const [checked, setChecked] = useState(paid);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [reopened, setReopened] = useState(false);

  async function change(next: boolean) {
    if (saving) return;
    // Ticking Paid on a reply with an open card payment closes that card payment link, so it is asked first.
    if (next && closesCardCharge && !(await askConfirm({
      title: `Mark ${name} as paid`,
      body: <p>This closes the card payment link for this family. If you clear the tick later, the card payment opens again and you can make a new link from Charges.</p>,
      confirmLabel: "Mark paid and close the link",
    }))) return;
    const before = checked;
    setChecked(next);
    setSaving(true);
    setError("");
    setReopened(false);
    try {
      const { ok, result } = await post(`${apiBase(organizationId, formId)}/replies/${encodeURIComponent(replyId)}/paid`, { paid: next });
      if (!ok) {
        setChecked(before);
        setError(result.message ?? "Paid could not be saved.");
        return;
      }
      if (result.reopened === true) setReopened(true);
      announceClubForms(savedMessage());
      router.refresh();
    } catch {
      setChecked(before);
      setError("Paid could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <label className="checkbox-label">
        <input checked={checked} disabled={saving} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        Paid<span className="sr-only"> by {name}</span>
      </label>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
      {reopened && <small className="field-help" role="status">The card payment is open again. Make a new pay link from Charges.</small>}
    </>
  );
}

/**
 * Deletes a form nobody has answered (#2146): a draft, or a sent form with no replies. The server refuses once someone
 * has answered: a form with replies can only be closed.
 */
export function DeleteMadeFormDraftButton({ organizationId, formId, formsHref, sent = false }: { organizationId: string; formId: string; formsHref: string; sent?: boolean }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const noun = sent ? "form" : "draft";

  async function remove() {
    if (!(await askConfirm({
      title: `Delete this ${noun}`,
      body: sent
        ? <p>Nobody has answered this form yet. The form and its questions will be deleted, and the links already sent will stop working. This can&apos;t be undone.</p>
        : <p>The draft and its questions will be deleted. This can&apos;t be undone.</p>,
      confirmLabel: `Delete ${noun}`,
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(apiBase(organizationId, formId), { method: "DELETE" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? `The ${noun} could not be deleted.`);
        return;
      }
      router.push(sent ? `${formsHref}?deleted=form` : `${formsHref}?draftDeleted=1`);
    } catch {
      setError(`The ${noun} could not be deleted. Check your connection and try again.`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={remove} type="button">{saving ? "Deleting…" : `Delete ${noun}`}</button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}
