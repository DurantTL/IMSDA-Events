"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import type { OpenDeletionRequest } from "@/modules/club-forms/deletion-requests";

/** The Clubs Administrator's list of directors asking to delete a filled form that holds private answers. */
export function ClubFormDeletionRequestsAdmin({ requests }: { requests: OpenDeletionRequest[] }) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { confirm: askConfirm, ask, confirmDialog } = useConfirm();

  async function decide(request: OpenDeletionRequest, kind: "approve" | "decline") {
    let note = "";
    if (kind === "approve") {
      if (!(await askConfirm({
        title: `Delete the ${request.formName}${request.subjectName ? ` for ${request.subjectName}` : ""} (${request.clubName})`,
        body: <p>This permanently deletes the filled form, its answers and its private link. The audit log keeps who approved it, never the answers. This can&apos;t be undone.</p>,
        confirmLabel: "Approve and delete",
        destructive: true,
      }))) return;
    } else {
      const entered = await ask({
        title: `Decline the request from ${request.clubName}`,
        body: <p>The form stays as it is. Your note is emailed to the director or deputy who asked (or the club&apos;s current leaders if they have left) and shown on the club&apos;s form page.</p>,
        confirmLabel: "Decline request",
        input: { label: "Why is it declined?", required: true, minLength: 3, maxLength: 500, multiline: true, hint: "At least 3 characters." },
      });
      if (entered === null) return;
      note = entered;
    }
    setBusyId(request.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/admin/club-forms/deletion-requests/${encodeURIComponent(request.id)}/${kind}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "decline" ? { note, emailReason: true } : { note }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; deleted?: boolean };
      if (!response.ok) {
        setError(result.message ?? "The request could not be decided.");
        return;
      }
      setNotice(kind === "decline" ? "Request declined." : result.deleted === false ? "That form was already gone, so the request was closed." : "Form deleted.");
      router.refresh();
    } catch {
      setError("The request could not be decided. Check your connection and try again.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section aria-labelledby="club-form-deletion-requests" className="panel" data-testid="deletion-requests">
      {confirmDialog}
      <h2 id="club-form-deletion-requests">Deletion requests</h2>
      <p className="field-help">A club&apos;s director can&apos;t delete a form that holds health or other private answers. They ask here, with a reason.</p>
      {notice && <p className="inline-notice success" role="status">{notice}</p>}
      {error && <p className="club-report-problem" role="alert">{error}</p>}
      {requests.length === 0
        ? <p className="field-help">No requests are waiting.</p>
        : (
          <div className="report-table-wrap">
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Deletion requests waiting for a decision</caption>
              <thead role="rowgroup">
                <tr role="row"><th role="columnheader" scope="col">Club</th><th role="columnheader" scope="col">Form</th><th role="columnheader" scope="col">Reason</th><th role="columnheader" scope="col">Asked</th><th role="columnheader" scope="col"><span className="sr-only">Decide</span></th></tr>
              </thead>
              <tbody role="rowgroup">
                {requests.map((request) => (
                  <tr key={request.id} role="row">
                    <th role="rowheader" scope="row" translate="no">{request.clubName}</th>
                    <td {...cardCell("Form")}>{request.formName}{request.subjectName ? <> for <span translate="no">{request.subjectName}</span></> : ""}</td>
                    <td {...cardCell("Reason")}>{request.reason}</td>
                    <td {...cardCell("Asked")}>{formatInConferenceTime(request.requestedAt, { month: "short", day: "numeric", year: "numeric" })}</td>
                    <td {...cardCell(null)}>
                      <button className="secondary-button" disabled={busyId !== null} onClick={() => decide(request, "approve")} type="button">Approve<span className="sr-only">{` deleting the ${request.formName} for ${request.clubName}`}</span></button>
                      {" "}
                      <button className="secondary-button" disabled={busyId !== null} onClick={() => decide(request, "decline")} type="button">Decline<span className="sr-only">{` the request from ${request.clubName}`}</span></button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
    </section>
  );
}
