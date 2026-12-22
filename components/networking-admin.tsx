"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { EmptyState } from "@/components/empty-state";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import styles from "@/components/networking.module.css";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { SAFETY_REPORT_RETENTION_TEXT } from "@/modules/attendee-event-retention/periods";
import { SPOT_NAME_MAX } from "@/modules/networking/domain";

export type StaffSpot = { id: string; name: string; isActive: boolean };
export type StaffReport = { id: string; reportedOn: string; reporterName: string; reportedName: string; reason: string; resolved: boolean; removed: boolean };

/** Meeting spots and reports (#87). There is no list of profiles or meetings here on purpose. */
/** With the module off, only the reports are shown (no `spots`). */
export function NetworkingAdmin({ eventId, spots, reports, canRemove = true }: { eventId: string; spots?: StaffSpot[]; reports: StaffReport[]; canRemove?: boolean }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [editing, setEditing] = useState<StaffSpot | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();
  const base = `/api/events/${encodeURIComponent(eventId)}/networking`;
  useUnsavedChangesGuard(name !== (editing?.name ?? "") && !busy, "This meeting spot isn't saved. Leave this page and discard it?");

  async function send(url: string, body: unknown, method: "POST" | "PATCH") {
    setBusy(true);
    setMessage(null);
    clearSummary();
    const result = await submitJson(url, body, { method, fallbackMessage: "That was not saved." });
    setBusy(false);
    if (!result.ok) {
      const text = String(result.body.message ?? "Try again.");
      const issues = result.body.issues as Array<{ field: string; message: string }> | undefined;
      if (issues?.some((issue) => issue.field === "name")) showSummary([{ targetId: "spot-name", message: summaryMessage("Name", text) }]);
      else setMessage({ tone: "error", text: notSavedMessage(text) });
      return false;
    }
    setMessage({ tone: "success", text: savedMessage() });
    router.refresh();
    return true;
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const ok = editing ? await send(`${base}/spots/${encodeURIComponent(editing.id)}`, { name }, "PATCH") : await send(`${base}/spots`, { name }, "POST");
    if (ok) { setEditing(null); setName(""); }
  }

  async function act(report: StaffReport, action: "resolve" | "remove") {
    if (action === "remove" && !await confirm({ title: `Remove ${report.reportedName || "this person"} from networking`, body: "Their profile text is deleted, their meetings are cancelled and they can't join again at this event.", confirmLabel: "Remove", destructive: true })) return;
    await send(`${base}/reports/${encodeURIComponent(report.id)}`, { action }, "PATCH");
  }

  return (
    <div className={styles.stack}>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      <section className="panel">
        <h2>Reports</h2>
        <p>{SAFETY_REPORT_RETENTION_TEXT}</p>
        {reports.length === 0 ? (
          <EmptyState announce={false} title="No reports">Reports from attendees appear here.</EmptyState>
        ) : (
          <ul className={styles.list}>
            {reports.map((report) => (
              <li className={styles.item} key={report.id}>
                <h3 translate="no">{report.reportedName || "Name removed"}</h3>
                <p>Reported by <span translate="no">{report.reporterName || "name removed"}</span> on {report.reportedOn}</p>
                <p translate="no">{report.reason || "Words removed."}</p>
                <p>{report.removed ? "Removed from networking" : report.resolved ? "Handled" : "Needs a look"}</p>
                <div className={styles.actions}>
                  {!report.resolved && <button className="secondary-button" disabled={busy} onClick={() => { void act(report, "resolve"); }} type="button">Mark handled</button>}
                  {canRemove && !report.removed && <button className="secondary-button" disabled={busy} onClick={() => { void act(report, "remove"); }} type="button">Remove from networking</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
      {spots && <section className="panel">
        <h2>Meeting spots</h2>
        <form className={styles.form} noValidate onSubmit={(event) => { void save(event); }}>
          {summaryItems.length > 0 && <FormErrorSummary ref={summaryRef} items={summaryItems} />}
          <label>
            {editing ? "New name for this spot" : "Add a meeting spot"}
            <input id="spot-name" maxLength={SPOT_NAME_MAX} onChange={(event) => { setName(event.target.value); clearSummary(); }} type="text" value={name} />
          </label>
          <p className={`field-help ${styles.help}`}>Pick public places where others are around, such as the lobby.</p>
          <div className={styles.actions}>
            <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : editing ? "Save spot" : "Add spot"}</button>
            {editing && <button className="secondary-button" disabled={busy} onClick={() => { setEditing(null); setName(""); clearSummary(); }} type="button">Cancel editing</button>}
          </div>
        </form>
        {spots.length === 0 ? (
          <EmptyState announce={false} title="No meeting spots yet">Nobody can ask to meet until you add one.</EmptyState>
        ) : (
          <ul className={styles.list}>
            {spots.map((spot) => (
              <li className={styles.item} key={spot.id}>
                <h3 translate="no">{spot.name}</h3>
                {!spot.isActive && <p>Off: new requests can&apos;t use it. Meetings already there stay.</p>}
                <div className={styles.actions}>
                  <button className="secondary-button" disabled={busy} onClick={() => { setEditing(spot); setName(spot.name); clearSummary(); document.getElementById("spot-name")?.focus(); }} type="button">Rename</button>
                  <button className="secondary-button" disabled={busy} onClick={() => { void send(`${base}/spots/${encodeURIComponent(spot.id)}`, { isActive: !spot.isActive }, "PATCH"); }} type="button">{spot.isActive ? "Turn off" : "Turn on"}</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>}
      {confirmDialog}
    </div>
  );
}
