"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { ADVENTURER_REVIEW_NOTE_MAX_LENGTH, checkReportDecision, type AdventurerReviewOutcome } from "@/modules/adventurer-reports/domain";

const NOTE_ID = "adventurer-review-note";
const NOTE_ERROR_ID = "adventurer-review-note-error";

/** The Area Coordinator's OK / Return controls for a whole Adventurer report. The route checks everything again. */
export function AdventurerReportReview({ organizationId, month, version, reviewedAt, current }: {
  organizationId: string;
  month: string;
  version: string;
  reviewedAt: string | null;
  current: { outcome: AdventurerReviewOutcome; note: string } | null;
}) {
  const router = useRouter();
  const returnedNote = current?.outcome === "RETURNED" ? current.note : "";
  const [note, setNote] = useState(returnedNote);
  const [savedNote, setSavedNote] = useState(returnedNote);
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState<AdventurerReviewOutcome | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  useUnsavedChangesGuard(note !== savedNote && saving === null, "You have an unsaved note. Leave this page and discard it?");

  async function send(outcome: AdventurerReviewOutcome) {
    setError("");
    setNotice("");
    const check = checkReportDecision({ outcome, note });
    if (!check.ok) {
      setProblem(check.message);
      showSummary([{ targetId: NOTE_ID, message: summaryMessage("Note for the club", check.message) }]);
      return;
    }
    setProblem("");
    clearSummary();
    setSaving(outcome);
    try {
      const response = await fetch("/api/attendee/area-clubs/adventurer-reports/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, month, outcome, version, reviewedAt, ...(check.note ? { note: check.note, emailReason: true } : {}) }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setError(notSavedMessage(result.message ?? "Try again."));
        return;
      }
      // OK keeps no note, so the box is emptied with it.
      const kept = outcome === "RETURNED" ? note : "";
      setNote(kept);
      setSavedNote(kept);
      setNotice(savedMessage(outcome === "OK" ? "The report is marked OK." : "The report is returned to the club."));
      router.refresh();
    } catch {
      setError(notSavedMessage("Check your connection and try again."));
    } finally {
      setSaving(null);
    }
  }

  return (
    <form className="public-manage-card form-stack" noValidate onSubmit={(event) => event.preventDefault()}>
      <h2>Your review</h2>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      <label htmlFor={NOTE_ID}>Note for the club (emailed to the director and deputy only when you return the report)
        <textarea
          {...fieldErrorProps(NOTE_ERROR_ID, problem)}
          id={NOTE_ID}
          maxLength={ADVENTURER_REVIEW_NOTE_MAX_LENGTH}
          onChange={(event) => { setNote(event.target.value); setProblem(""); clearSummary(); }}
          value={note}
        />
        <FieldError id={NOTE_ERROR_ID}>{problem}</FieldError>
      </label>
      <div className="intro-actions">
        <button aria-busy={saving === "OK" || undefined} className="primary-button" disabled={saving !== null} onClick={() => void send("OK")} type="button">
          {saving === "OK" ? "Saving…" : "Mark OK"}
        </button>
        <button aria-busy={saving === "RETURNED" || undefined} className="secondary-button" disabled={saving !== null} onClick={() => void send("RETURNED")} type="button">
          {saving === "RETURNED" ? "Saving…" : "Return to the club"}
        </button>
      </div>
      {error && <FormMessage message={error} tone="error" />}
      {notice && <FormMessage message={notice} tone="success" />}
    </form>
  );
}
