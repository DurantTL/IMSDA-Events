"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { postJson } from "@/lib/post-json";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { savedMessage } from "@/components/form-message";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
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
    meaning: "An accident or injury report that involves a minor is kept until this birthday. A cautious internal choice, not a general legal requirement; awaiting legal confirmation.",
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
  // The values this form was loaded with. They go to the server with the save, which refuses when another save changed them since.
  const [loaded, setLoaded] = useState<HealthRetentionPeriods>(periods);
  const [values, setValues] = useState<Record<HealthRetentionPeriodKey, string>>(() => Object.fromEntries(FIELDS.map((field) => [field.key, String(periods[field.key])])) as Record<HealthRetentionPeriodKey, string>);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [serverWantsReason, setServerWantsReason] = useState(false);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField } = useFormErrorSummary();

  const parsed = (key: HealthRetentionPeriodKey) => (values[key].trim() === "" ? Number.NaN : Number(values[key]));
  const changed = FIELDS.some((field) => parsed(field.key) !== loaded[field.key]);
  const lowering = FIELDS.some((field) => parsed(field.key) < loaded[field.key]);
  const reasonLength = reason.trim().length;
  const reasonOk = reasonLength >= HEALTH_SNAPSHOT_REASON_MIN && reasonLength <= HEALTH_SNAPSHOT_REASON_MAX;
  const reasonRequired = lowering || serverWantsReason;
  const boundsMessage = (key: HealthRetentionPeriodKey) => {
    const value = parsed(key);
    const bounds = HEALTH_RETENTION_BOUNDS[key];
    return Number.isInteger(value) && value >= bounds.min && value <= bounds.max ? "" : `Use a whole number from ${bounds.min} to ${bounds.max}.`;
  };
  const reasonMessage = lowering && !reasonOk ? `Type a reason of ${HEALTH_SNAPSHOT_REASON_MIN} to ${HEALTH_SNAPSHOT_REASON_MAX} characters.` : "";
  // A problem shows once a save was tried, and goes away as soon as the value is fixed; the server's own answer shows until the field changes.
  const fieldError = (key: HealthRetentionPeriodKey) => (attempted ? boundsMessage(key) : "") || serverErrors[key] || "";
  const reasonError = (attempted ? reasonMessage : "") || serverErrors.reason || "";
  useUnsavedChangesGuard(changed || reasonLength > 0);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !changed) return;
    setAttempted(true);
    setDone("");
    const problems = [
      ...FIELDS.filter((field) => boundsMessage(field.key)).map((field) => ({ targetId: `${id}-${field.key}`, message: summaryMessage(field.label, boundsMessage(field.key)) })),
      ...(reasonMessage ? [{ targetId: `${id}-reason`, message: summaryMessage("Reason", reasonMessage) }] : []),
    ];
    if (problems.length > 0) {
      showSummary(problems);
      return;
    }
    setBusy(true);
    clearSummary();
    setServerErrors({});
    const periodsToSave = Object.fromEntries(FIELDS.map((field) => [field.key, parsed(field.key)])) as HealthRetentionPeriods;
    const payload = {
      periods: periodsToSave,
      loaded,
      ...(reasonLength > 0 ? { reason: reason.trim() } : {}),
    };
    const result = await postJson("/api/staff/health-snapshots/retention-settings", payload, "The retention periods could not be saved.", undefined, { method: "PUT" });
    setBusy(false);
    if (!result.ok) {
      const issues = Array.isArray(result.body.issues) ? (result.body.issues as Array<{ field?: string; message?: string }>) : [];
      const mapped: Record<string, string> = {};
      const items: Array<{ targetId: string | null; message: string }> = [];
      for (const issue of issues) {
        const field = FIELDS.find((candidate) => candidate.key === issue.field);
        if (field) {
          mapped[field.key] = issue.message ?? "Check this value.";
          items.push({ targetId: `${id}-${field.key}`, message: summaryMessage(field.label, mapped[field.key]!) });
        } else if (issue.field === "reason") {
          mapped.reason = issue.message ?? "A reason is required.";
          items.push({ targetId: `${id}-reason`, message: summaryMessage("Reason", mapped.reason) });
        }
      }
      if (mapped.reason) setServerWantsReason(true);
      setServerErrors(mapped);
      showSummary(items.length > 0 ? items : [{ targetId: null, message: failure(result.body, "The retention periods could not be saved.") }]);
      return;
    }
    setLoaded(periodsToSave);
    setAttempted(false);
    setServerWantsReason(false);
    setReason("");
    setDone(savedMessage("Retention periods updated."));
    router.refresh();
  }

  function editValue(key: HealthRetentionPeriodKey, value: string) {
    setValues((current) => ({ ...current, [key]: value }));
    setServerErrors((current) => (key in current ? Object.fromEntries(Object.entries(current).filter(([name]) => name !== key)) : current));
    clearField(`${id}-${key}`);
    // The reason is only needed while a value is being lowered; drop its summary line once nothing is lowered.
    const stillLowering = FIELDS.some((field) => {
      const text = field.key === key ? value : values[field.key];
      return (text.trim() === "" ? Number.NaN : Number(text)) < loaded[field.key];
    });
    if (!stillLowering) clearField(`${id}-reason`);
  }

  return (
    <section aria-labelledby="retention-periods" className={styles.card}>
      <div className="section-heading"><h2 id="retention-periods">Retention periods</h2></div>
      <p className={styles.copy}>How long sealed health copies and related records are kept. These are proposed guidelines from Adventist Risk Management and vary by state; they are not verified legal requirements. A change applies to copies sealed afterwards. Copies already sealed keep the date they were given. Lowering a value needs a reason.</p>
      {summaryItems.length > 0 && <FormErrorSummary action="saving the retention periods" items={summaryItems} ref={summaryRef} />}
      <form className="form-stack" noValidate onSubmit={(event) => void save(event)}>
        {FIELDS.map((field) => {
          const bounds = HEALTH_RETENTION_BOUNDS[field.key];
          const error = fieldError(field.key);
          return (
            <div className={styles.field} key={field.key}>
              <label htmlFor={`${id}-${field.key}`}>{field.label} ({field.unit})</label>
              <input
                {...fieldErrorProps(`${id}-${field.key}-error`, error, `${id}-${field.key}-help`)}
                id={`${id}-${field.key}`}
                inputMode="numeric"
                max={bounds.max}
                min={bounds.min}
                onChange={(event) => editValue(field.key, event.target.value)}
                required
                step={1}
                type="number"
                value={values[field.key]}
              />
              <p className={styles.hint} id={`${id}-${field.key}-help`}>{field.meaning} {field.usedBy} Whole number from {bounds.min} to {bounds.max}.</p>
              <FieldError id={`${id}-${field.key}-error`}>{error}</FieldError>
            </div>
          );
        })}
        <label className={styles.field} htmlFor={`${id}-reason`}>
          {reasonRequired ? "Reason for lowering a value (required)" : "Reason (only needed when lowering a value)"}
          <textarea
            {...fieldErrorProps(`${id}-reason-error`, reasonError, `${id}-reason-hint`)}
            aria-required={reasonRequired}
            id={`${id}-reason`}
            maxLength={HEALTH_SNAPSHOT_REASON_MAX}
            onChange={(event) => { setReason(event.target.value); setServerErrors((current) => Object.fromEntries(Object.entries(current).filter(([name]) => name !== "reason"))); clearField(`${id}-reason`); }}
            rows={3}
            value={reason}
          />
        </label>
        <p className={styles.hint} id={`${id}-reason-hint`}>{HEALTH_SNAPSHOT_REASON_MIN} to {HEALTH_SNAPSHOT_REASON_MAX} characters.</p>
        <FieldError id={`${id}-reason-error`}>{reasonError}</FieldError>
        <div className={styles.actions}>
          <button aria-busy={busy} className="primary-button" disabled={!changed || busy} type="submit">{busy ? "Saving…" : "Save retention periods"}</button>
        </div>
      </form>
      {done && <p className={styles.ok} role="status">{done}</p>}
    </section>
  );
}
