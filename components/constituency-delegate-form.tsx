"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { submitJson } from "@/lib/submit-json";
import { formatPersonName } from "@/lib/person-name";
import { AREA_MAX, CHURCH_MAX, DELEGATE_TYPES, EMAIL_MAX, NAME_MAX, delegateTypeLabels, type DelegateType } from "@/modules/constituency-session/domain";
import styles from "@/components/constituency-session.module.css";

export type DelegateFormValues = {
  id: string | null;
  firstName: string;
  lastName: string;
  churchName: string;
  area: string;
  delegateType: DelegateType;
  email: string;
  alternateForId: string;
};

export type RegularChoice = { id: string; name: string; church: string };

const FIELD_LABELS: Record<string, { id: string; label: string }> = {
  firstName: { id: "delegate-first-name", label: "First name" },
  lastName: { id: "delegate-last-name", label: "Last name" },
  churchName: { id: "delegate-church", label: "Church" },
  area: { id: "delegate-area", label: "Area" },
  delegateType: { id: "delegate-type", label: "Type" },
  email: { id: "delegate-email", label: "Email" },
  alternateForId: { id: "delegate-alternate-for", label: "Alternate for" },
};

/**
 * Add or edit one delegate (#2047), and remove one after asking. The server checks everything again and refuses anyone who
 * is not a system administrator, so this form only saves typing. Nothing here is logged or sent anywhere but the save.
 */
export function ConstituencyDelegateForm({ eventId, initial, churches, areas, regulars, listHref }: {
  eventId: string;
  initial: DelegateFormValues;
  churches: string[];
  areas: string[];
  regulars: RegularChoice[];
  listHref: string;
}) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const [finished, setFinished] = useState(false);
  useUnsavedChangesGuard(dirty && !busy && !finished, "You have unsaved changes to this delegate. Leave this page and discard them?");
  const adding = initial.id === null;
  const base = `/api/events/${encodeURIComponent(eventId)}/constituency/delegates`;

  function change<K extends keyof DelegateFormValues>(key: K, value: DelegateFormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
    setFieldErrors((current) => {
      if (!(key in current)) return current;
      const rest = { ...current };
      delete rest[key as string];
      return rest;
    });
    clearSummaryField(FIELD_LABELS[key]?.id ?? "");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    setFieldErrors({});
    clearSummary();
    const result = await submitJson(adding ? base : `${base}/${encodeURIComponent(initial.id!)}`, {
      firstName: values.firstName,
      lastName: values.lastName,
      churchName: values.churchName,
      area: values.area,
      delegateType: values.delegateType,
      email: values.email,
      alternateForId: values.delegateType === "ALTERNATE" && values.alternateForId ? values.alternateForId : null,
    }, { method: adding ? "POST" : "PATCH", fallbackMessage: "The delegate could not be saved." });
    setBusy(false);
    if (!result.ok) {
      const reason = String(result.body.message ?? "Try Save again.");
      // Every field problem comes back in one answer; show them all, each next to its field and in the summary.
      const problems: Array<{ field: string; message: string }> = Array.isArray(result.body.problems)
        ? (result.body.problems as Array<{ field?: unknown; message?: unknown }>)
          .filter((problem) => typeof problem.field === "string" && typeof problem.message === "string" && problem.field in FIELD_LABELS)
          .map((problem) => ({ field: problem.field as string, message: problem.message as string }))
        : [];
      if (problems.length === 0) {
        const single = typeof result.body.field === "string" && result.body.field in FIELD_LABELS ? result.body.field : result.body.error === "EMAIL_IN_USE" ? "email" : "";
        if (single) problems.push({ field: single, message: reason });
      }
      if (problems.length > 0) {
        setFieldErrors(Object.fromEntries(problems.map((problem) => [problem.field, problem.message])));
        showSummary(problems.map((problem) => ({ targetId: FIELD_LABELS[problem.field].id, message: summaryMessage(FIELD_LABELS[problem.field].label, problem.message) })));
      } else {
        setMessage(notSavedMessage(reason));
      }
      return;
    }
    setFinished(true);
    const cleared = Number(result.body.clearedAlternates ?? 0);
    router.push(savedHref(adding ? "added" : "updated", cleared));
    router.refresh();
  }

  async function remove() {
    if (adding) return;
    const name = formatPersonName(values) || "this delegate";
    if (!(await confirm({ title: `Remove ${name}`, body: "This delegate comes off the list. The removal is recorded without the name.", confirmLabel: `Remove ${name}`, destructive: true }))) return;
    setBusy(true);
    setMessage("");
    const result = await submitJson(`${base}/${encodeURIComponent(initial.id!)}`, undefined, { method: "DELETE", fallbackMessage: "The delegate could not be removed." });
    setBusy(false);
    if (!result.ok) {
      setMessage(notSavedMessage(String(result.body.message ?? "Try removing again.")));
      return;
    }
    setFinished(true);
    router.push(savedHref("removed", 0));
    router.refresh();
  }

  /** Back to the list with a note of what happened, shown there as a status message. */
  function savedHref(what: "added" | "updated" | "removed", cleared: number) {
    return `${listHref}${listHref.includes("?") ? "&" : "?"}saved=${what}${cleared > 0 ? `&cleared=${Math.min(cleared, 999)}` : ""}`;
  }

  const sameChurch = regulars.filter((choice) => choice.id !== initial.id && choice.church.trim().toLowerCase() === values.churchName.trim().toLowerCase());
  const error = (key: string) => fieldErrors[key];
  const describe = (key: string, id: string) => (error(key) ? `${id}-error` : undefined);

  return (
    <form className={`panel ${styles.stack}`} data-testid="constituency-delegate-form" noValidate onSubmit={save}>
      <h2>{adding ? "Add a delegate" : "Edit delegate"}</h2>
      {summaryItems.length > 0 && <FormErrorSummary action="saving" items={summaryItems} ref={summaryRef} />}
      <div className={styles.formGrid}>
        <label className={styles.field} htmlFor="delegate-first-name">First name
          <input aria-describedby={describe("firstName", "delegate-first-name")} aria-invalid={error("firstName") ? true : undefined} autoComplete="off" disabled={busy} id="delegate-first-name" maxLength={NAME_MAX} onChange={(event) => change("firstName", event.target.value)} value={values.firstName} />
          {error("firstName") && <small className="field-error-message" id="delegate-first-name-error">{error("firstName")}</small>}
        </label>
        <label className={styles.field} htmlFor="delegate-last-name">Last name
          <input aria-describedby={describe("lastName", "delegate-last-name")} aria-invalid={error("lastName") ? true : undefined} autoComplete="off" disabled={busy} id="delegate-last-name" maxLength={NAME_MAX} onChange={(event) => change("lastName", event.target.value)} value={values.lastName} />
          {error("lastName") && <small className="field-error-message" id="delegate-last-name-error">{error("lastName")}</small>}
        </label>
        <label className={styles.field} htmlFor="delegate-church">Church
          <input aria-describedby={describe("churchName", "delegate-church")} aria-invalid={error("churchName") ? true : undefined} autoComplete="off" disabled={busy} id="delegate-church" list="delegate-church-choices" maxLength={CHURCH_MAX} onChange={(event) => change("churchName", event.target.value)} value={values.churchName} />
          <datalist id="delegate-church-choices">{churches.map((church) => <option key={church} value={church} />)}</datalist>
          {error("churchName") && <small className="field-error-message" id="delegate-church-error">{error("churchName")}</small>}
        </label>
        <label className={styles.field} htmlFor="delegate-area">Area
          <input aria-describedby={describe("area", "delegate-area")} aria-invalid={error("area") ? true : undefined} autoComplete="off" disabled={busy} id="delegate-area" list="delegate-area-choices" maxLength={AREA_MAX} onChange={(event) => change("area", event.target.value)} value={values.area} />
          <datalist id="delegate-area-choices">{areas.map((area) => <option key={area} value={area} />)}</datalist>
          {error("area") && <small className="field-error-message" id="delegate-area-error">{error("area")}</small>}
        </label>
        <label className={styles.field} htmlFor="delegate-type">Type
          <select aria-describedby={describe("delegateType", "delegate-type")} aria-invalid={error("delegateType") ? true : undefined} disabled={busy} id="delegate-type" onChange={(event) => change("delegateType", event.target.value as DelegateType)} value={values.delegateType}>
            {DELEGATE_TYPES.map((type) => <option key={type} value={type}>{delegateTypeLabels[type]}</option>)}
          </select>
          {error("delegateType") && <small className="field-error-message" id="delegate-type-error">{error("delegateType")}</small>}
        </label>
        <label className={styles.field} htmlFor="delegate-email">Email (optional)
          <input aria-describedby={describe("email", "delegate-email")} aria-invalid={error("email") ? true : undefined} autoComplete="off" disabled={busy} id="delegate-email" inputMode="email" maxLength={EMAIL_MAX} onChange={(event) => change("email", event.target.value)} type="email" value={values.email} />
          {error("email") && <small className="field-error-message" id="delegate-email-error">{error("email")}</small>}
        </label>
        {values.delegateType === "ALTERNATE" && (
          <label className={styles.field} htmlFor="delegate-alternate-for">Alternate for (optional)
            <select aria-describedby={describe("alternateForId", "delegate-alternate-for")} aria-invalid={error("alternateForId") ? true : undefined} disabled={busy} id="delegate-alternate-for" onChange={(event) => change("alternateForId", event.target.value)} value={values.alternateForId}>
              <option value="">Not set</option>
              {sameChurch.map((choice) => <option key={choice.id} value={choice.id}>{choice.name}</option>)}
            </select>
            <span className={styles.help}>The regular delegate of the same church this alternate would sit in place of.</span>
            {error("alternateForId") && <small className="field-error-message" id="delegate-alternate-for-error">{error("alternateForId")}</small>}
          </label>
        )}
      </div>
      <div className={styles.row}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : adding ? "Add delegate" : "Save changes"}</button>
        <a className="secondary-button" href={listHref}>Cancel</a>
        {!adding && <button className="secondary-button" disabled={busy} onClick={() => void remove()} type="button">Remove delegate</button>}
      </div>
      {message && <FormMessage message={message} tone="error" />}
      {confirmDialog}
    </form>
  );
}
