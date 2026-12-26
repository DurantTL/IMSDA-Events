"use client";

import { useRef, useState } from "react";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { BirthDateField } from "@/components/birth-date-field";
import { FieldInput } from "@/components/club-form-fill-in";
import { ClubFormSectionTitle } from "@/components/club-form-section-title";
import { HoneypotField } from "@/components/honeypot-field";
import { PhoneInput } from "@/components/phone-input";
import { SecurityCheck, type SecurityCheckConfig, type SecurityCheckHandle } from "@/components/security-check/security-check";
import { SubmitButton } from "@/components/submit-button";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { isFieldRequired, isFieldVisible, typedAnswerProblem, type RegistrationFormDefinition } from "@/modules/forms/definition";
import { parentContactSchema, RELATIONSHIPS } from "@/modules/parent-signups/domain";
import type { ParentClassOption } from "@/modules/parent-signups/public";
import styles from "@/components/parent-signup.module.css";

/**
 * The parent's form (#485), used to send a sign-up and, from the private status link, to change one. The server checks
 * everything again.
 */

type Values = {
  childFirstName: string;
  childLastName: string;
  birthDate: string;
  gender: string;
  parentName: string;
  parentEmail: string;
  parentPhone: string;
  answers: Record<string, unknown>;
  classOfferingIds: string[];
  relationship?: string;
};

type Props = {
  definition: Pick<RegistrationFormDefinition, "sections">;
  classes: ParentClassOption[];
  token: string;
} & (
  | { mode: "new"; securityCheck: SecurityCheckConfig }
  | { mode: "invite"; securityCheck: SecurityCheckConfig; needsBirthDate: boolean }
  | { mode: "edit"; revision: number; values: Values; invited: boolean; needsBirthDate: boolean }
);

const blank: Values = { childFirstName: "", childLastName: "", birthDate: "", gender: "", parentName: "", parentEmail: "", parentPhone: "", answers: {}, classOfferingIds: [] };

export function ParentSignupForm(props: Props) {
  const [values, setValues] = useState<Values>(props.mode === "edit" ? props.values : blank);
  const [revision, setRevision] = useState(props.mode === "edit" ? props.revision : 1);
  const [registrationKey, setRegistrationKey] = useState("");
  const [website, setWebsite] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [problems, setProblems] = useState<Record<string, string>>({});
  const summary = useFormErrorSummary();
  const [done, setDone] = useState("");
  const [birthDate, setBirthDate] = useState(values.birthDate);
  const [guardian, setGuardian] = useState(props.mode === "edit");
  // Sent through an invitation: the roster owns the child's details, so they are neither asked nor shown.
  const invited = props.mode === "invite" || (props.mode === "edit" && props.invited);
  const asksBirthDate = props.mode === "new" || (props.mode === "edit" && !props.invited) || props.needsBirthDate;
  const first = props.mode !== "edit";
  const check = useRef<SecurityCheckHandle>(null);
  const snapshot = JSON.stringify([values, birthDate, registrationKey, guardian]);
  const [saved, setSaved] = useState(snapshot);
  useUnsavedChangesGuard(snapshot !== saved && !(done && first));

  const set = <Key extends keyof Values>(key: Key, value: Values[Key]) => setValues((current) => ({ ...current, [key]: value }));
  const sessions = [...new Set(props.classes.map((option) => option.sessionKey))];

  const fields = props.definition.sections.flatMap((section) => section.fields);
  const targetFor = (key: string) => {
    const question = fields.find((field) => field.key === key);
    if (question) return `club-form-${question.id}`;
    return key === "birthDate" ? "birthDate-input" : `parent-${key}`;
  };

  /** What the browser can see is missing or wrong, in page order. The server checks everything again. */
  function findProblems() {
    const found: Array<{ key: string; label: string; message: string }> = [];
    const need = (key: string, label: string, value: string, message: string) => {
      if (!value.trim()) found.push({ key, label, message });
    };
    if (props.mode === "new") need("registrationKey", "Registration key", registrationKey, "Enter the registration key.");
    if (!invited) {
      need("childFirstName", "First name", values.childFirstName, "Enter the child's first name.");
      need("childLastName", "Last name", values.childLastName, "Enter the child's last name.");
    }
    if (asksBirthDate) need("birthDate", "Birth date", birthDate, "Enter the child's birth date.");
    if (!invited) need("gender", "Gender", values.gender, "Choose Male or Female.");
    for (const [key, label] of [["parentName", "Your name"], ["parentEmail", "Email"], ["parentPhone", "Phone"]] as const) {
      const checked = parentContactSchema.shape[key].safeParse(values[key]);
      if (!checked.success) found.push({ key, label, message: checked.error.issues[0]!.message });
    }
    if (invited) {
      need("relationship", "Relationship", values.relationship ?? "", "Choose your relationship to the child.");
      if (!guardian) found.push({ key: "guardian", label: "Parent or guardian", message: "Tick that you are the child's parent or guardian." });
    }
    for (const field of fields.filter((entry) => isFieldVisible(entry, values.answers))) {
      const value = values.answers[field.key];
      const empty = value === undefined || value === null || value === "" || value === false || (Array.isArray(value) && value.length === 0);
      const message = isFieldRequired(field, values.answers) && empty ? "Answer this question." : typedAnswerProblem(field, value);
      if (message) found.push({ key: field.key, label: field.label, message });
    }
    return found;
  }

  function show(found: Array<{ key: string; label: string; message: string }>) {
    setProblems(Object.fromEntries(found.map((entry) => [entry.key, entry.message])));
    summary.show(found.map((entry) => ({ targetId: targetFor(entry.key), message: summaryMessage(entry.label, entry.message) })));
  }

  async function send() {
    if (saving) return;
    setError("");
    setDone("");
    const found = findProblems();
    if (found.length > 0) {
      show(found);
      return;
    }
    setProblems({});
    summary.clear();
    if (first && !check.current?.require("Send sign-up")) return;
    setSaving(true);
    setError("");
    setDone("");
    const answers = Object.fromEntries(fields.filter((field) => isFieldVisible(field, values.answers) && values.answers[field.key] !== undefined).map((field) => [field.key, values.answers[field.key]]));
    const contact = { parentName: values.parentName, parentEmail: values.parentEmail, parentPhone: values.parentPhone };
    const payload = invited
      ? { ...contact, birthDate, answers, classOfferingIds: values.classOfferingIds, relationship: values.relationship ?? "", guardian }
      : { childFirstName: values.childFirstName, childLastName: values.childLastName, gender: values.gender, ...contact, birthDate, answers, classOfferingIds: values.classOfferingIds };
    try {
      const headers = { init: { headers: check.current?.headers() } };
      const response = props.mode === "new"
        ? await submitJson(`/api/public/parent-signups/${encodeURIComponent(props.token)}`, { ...payload, registrationKey, website }, headers)
        : props.mode === "invite"
          ? await submitJson(`/api/public/parent-signups/invite/${encodeURIComponent(props.token)}`, { ...payload, website }, headers)
          : await submitJson(`/api/public/parent-signups/status/${encodeURIComponent(props.token)}`, { ...payload, revision }, { method: "PATCH" });
      if (first) {
        if (response.unavailable) check.current?.settle();
        else check.current?.settle(response.body);
      }
      if (response.unavailable) {
        setError(unavailableMessage(response));
        return;
      }
      if (first && !response.ok && check.current?.isRejection(response.body)) return;
      if (!response.ok) {
        const message = typeof response.body.message === "string" ? response.body.message : "That could not be sent.";
        const issues = Array.isArray(response.body.issues) ? response.body.issues as Array<{ key: string; message: string }> : [];
        const keyed = response.body.error === "KEY_REFUSED" ? [{ key: "registrationKey", message }] : issues;
        if (keyed.length > 0) show(keyed.map((issue) => ({ key: issue.key, label: fields.find((field) => field.key === issue.key)?.label ?? "", message: issue.message })));
        else setError(message);
        return;
      }
      setSaved(snapshot);
      if (first) {
        setDone(props.mode === "new"
          ? "Your sign-up was sent to the club. Nothing is final until the director approves it. Check your email for a private link to see the status or make a change. If this child was already sent in, use the link we emailed."
          : "Your sign-up was sent to the club. Nothing is final until the director approves it. Check your email for a private link to see the status or make a change.");
        return;
      }
      if (typeof response.body.revision === "number") setRevision(response.body.revision);
      if (response.body.needsApproval === true) {
        setDone(savedMessage("The director has to approve your change before it counts."));
      } else if (response.body.notApproved === true) {
        setDone(savedMessage("This sign-up is still not approved. Contact your club's director."));
      } else {
        setDone(savedMessage());
      }
    } catch {
      setError("That could not be sent. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  if (done && first) return <div className="inline-notice success" role="status"><strong>{done}</strong></div>;

  const input = (label: string, key: "childFirstName" | "childLastName" | "parentName" | "parentEmail", attributes: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label>
      <span>{label}<span aria-hidden="true">{"\u00a0*"}</span></span>
      <input id={`parent-${key}`} maxLength={key === "parentEmail" ? 254 : 80} required value={values[key]} onChange={(event) => set(key, event.target.value)} {...fieldErrorProps(`parent-${key}-problem`, problems[key])} {...attributes} />
      <FieldError id={`parent-${key}-problem`}>{problems[key]}</FieldError>
    </label>
  );

  return (
    <form
      className={`club-form-fill ${styles.form}`}
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {summary.items.length > 0 && <FormErrorSummary action="sending" items={summary.items} ref={summary.ref} />}
      {props.mode === "new" && (
        <fieldset className="public-manage-card form-stack" disabled={saving}>
          <ClubFormSectionTitle>Registration key</ClubFormSectionTitle>
          <label>
            <span>Key from your club&apos;s director<span aria-hidden="true">{"\u00a0*"}</span></span>
            <input autoCapitalize="characters" autoComplete="off" id="parent-registrationKey" maxLength={20} required value={registrationKey} onChange={(event) => setRegistrationKey(event.target.value)} {...fieldErrorProps("parent-registrationKey-problem", problems.registrationKey)} />
            <FieldError id="parent-registrationKey-problem">{problems.registrationKey}</FieldError>
          </label>
        </fieldset>
      )}
      {!invited && <fieldset className="public-manage-card form-stack" disabled={saving}>
        <ClubFormSectionTitle>Your child</ClubFormSectionTitle>
        {input("First name", "childFirstName")}
        {input("Last name", "childLastName")}
        <BirthDateField defaultValue={values.birthDate} label={"Birth date\u00a0*"} error={problems.birthDate} name="birthDate" onParsedChange={setBirthDate} required />
        <label>
          <span>Gender<span aria-hidden="true">{"\u00a0*"}</span></span>
          <select id="parent-gender" required value={values.gender} onChange={(event) => set("gender", event.target.value)} {...fieldErrorProps("parent-gender-problem", problems.gender)}>
            <option value="">Choose…</option>
            <option value="FEMALE">Female</option>
            <option value="MALE">Male</option>
          </select>
          <FieldError id="parent-gender-problem">{problems.gender}</FieldError>
        </label>
      </fieldset>}
      {invited && asksBirthDate && (
        <fieldset className="public-manage-card form-stack" disabled={saving}>
          <ClubFormSectionTitle>Your child</ClubFormSectionTitle>
          <BirthDateField defaultValue={values.birthDate} label={"Birth date\u00a0*"} error={problems.birthDate} name="birthDate" onParsedChange={setBirthDate} required />
        </fieldset>
      )}
      <fieldset className="public-manage-card form-stack" disabled={saving}>
        <ClubFormSectionTitle>Parent or guardian</ClubFormSectionTitle>
        {input("Your name", "parentName", { autoComplete: "name", maxLength: 120 })}
        {input("Email", "parentEmail", { type: "email", autoComplete: "email" })}
        <label>
          <span>Phone<span aria-hidden="true">{"\u00a0*"}</span></span>
          <PhoneInput error={problems.parentPhone} errorId="parent-parentPhone-problem" id="parent-parentPhone" label="Your phone" onValueChange={(value) => set("parentPhone", value)} required stored={props.mode === "edit" ? props.values.parentPhone : null} value={values.parentPhone} />
        </label>
        {invited && (
          <>
            <label>
              <span>Your relationship to the child<span aria-hidden="true">{"\u00a0*"}</span></span>
              <select id="parent-relationship" required value={values.relationship ?? ""} onChange={(event) => set("relationship", event.target.value)} {...fieldErrorProps("parent-relationship-problem", problems.relationship)}>
                <option value="">Choose…</option>
                {RELATIONSHIPS.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
              <FieldError id="parent-relationship-problem">{problems.relationship}</FieldError>
            </label>
            <label className={styles.confirm}>
              <input checked={guardian} id="parent-guardian" onChange={(event) => setGuardian(event.target.checked)} required type="checkbox" {...fieldErrorProps("parent-guardian-problem", problems.guardian)} />
              <span>I am this child&apos;s parent or guardian.<FieldError id="parent-guardian-problem">{problems.guardian}</FieldError></span>
            </label>
          </>
        )}
      </fieldset>
      {props.definition.sections.filter((section) => section.fields.some((field) => isFieldVisible(field, values.answers))).map((section) => (
        <fieldset className="public-manage-card form-stack" disabled={saving} key={section.id}>
          <ClubFormSectionTitle>{section.title}</ClubFormSectionTitle>
          {section.fields.filter((field) => isFieldVisible(field, values.answers)).map((field) => (
            <FieldInput
              answers={values.answers}
              field={field}
              isSensitive={false}
              key={field.id}
              lockedDate={false}
              onBlur={() => undefined}
              onChange={(value) => setValues((current) => ({ ...current, answers: { ...current.answers, [field.key]: value } }))}
              problem={problems[field.key] ?? typedAnswerProblem(field, values.answers[field.key]) ?? ""}
              value={values.answers[field.key]}
            />
          ))}
        </fieldset>
      ))}
      {sessions.length > 0 && (
        <fieldset className="public-manage-card form-stack" disabled={saving}>
          <ClubFormSectionTitle>Classes</ClubFormSectionTitle>
          <p className={`field-help ${styles.help}`}>Choose up to one class in each session. A seat is held only after the director approves.</p>
          {sessions.map((sessionKey, index) => {
            const options = props.classes.filter((option) => option.sessionKey === sessionKey);
            const chosen = values.classOfferingIds.find((id) => options.some((option) => option.id === id)) ?? "";
            return (
              <label key={sessionKey}>
                <span>{sessionKey === "ALL" ? "Class for every session" : `Class choice ${index + 1}`}</span>
                <select value={chosen} onChange={(event) => set("classOfferingIds", [...values.classOfferingIds.filter((id) => !options.some((option) => option.id === id)), ...(event.target.value ? [event.target.value] : [])])}>
                  <option value="">No class</option>
                  {options.map((option) => (
                    <option disabled={option.full && option.id !== chosen} key={option.id} translate="no" value={option.id}>{option.label}{option.rule ? ` (needs ${option.rule})` : ""}{option.full ? " (full)" : ""}</option>
                  ))}
                </select>
                {options.find((option) => option.id === chosen)?.rule ? <span className={`field-help ${styles.help}`}>This class needs {options.find((option) => option.id === chosen)!.rule}. The director checks this.</span> : null}
              </label>
            );
          })}
        </fieldset>
      )}
      {first && <HoneypotField onChange={setWebsite} value={website} />}
      {first && <SecurityCheck action="parent-signup" config={props.securityCheck} handleRef={check} />}
      {error && <p className="inline-notice warning" role="alert">{error}</p>}
      {done && <FormMessage message={done} tone="success" />}
      <div className={styles.actions}>
        <SubmitButton label={first ? "Send sign-up" : "Save changes"} submitting={saving} submittingLabel={first ? "Sending…" : "Saving…"} />
      </div>
    </form>
  );
}
