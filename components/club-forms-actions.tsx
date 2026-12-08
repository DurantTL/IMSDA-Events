"use client";

import { announceClubForms } from "@/components/club-forms-status";
import { clubFormLinkRequestBody } from "@/components/club-form-link-body";
import { SubmitButton } from "@/components/submit-button";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Printer, Send } from "lucide-react";

/** Sends one single-use private link for a form to the one address the director types (#610). */
export function SendClubFormLink({
  organizationId,
  templateKey,
  formName,
  rosterMembers,
  defaultDays,
  asAreaCoordinator = false,
  primary = false,
  defaultRosterMemberId = "",
  triggerLabel,
}: {
  organizationId: string;
  templateKey: string;
  formName: string;
  rosterMembers: Array<{ id: string; name: string }>;
  defaultDays: number;
  /** An Area Coordinator sending for a club (#1221): posts to the coordinator's route, with no roster. */
  asAreaCoordinator?: boolean;
  /** The main action of its group (#1229): a filled button labelled "Send link". */
  primary?: boolean;
  /** The member the link is for, picked already (#1246: sending from a member's missing form). */
  defaultRosterMemberId?: string;
  /** Overrides the trigger button's words, for a row that needs to say who the link is for. */
  triggerLabel?: React.ReactNode;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [rosterMemberId, setRosterMemberId] = useState(defaultRosterMemberId);
  const [subjectName, setSubjectName] = useState("");
  const [days, setDays] = useState(String(defaultDays));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // The days value the form last started from; a link that sends leaves the director's chosen days in place (#1468).
  const [baseDays, setBaseDays] = useState(String(defaultDays));
  // Typed values waiting in the open send form; closing it, or a link that sent, clears this (#1468).
  const dirty = open && (email.trim() !== "" || subjectName.trim() !== "" || days !== baseDays || rosterMemberId !== defaultRosterMemberId);
  useUnsavedChangesGuard(dirty, "You have not sent this form link yet. Leave this page and discard it?");

  async function send(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const base = asAreaCoordinator ? "/api/attendee/area-clubs" : "/api/attendee/clubs";
      const response = await fetch(`${base}/${encodeURIComponent(organizationId)}/forms/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(clubFormLinkRequestBody({ templateKey, recipientEmail: email, rosterMemberId, subjectName, days, asAreaCoordinator })),
      });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) {
        setError(result.message ?? "The link could not be sent.");
        return;
      }
      setNotice("Link sent. It works once and then stops working.");
      setEmail("");
      setSubjectName("");
      setRosterMemberId(defaultRosterMemberId);
      setBaseDays(days);
      router.refresh();
    } catch {
      setError("The link could not be sent. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <div className="club-form-send">
        <button className={primary ? "primary-button" : "secondary-button"} onClick={() => setOpen(true)} type="button">
          <Send aria-hidden="true" size={14} /> {triggerLabel ?? (primary ? "Send link" : "Send a private link")}
        </button>
        {notice && <div className="inline-notice success" role="status">{notice}</div>}
      </div>
    );
  }
  return (
    <form className="club-form-send form-stack" onSubmit={send}>
      <p className="field-help">
        Email a private link to fill in <strong>{formName}</strong>. It goes to one address, works once, and shows nothing else about the club.
      </p>
      <div className="form-grid two-column">
        <label>Email address to send it to
          <input autoComplete="off" maxLength={160} onChange={(event) => setEmail(event.target.value)} required type="email" value={email} />
        </label>
        <label>Link expires after (days)
          <input max={30} min={1} onChange={(event) => setDays(event.target.value)} required type="number" value={days} />
        </label>
        {rosterMembers.length > 0 && (
          <label>Roster member it is for (optional)
            <select onChange={(event) => setRosterMemberId(event.target.value)} value={rosterMemberId}>
              <option value="">Not a roster member</option>
              {rosterMembers.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          </label>
        )}
        {!rosterMemberId && (
          <label>Label for your list (optional)
            <input maxLength={120} onChange={(event) => setSubjectName(event.target.value)} value={subjectName} />
          </label>
        )}
      </div>
      {notice && <div className="inline-notice success" role="status">{notice}</div>}
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      <div className="intro-actions">
        <SubmitButton className="primary-button" label="Send link" submitting={saving} submittingLabel="Sending…" />
        <button className="text-button" disabled={saving} onClick={() => { setOpen(false); setEmail(""); setSubjectName(""); setDays(baseDays); setRosterMemberId(defaultRosterMemberId); }} type="button">Close</button>
      </div>
    </form>
  );
}

/** Withdraws an open link before anyone uses it. */
export function RevokeClubFormLinkButton({ organizationId, linkId }: { organizationId: string; linkId: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function revoke() {
    if (!(await askConfirm({
      title: "Withdraw this club form link",
      body: <p>It will stop working right away. Anyone who has it can no longer open the form.</p>,
      confirmLabel: "Withdraw link",
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/links/${encodeURIComponent(linkId)}`, { method: "DELETE" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? "The link could not be withdrawn.");
        return;
      }
      router.refresh();
    } catch {
      setError("The link could not be withdrawn.");
    } finally {
      setSaving(false);
    }
  }

  const { confirm: askConfirm, confirmDialog } = useConfirm();
  return (
    <>
      {confirmDialog}
      <button className="text-button" disabled={saving} onClick={revoke} type="button">Withdraw</button>
      {error && <small className="club-report-problem">{error}</small>}
    </>
  );
}

/** Deletes a link nobody has answered (#1323). The server refuses one that has a filled form. */
export function DeleteClubFormLinkButton({ organizationId, linkId, formName }: { organizationId: string; linkId: string; formName: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function remove() {
    if (!(await askConfirm({
      title: `Delete the ${formName} link`,
      body: <p>Delete this unused form link? This can&apos;t be undone.</p>,
      confirmLabel: "Delete link",
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/links/${encodeURIComponent(linkId)}/delete`, { method: "POST" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? "The link could not be deleted.");
        return;
      }
      announceClubForms("Link deleted.");
      router.refresh();
    } catch {
      setError("The link could not be deleted.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="text-button" disabled={saving} onClick={remove} type="button">
        Delete<span className="sr-only">{` the ${formName} link`}</span>
      </button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** Deletes a filled (or draft) form of the club and its private link (director and deputy only; the server checks). */
export function DeleteClubFormSubmissionButton({ organizationId, submissionId, formName, subjectName, redirectTo }: { organizationId: string; submissionId: string; formName: string; subjectName?: string; redirectTo?: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const label = subjectName ? `${formName} for ${subjectName}` : formName;

  async function remove() {
    if (!(await askConfirm({
      title: `Delete the ${label}`,
      body: <p>This deletes the filled form and its answers, and the private link it came from. Anyone on the roster who was added from it stays on the roster. This can&apos;t be undone.</p>,
      confirmLabel: "Delete form",
      destructive: true,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/submissions/${encodeURIComponent(submissionId)}/delete`, { method: "POST" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? "The form could not be deleted.");
        return;
      }
      announceClubForms("Form deleted.");
      if (redirectTo) router.push(redirectTo);
      else router.refresh();
    } catch {
      setError("The form could not be deleted. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={remove} type="button">
        {saving ? "Deleting…" : "Delete"}<span className="sr-only">{` the ${label}`}</span>
      </button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** Moves earlier club years' forms and links under Past years (#1323). Nothing is deleted. */
export function StartClubFormsYearButton({ organizationId }: { organizationId: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function start() {
    if (!(await askConfirm({
      title: "Start the new year",
      body: <p>Move forms from earlier club years into Past years? Nothing is deleted, and past forms stay open to view and print.</p>,
      confirmLabel: "Start the new year",
    }))) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/year-start`, { method: "POST" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? "The new year could not be started.");
        return;
      }
      announceClubForms("Earlier forms moved to Past years.");
      router.refresh();
    } catch {
      setError("The new year could not be started.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="primary-button" disabled={saving} onClick={start} type="button">Start the new year</button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** A system administrator's on/off switch for one club form. */
export function ClubFormTemplateToggle({ templateKey, enabled, name, needsSync = false }: { templateKey: string; enabled: boolean; name: string; needsSync?: boolean }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function toggle() {
    const next = !enabled;
    if (!(await askConfirm({
      title: next ? `Turn on "${name}"` : `Turn off "${name}"`,
      body: <p>{next
        ? "Every club's director and deputy will be able to use it."
        : "Clubs will no longer see it or its forms. Nothing is deleted."}</p>,
      confirmLabel: next ? `Turn on "${name}"` : `Turn off "${name}"`,
      destructive: !next,
    }))) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`/api/admin/club-forms/${encodeURIComponent(templateKey)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(result.message ?? "The change could not be saved.");
        return;
      }
      router.refresh();
    } catch {
      setError("The change could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  const { confirm: askConfirm, confirmDialog } = useConfirm();
  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving || (needsSync && !enabled)} onClick={toggle} type="button">
        {enabled ? "Turn off" : "Turn on"}
      </button>
      {error && <small className="club-report-problem">{error}</small>}
    </>
  );
}

export function PrintFormButton() {
  return (
    <button className="secondary-button club-form-print-button" onClick={() => window.print()} type="button">
      <Printer aria-hidden="true" size={14} /> Print
    </button>
  );
}
