"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "@/components/adventurer-report.module.css";

/** The conference settings: off by default, a first month, and a due day or none. */
export function AdventurerReportSettings({ initial, months }: {
  initial: { enabled: boolean; startMonth: string | null; dueDay: number | null; areaReview: boolean };
  months: ReadonlyArray<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initial.enabled);
  const [areaReview, setAreaReview] = useState(initial.areaReview);
  const [startMonth, setStartMonth] = useState(initial.startMonth ?? "");
  const [dueDay, setDueDay] = useState(initial.dueDay === null ? "" : String(initial.dueDay));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const dirty = enabled !== initial.enabled || areaReview !== initial.areaReview || startMonth !== (initial.startMonth ?? "") || dueDay !== (initial.dueDay === null ? "" : String(initial.dueDay));
  useUnsavedChangesGuard(dirty && !saving, "You have unsaved changes to these settings. Leave this page and discard them?");

  async function save() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/admin/club-reports/adventurer-setting", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, areaReview, startMonth: startMonth || null, dueDay: dueDay === "" ? null : Number(dueDay) }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) {
        setError(result.message ?? "The settings could not be saved.");
        return;
      }
      setNotice(`Saved. The Adventurer monthly report is ${enabled ? "on" : "off"}.`);
      router.refresh();
    } catch {
      setError("The settings could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className={`public-manage-card form-stack ${styles.rows}`} onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <h2>Settings</h2>
      <label className="checkbox-label">
        <input checked={enabled} onChange={(event) => setEnabled(event.target.checked)} type="checkbox" />
        Adventurer clubs use the Adventurer monthly report
      </label>
      <p className="field-help">If you turn this off and a club then files a Monthly Record for a month, that record is used for the month when you turn it on again. The Adventurer report stays readable by staff.</p>
      <label className="checkbox-label">
        <input checked={areaReview} onChange={(event) => setAreaReview(event.target.checked)} type="checkbox" />
        Area Coordinators review it
      </label>
      <p className="field-help">Adventurer Area Coordinators mark each submitted report OK or return it with a note. No emails are sent.</p>
      <label>First month
        <select onChange={(event) => setStartMonth(event.target.value)} value={startMonth}>
          <option value="">Choose…</option>
          {months.map((month) => <option key={month.value} value={month.value}>{month.label}</option>)}
        </select>
        <small className="field-help">Earlier months, and months that already have a Monthly Record, keep the Monthly Record.</small>
      </label>
      <label>Due day of the following month
        <select onChange={(event) => setDueDay(event.target.value)} value={dueDay}>
          <option value="">No due date</option>
          {Array.from({ length: 28 }, (_, index) => <option key={index + 1} value={String(index + 1)}>{index + 1}</option>)}
        </select>
        <small className="field-help">Only labels a report due or late. It never closes a report. No emails are sent.</small>
      </label>
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {notice && <div className="inline-notice success" role="status">{notice}</div>}
      <div className="intro-actions">
        <SubmitButton className="primary-button" label="Save settings" submitting={saving} submittingLabel="Saving…" />
      </div>
    </form>
  );
}
