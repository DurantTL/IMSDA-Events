"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { FieldInput } from "@/components/club-form-fill-in";
import { savedMessage } from "@/components/form-message";
import { FormErrorSummary, summaryMessage, useFormErrorSummary, type ErrorSummaryItem } from "@/components/form-error-summary";
import { ClubFormSectionTitle } from "@/components/club-form-section-title";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import styles from "@/components/adventurer-report.module.css";
import { fieldDisplayLabel, fieldRuns, isFieldRequired, isFieldVisible, typedAnswerProblem, type RegistrationFormDefinition, type RegistrationFormField } from "@/modules/forms/definition";

/** The Adventurer director's monthly report: a draft or a submission; the server checks everything again. */
export function AdventurerReportForm({ definition, endpoint, monthLabel, initial }: {
  definition: RegistrationFormDefinition;
  endpoint: string;
  monthLabel: string;
  initial: { status: "DRAFT" | "SUBMITTED"; answers: Record<string, unknown>; updatedAt: string; reviewedAt: string | null } | null;
}) {
  const router = useRouter();
  const [answers, setAnswers] = useState<Record<string, unknown>>(initial?.answers ?? {});
  const [saved, setSaved] = useState<{ status: "DRAFT" | "SUBMITTED"; updatedAt: string; reviewedAt: string | null } | null>(initial);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [issues, setIssues] = useState<Array<{ key?: string; message: string }>>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useUnsavedChangesGuard(dirty, "You have unsaved changes to this report. Leave this page and discard them?");
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [summaryForSubmit, setSummaryForSubmit] = useState(true);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const submitted = saved?.status === "SUBMITTED";
  const allFields = definition.sections.flatMap((section) => section.fields);
  const missing = (field: RegistrationFormField) => {
    const value = answers[field.key];
    return isFieldRequired(field, answers) && (value === undefined || value === null || value === "" || (Array.isArray(value) && value.length === 0))
      ? `${fieldDisplayLabel(field)} is required.`
      : "";
  };

  async function send(status: "DRAFT" | "SUBMITTED") {
    const submitting = status === "SUBMITTED";
    setSubmitAttempted(submitting);
    setSummaryForSubmit(submitting);
    // A draft may be half finished; only a submit needs the required answers.
    const found: ErrorSummaryItem[] = allFields
      .filter((field) => isFieldVisible(field, answers))
      .flatMap((field) => {
        const message = (submitting && missing(field)) || typedAnswerProblem(field, answers[field.key]);
        return message ? [{ targetId: `club-form-${field.id}`, message: summaryMessage(fieldDisplayLabel(field), message) }] : [];
      });
    if (found.length > 0) {
      setError("");
      setNotice("");
      setIssues([]);
      setTouched(Object.fromEntries(allFields.map((field) => [field.key, true])));
      showSummary(found);
      return;
    }
    clearSummary();
    setSaving(true);
    setError("");
    setNotice("");
    setIssues([]);
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, answers, updatedAt: saved?.updatedAt ?? null, reviewedAt: saved?.reviewedAt ?? null }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string; issues?: Array<{ key?: string; message: string }>; report?: { status: "DRAFT" | "SUBMITTED"; updatedAt: string; reviewedAt: string | null } };
      if (!response.ok || !result.report) {
        const problems = result.issues ?? [];
        setIssues(problems);
        if (problems.length > 0) {
          showSummary(problems.map((issue) => {
            const field = allFields.find((entry) => entry.key === issue.key);
            return { targetId: field ? `club-form-${field.id}` : null, message: issue.message };
          }));
        } else {
          setError(result.message ?? "The report could not be saved.");
        }
        return;
      }
      setSaved(result.report);
      setDirty(false);
      setNotice(!submitting ? savedMessage("This draft is not submitted yet.") : submitted ? savedMessage("Your changes are in the report.") : "Your report was submitted.");
      router.refresh();
    } catch {
      setError("The report could not be saved. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className={`club-form-fill ${styles.rows}`} noValidate aria-label={`${monthLabel} Adventurer report`} onSubmit={(event) => { event.preventDefault(); void send("SUBMITTED"); }}>
      {summaryItems.length > 0 && <FormErrorSummary action={summaryForSubmit ? "submitting" : "saving"} items={summaryItems} ref={summaryRef} />}
      {definition.sections.map((section) => {
        const fields = section.fields.filter((field) => isFieldVisible(field, answers));
        if (fields.length === 0) return null;
        return (
          <fieldset className="public-manage-card form-stack" disabled={saving} key={section.id}>
            <ClubFormSectionTitle>{section.title}</ClubFormSectionTitle>
            {section.description && <p className="field-help">{section.description}</p>}
            {fieldRuns(fields).map((run, runIndex) => {
              const inputs = run.fields.map((field) => (
                <FieldInput
                  answers={answers}
                  field={field}
                  isSensitive={false}
                  key={field.id}
                  lockedDate={false}
                  onBlur={() => setTouched((current) => ({ ...current, [field.key]: true }))}
                  onChange={(value) => {
                    setDirty(true);
                    setAnswers((current) => ({ ...current, [field.key]: value }));
                    setIssues((current) => current.filter((issue) => issue.key !== field.key));
                    clearSummaryField(`club-form-${field.id}`);
                  }}
                  problem={(submitAttempted ? missing(field) : "") || (touched[field.key] ? typedAnswerProblem(field, answers[field.key]) : "") || (issues.find((issue) => issue.key === field.key)?.message ?? "")}
                  value={answers[field.key]}
                />
              ));
              return run.group
                ? (
                  <div className="club-form-field-group" key={`${run.group}-${runIndex}`} role="group" aria-label={run.group}>
                    <p aria-hidden="true" className="club-form-field-group-heading">{run.group}</p>
                    <div className="form-grid club-form-group-row">{inputs}</div>
                  </div>
                )
                : <div className="form-grid two-column" key={`plain-${runIndex}`}>{inputs}</div>;
            })}
          </fieldset>
        );
      })}
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {notice && <div className="inline-notice success" role="status">{notice}</div>}
      <div className="intro-actions">
        {!submitted && <button className="secondary-button" disabled={saving} onClick={() => void send("DRAFT")} type="button">Save draft</button>}
        <SubmitButton className="primary-button" label={submitted ? "Save changes" : "Submit report"} submitting={saving} submittingLabel="Saving…" />
      </div>
    </form>
  );
}
