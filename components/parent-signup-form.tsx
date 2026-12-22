"use client";

import { useRef, useState } from "react";
import { BirthDateField } from "@/components/birth-date-field";
import { FieldInput } from "@/components/club-form-fill-in";
import { ClubFormSectionTitle } from "@/components/club-form-section-title";
import { HoneypotField } from "@/components/honeypot-field";
import { SecurityCheck, type SecurityCheckConfig, type SecurityCheckHandle } from "@/components/security-check/security-check";
import { SubmitButton } from "@/components/submit-button";
import { submitJson, unavailableMessage } from "@/lib/submit-json";
import { isFieldVisible, typedAnswerProblem, type RegistrationFormDefinition } from "@/modules/forms/definition";
import { RELATIONSHIPS } from "@/modules/parent-signups/domain";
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
  const [done, setDone] = useState("");
  const [birthDate, setBirthDate] = useState(values.birthDate);
  const [guardian, setGuardian] = useState(props.mode === "edit");
  // Sent through an invitation: the roster owns the child's details, so they are neither asked nor shown.
  const invited = props.mode === "invite" || (props.mode === "edit" && props.invited);
  const asksBirthDate = props.mode === "new" || (props.mode === "edit" && !props.invited) || props.needsBirthDate;
  const first = props.mode !== "edit";
  const check = useRef<SecurityCheckHandle>(null);

  const set = <Key extends keyof Values>(key: Key, value: Values[Key]) => setValues((current) => ({ ...current, [key]: value }));
  const sessions = [...new Set(props.classes.map((option) => option.sessionKey))];

  async function send() {
    if (saving) return;
    if (asksBirthDate && !birthDate) {
      setError("Enter the child's birth date.");
      return;
    }
    if (first && !check.current?.require("Send sign-up")) return;
    setSaving(true);
    setError("");
    setDone("");
    const sections = props.definition.sections.flatMap((section) => section.fields);
    const answers = Object.fromEntries(sections.filter((field) => isFieldVisible(field, values.answers) && values.answers[field.key] !== undefined).map((field) => [field.key, values.answers[field.key]]));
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
        setError(typeof response.body.message === "string" ? response.body.message : "That could not be sent.");
        return;
      }
      if (first) {
        setDone("Your sign-up was sent to the club. Nothing is final until the director approves it. Check your email for a private link to see the status or make a change.");
        return;
      }
      if (response.body.needsApproval === true) {
        setRevision((current) => current + 1);
        setDone("Your change was saved. The director has to approve it before it counts.");
      } else {
        setDone("Your change was saved.");
      }
    } catch {
      setError("That could not be sent. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  if (done && first) return <div className="inline-notice success" role="status"><strong>{done}</strong></div>;

  const input = (label: string, key: "childFirstName" | "childLastName" | "parentName" | "parentEmail" | "parentPhone", attributes: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label>
      <span>{label}<span aria-hidden="true">{"\u00a0*"}</span></span>
      <input maxLength={key === "parentEmail" ? 254 : 80} required value={values[key]} onChange={(event) => set(key, event.target.value)} {...attributes} />
    </label>
  );

  return (
    <form
      className="club-form-fill"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      {props.mode === "new" && (
        <fieldset className="public-manage-card form-stack" disabled={saving}>
          <ClubFormSectionTitle>Registration key</ClubFormSectionTitle>
          <label>
            <span>Key from your club&apos;s director<span aria-hidden="true">{"\u00a0*"}</span></span>
            <input autoCapitalize="characters" autoComplete="off" maxLength={20} required value={registrationKey} onChange={(event) => setRegistrationKey(event.target.value)} />
          </label>
        </fieldset>
      )}
      {!invited && <fieldset className="public-manage-card form-stack" disabled={saving}>
        <ClubFormSectionTitle>Your child</ClubFormSectionTitle>
        {input("First name", "childFirstName")}
        {input("Last name", "childLastName")}
        <BirthDateField defaultValue={values.birthDate} label={"Birth date\u00a0*"} name="birthDate" onParsedChange={setBirthDate} required />
        <label>
          <span>Gender<span aria-hidden="true">{"\u00a0*"}</span></span>
          <select required value={values.gender} onChange={(event) => set("gender", event.target.value)}>
            <option value="">Choose…</option>
            <option value="FEMALE">Female</option>
            <option value="MALE">Male</option>
          </select>
        </label>
      </fieldset>}
      {invited && asksBirthDate && (
        <fieldset className="public-manage-card form-stack" disabled={saving}>
          <ClubFormSectionTitle>Your child</ClubFormSectionTitle>
          <BirthDateField defaultValue={values.birthDate} label={"Birth date\u00a0*"} name="birthDate" onParsedChange={setBirthDate} required />
        </fieldset>
      )}
      <fieldset className="public-manage-card form-stack" disabled={saving}>
        <ClubFormSectionTitle>Parent or guardian</ClubFormSectionTitle>
        {input("Your name", "parentName", { autoComplete: "name", maxLength: 120 })}
        {input("Email", "parentEmail", { type: "email", autoComplete: "email" })}
        {input("Phone", "parentPhone", { type: "tel", autoComplete: "tel", maxLength: 40 })}
        {invited && (
          <>
            <label>
              <span>Your relationship to the child<span aria-hidden="true">{"\u00a0*"}</span></span>
              <select required value={values.relationship ?? ""} onChange={(event) => set("relationship", event.target.value)}>
                <option value="">Choose…</option>
                {RELATIONSHIPS.map((option) => <option key={option} value={option}>{option}</option>)}
              </select>
            </label>
            <label className={styles.confirm}>
              <input checked={guardian} onChange={(event) => setGuardian(event.target.checked)} required type="checkbox" />
              <span>I am this child&apos;s parent or guardian.</span>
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
              problem={typedAnswerProblem(field, values.answers[field.key]) ?? ""}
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
                    <option disabled={option.full && option.id !== chosen} key={option.id} value={option.id}>{option.label}{option.full ? " (full)" : ""}</option>
                  ))}
                </select>
              </label>
            );
          })}
        </fieldset>
      )}
      {first && <HoneypotField onChange={setWebsite} value={website} />}
      {first && <SecurityCheck action="parent-signup" config={props.securityCheck} handleRef={check} />}
      {error && <p className="inline-notice warning" role="alert">{error}</p>}
      {done && <p className="inline-notice success" role="status">{done}</p>}
      <div className={styles.actions}>
        <SubmitButton label={first ? "Send sign-up" : "Save changes"} submitting={saving} submittingLabel={first ? "Sending…" : "Saving…"} />
      </div>
    </form>
  );
}
