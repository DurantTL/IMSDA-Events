"use client";

import { useState } from "react";
import { Send } from "lucide-react";
import { useConfirm } from "@/components/use-confirm";

type Result = { sent?: number; alreadyReminded?: number; message?: string };

function outcome({ sent = 0, alreadyReminded = 0 }: Result) {
  if (sent === 0) return "Already reminded today. You can send again tomorrow.";
  const already = alreadyReminded > 0 ? ` ${alreadyReminded} already had one today.` : "";
  return `Sent ${sent} reminder${sent === 1 ? "" : "s"}.${already}`;
}

/** Emails the "finish two-step sign-in" reminder to one leader, or to everyone in the list's club and role filters. */
export function TwoStepReminderButton({
  accountId,
  name,
  count,
  clubId = null,
  role = null,
  className = "secondary-button",
}: {
  accountId?: string;
  /** The one person, for the confirmation and the button's accessible name. */
  name?: string;
  /** How many people the bulk button emails. */
  count?: number;
  clubId?: string | null;
  role?: string | null;
  className?: string;
}) {
  const { confirm, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const people = count === 1 ? "1 person" : `${count} people`;

  async function send() {
    // `aria-disabled`, not `disabled`: a disabled button drops keyboard focus while sending.
    if (busy) return;
    const confirmed = await confirm(accountId
      ? {
        title: `Email a reminder to ${name}?`,
        body: <p>They get one email explaining how to finish two-step sign-in.</p>,
        confirmLabel: `Email ${name}`,
      }
      : {
        title: `Email a reminder to ${people}`,
        body: <p>Each gets one email explaining how to finish two-step sign-in. Emails can&apos;t be recalled once sent.</p>,
        confirmLabel: `Email ${people}`,
      });
    if (!confirmed) return;
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const response = await fetch("/api/admin/club-leaders/two-step-reminder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(accountId ? { accountId } : { clubId, role }),
      });
      const result = await response.json().catch(() => ({})) as Result;
      if (!response.ok) throw new Error(result.message ?? "The reminder could not be sent.");
      setStatus(outcome(result));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The reminder could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {confirmDialog}
      <button className={className} type="button" onClick={send} aria-disabled={busy}>
        <Send aria-hidden="true" size={14} />{" "}
        {busy ? "Sending…" : accountId ? <>Email reminder<span className="sr-only"> to {name}</span></> : `Email reminder to all not set up (${count})`}
      </button>
      {status && <span role="status">{status}</span>}
      {error && <span className="form-error" role="alert">{error}</span>}
    </>
  );
}
