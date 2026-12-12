"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { announceClubForms } from "@/components/club-forms-status";
import { useConfirm } from "@/components/use-confirm";
import { DELETION_REASON_MAX, DELETION_REASON_MIN } from "@/modules/club-forms/domain";

const base = (organizationId: string) => `/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms`;

async function post(url: string, body?: Record<string, unknown>) {
  const response = await fetch(url, { method: "POST", headers: body ? { "Content-Type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json().catch(() => ({})) as { message?: string };
  return { ok: response.ok, message: result.message };
}

/** A form with health or other private answers can't be deleted by the club: the director asks, with a reason, and a Clubs Administrator decides. */
export function RequestClubFormDeletionButton({ organizationId, submissionId, formName, subjectName }: { organizationId: string; submissionId: string; formName: string; subjectName?: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { ask, confirmDialog } = useConfirm();
  const label = subjectName ? `${formName} for ${subjectName}` : formName;

  async function request() {
    const reason = await ask({
      title: `Ask to delete the ${label}`,
      body: <p>This form holds private answers, so the conference&apos;s Clubs Administrator decides. Say why it should be deleted, without writing any health details. You will see their answer on the form.</p>,
      confirmLabel: "Send request",
      input: { label: "Why should this form be deleted?", required: true, minLength: DELETION_REASON_MIN, maxLength: DELETION_REASON_MAX, multiline: true, hint: `At least ${DELETION_REASON_MIN} characters.` },
    });
    if (reason === null) return;
    setSaving(true);
    setError("");
    try {
      const { ok, message } = await post(`${base(organizationId)}/submissions/${encodeURIComponent(submissionId)}/deletion-request`, { reason });
      if (!ok) {
        setError(message ?? "The request could not be sent.");
        return;
      }
      announceClubForms("Deletion requested.");
      router.refresh();
    } catch {
      setError("The request could not be sent. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={request} type="button">
        {saving ? "Sending…" : "Request deletion"}<span className="sr-only">{` of the ${label}`}</span>
      </button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}

/** Takes back a waiting request. */
export function CancelClubFormDeletionRequestButton({ organizationId, requestId }: { organizationId: string; requestId: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const { confirm: askConfirm, confirmDialog } = useConfirm();

  async function cancel() {
    if (!(await askConfirm({ title: "Cancel the deletion request", body: <p>The form stays as it is. You can ask again later.</p>, confirmLabel: "Cancel request" }))) return;
    setSaving(true);
    setError("");
    try {
      const { ok, message } = await post(`${base(organizationId)}/deletion-requests/${encodeURIComponent(requestId)}/cancel`);
      if (!ok) {
        setError(message ?? "The request could not be cancelled.");
        return;
      }
      announceClubForms("Request cancelled.");
      router.refresh();
    } catch {
      setError("The request could not be cancelled. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className="secondary-button" disabled={saving} onClick={cancel} type="button">{saving ? "Cancelling…" : "Cancel request"}</button>
      {error && <small className="club-report-problem" role="alert">{error}</small>}
    </>
  );
}
