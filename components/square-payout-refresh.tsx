"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import styles from "@/components/money-across-events.module.css";

type Answer = { status?: string; pending?: number; message?: string };

function describe(ok: boolean, answer: Answer) {
  if (!ok) return answer.message ?? "Square could not be read.";
  if (answer.status === "TOO_SOON") return "Square was read a moment ago. Try again in a minute.";
  if (answer.status === "NOT_CONFIGURED") return "Square is not set up on this site.";
  if (answer.status === "FAILED") return answer.message ?? "Square could not be read.";
  return answer.pending ? "Read part of the history from Square. The rest follows automatically." : "Read the latest from Square.";
}

/** Asks the server to read Square's payouts now, then redraws the report. */
export function SquarePayoutRefresh() {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [redrawing, startRedraw] = useTransition();

  async function read() {
    // Not `disabled`: that would drop keyboard focus from the button.
    if (busy || redrawing) return;
    setBusy(true);
    setMessage("Reading Square. This can take a minute.");
    try {
      const response = await fetch("/api/admin/money-report/square-sync", { method: "POST" });
      const answer = (await response.json().catch(() => ({}))) as Answer;
      setMessage(describe(response.ok, answer));
      startRedraw(() => router.refresh());
    } catch {
      setMessage("Square could not be read. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.refresh}>
      <button className="secondary-button" type="button" onClick={read} aria-disabled={busy || redrawing}>
        <RefreshCw aria-hidden="true" size={17} /> {busy ? "Reading Square…" : "Get latest from Square"}
      </button>
      <p className={styles.note} role="status">{message}</p>
    </div>
  );
}
