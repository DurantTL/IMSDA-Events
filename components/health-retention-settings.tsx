"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { postJson } from "@/lib/post-json";
import { FormErrorSummary, useFormErrorSummary } from "@/components/form-error-summary";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  HEALTH_RETENTION_BOUNDS,
  HEALTH_SNAPSHOT_REASON_MAX,
  HEALTH_SNAPSHOT_REASON_MIN,
  type HealthRetentionPeriodKey,
  type HealthRetentionPeriods,
} from "@/modules/health-records/snapshot-retention";
import styles from "@/components/health-access.module.css";

const FIELDS: Array<{ key: HealthRetentionPeriodKey; label: string; unit: string; meaning: string; usedBy: string }> = [
  {
    key: "minorKeepUntilAge",
    label: "Minor: keep until this birthday",
    unit: "age",
    meaning: "A person under 18 on the event's first day has their sealed health copy kept until this birthday.",
    usedBy: "Used today: sealed health copies for minors, and for people with no birth date when their age is unknown.",
  },
  {
    key: "adultYearsAfterEvent",
    label: "Adult: years after the event",
    unit: "years",
    meaning: "An adult's sealed health copy is kept this many years after the event's last day.",
    usedBy: "Used today: sealed health copies for adults.",
  },
  {
    key: "graceDays",
    label: "Extra days after the keep-until day",
    unit: "days",
    meaning: "A copy is kept this many days after its keep-until day ends, so a claim filed on the last day can still get a legal hold.",
    usedBy: "Used today: every sealed health copy.",
  },
  {
    key: "campStaffYearsAfterLeaving",
    label: "Camp staff health: years after leaving",
    unit: "years",
    meaning: "How long camp staff health records are kept after the person leaves.",
    usedBy: "Recorded for later. Nothing reads it yet.",
  },
  {
    key: "incidentMinorKeepUntilAge",
    label: "Accident or injury report involving a minor: keep until this birthday",
    unit: "age",
    meaning: "An accident or injury report that involves a minor is kept until this birthday.",
    usedBy: "Recorded for later. Nothing reads it yet.",
  },
  {
    key: "settledClaimYearsAfterSettlement",
    label: "Settled accident report or claim: years after settlement",
    unit: "years",
    meaning: "A settled accident report or claim is kept this many years after the settlement.",
    usedBy: "Recorded for later. Nothing reads it yet.",
  },
];

const failure = (body: Record<string, unknown>, fallback: string) => (typeof body.message === "string" ? body.message : fallback);

/**
 * Retention periods for sealed health copies (#2139), system administrators only (the page and the route both check).
 * Lowering a value needs a typed reason; raising does not. A change applies to copies sealed afterwards, and no copy
 * already sealed changes. Numbers and reasons only; never a health value.
 */
export function HealthRetentionSettings({ periods }: { periods: HealthRetentionPeriods }) {
  const router = useRouter();
  const id = useId();
  const [values, setValues] = useState<Record<HealthRetentionPeriodKey, string>>(() => Object.fromEntries(FIELDS.map((field) => [field.key, String(periods[field.key])])) as Record<HealthRetentionPeriodKey, string>);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary } = useFormErrorSummary();

  const parsed = (key: HealthRetentionPeriodKey) => (values[key].trim() === "" ? Number.NaN : Number(values[key]));
  const changed = FIELDS.some((field) => parsed(field.key) !== periods[field.key]);
  const lowering = FIELDS.some((field) => parsed(field.key) < periods[field.key]);
  const reasonLength = reason.trim().length;
  const reasonOk = reasonLength >= HEALTH_SNAPSHOT_REASON_MIN && reasonLength <= HEALTH_SNAPSHOT_REASON_MAX;
  const allValid = FIELDS.every((field) => {
    const value = parsed(field.key);
    const bounds = HEALTH_RETENTION_BOUNDS[field.key];
    return Number.isInteger(value) && value >= bounds.min && value <= bounds.max;
  });
  const ready = changed && allValid && (!lowering || reasonOk) && !busy;
  useUnsavedChangesGuard(changed || reasonLength > 0);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    setBusy(true);
    clearSummary();
    setDone("");
    const payload = {
      periods: Object.fromEntries(FIELDS.map((field) => [field.key, parsed(field.key)])),
      ...(reasonLength > 0 ? { reason: reason.trim() } : {}),
    };
    const result = await postJson("/api/staff/health-snapshots/retention-settings", payload, "The retention periods could not be saved.", undefined, { method: "PUT" });
    setBusy(false);
    if (!result.ok) {
      const issues = Array.isArray(result.body.issues) ? (result.body.issues as Array<{ field?: string; message?: string }>) : [];
      const first = issues.find((issue) => issue.field && FIELDS.some((field) => field.key === issue.field));
      showSummary([{ targetId: first?.field ? `${id}-${first.field}` : `${id}-reason`, message: failure(result.body, "The retention periods could not be saved.") }]);
      return;
    }
    setReason("");
    setDone("Retention periods saved.");
    router.refresh();
  }

  return (
    <section aria-labelledby="retention-periods" className={styles.card}>
      <div className="section-heading"><h2 id="retention-periods">Retention periods</h2></div>
      <p className={styles.copy}>How long sealed health copies and related records are kept. These are proposed guidelines from Adventist Risk Management and vary by state; they are not verified legal requirements. A change applies to copies sealed afterwards. Copies already sealed keep the date they were given. Lowering a value needs a reason.</p>
      {summaryItems.length > 0 && <FormErrorSummary action="saving the retention periods" items={summaryItems} ref={summaryRef} />}
      <form className="form-stack" onSubmit={(event) => void save(event)}>
        {FIELDS.map((field) => {
          const bounds = HEALTH_RETENTION_BOUNDS[field.key];
          return (
            <div className={styles.field} key={field.key}>
              <label htmlFor={`${id}-${field.key}`}>{field.label} ({field.unit})</label>
              <input
                aria-describedby={`${id}-${field.key}-help`}
                id={`${id}-${field.key}`}
                inputMode="numeric"
                max={bounds.max}
                min={bounds.min}
                onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))}
                required
                step={1}
                type="number"
                value={values[field.key]}
              />
              <p className={styles.hint} id={`${id}-${field.key}-help`}>{field.meaning} {field.usedBy} Whole number from {bounds.min} to {bounds.max}.</p>
            </div>
          );
        })}
        <label className={styles.field} htmlFor={`${id}-reason`}>
          {lowering ? "Reason for lowering a value (required)" : "Reason (only needed when lowering a value)"}
          <textarea
            aria-describedby={`${id}-reason-hint`}
            id={`${id}-reason`}
            maxLength={HEALTH_SNAPSHOT_REASON_MAX}
            minLength={lowering ? HEALTH_SNAPSHOT_REASON_MIN : undefined}
            onChange={(event) => setReason(event.target.value)}
            required={lowering}
            rows={3}
            value={reason}
          />
        </label>
        <p className={styles.hint} id={`${id}-reason-hint`}>{HEALTH_SNAPSHOT_REASON_MIN} to {HEALTH_SNAPSHOT_REASON_MAX} characters.</p>
        <div className={styles.actions}>
          <button aria-busy={busy} className="primary-button" disabled={!ready} type="submit">{busy ? "Saving…" : "Save retention periods"}</button>
        </div>
      </form>
      {done && <p className={styles.ok} role="status">{done}</p>}
    </section>
  );
}
