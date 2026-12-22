"use client";

import { SubmitButton } from "@/components/submit-button";
import { useState } from "react";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { EmailInput } from "@/components/email-input";
import { PhoneInput } from "@/components/phone-input";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { guardianErrorItems } from "@/components/roster-guardian-fields";
import { BirthDateField } from "@/components/birth-date-field";
import { RosterTypeDefinitions } from "@/components/roster-type-definitions";
import type { RosterAddReview } from "@/modules/club-forms/roster-add";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { rosterFormFieldOrder, validateRosterForm, type RosterFormErrors, type RosterFormField } from "@/modules/club-rosters/form-validation";
import {
  attendeeTypeAgeHint,
  rosterTltLabel,
  clubRosterAttendeeTypeLabels,
  clubRosterGenderLabels,
  defaultRosterRole,
  displayRosterRole,
  BAPTIZED_LABEL,
  CHURCH_MEMBER_LABEL,
  clubBaptizedLabels,
  clubChurchMemberLabels,
  clubSchoolGradeLabels,
  clubSchoolGrades,
  clubSchoolTypeLabels,
  clubOffersTlt,
  rosterClassOptions,
} from "@/modules/club-rosters/domain";
import {
  GUARDIAN_SLOTS,
  guardianFieldLabels,
  EMERGENCY_CONTACT_TERM,
  validateGuardianForm,
  type GuardianFormErrors,
} from "@/modules/club-rosters/guardians-domain";

/**
 * The "Add to roster" review screen (#721). Everything is pre-filled from the
 * form's mapped answers and editable; nothing is saved until "Add to roster"
 * (or "Link to existing member") is pressed. The birth date goes to the server
 * to be sealed, exactly as on the roster screen.
 */

type Duplicate = RosterAddReview["duplicates"][number];

const fieldLabels: Record<RosterFormField, string> = { firstName: "First name", lastName: "Last name", birthDate: "Birth date", gender: "Gender" };

export function ClubFormRosterAdd({ review, formHref, clubKind }: { review: RosterAddReview; formHref: string; /** Pathfinder or Adventurer: the role wording (#1517). */ clubKind?: string | null }) {
  const { prefill } = review;
  const [fieldErrors, setFieldErrors] = useState<RosterFormErrors>({});
  const [guardianErrors, setGuardianErrors] = useState<GuardianFormErrors>({});
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [formType, setFormType] = useState<string>(prefill.attendeeType);
  const [formBirthDate, setFormBirthDate] = useState(prefill.birthDate);
  const [duplicates, setDuplicates] = useState<Duplicate[]>(review.duplicates);
  // Any edit to the pre-filled review since it loaded (#1468). A successful add or link leaves the page, so it lets that through first.
  const [dirty, setDirty] = useState(false);
  const allowNavigation = useUnsavedChangesGuard(dirty, "You have unsaved changes to this roster entry. Leave this page and discard them?");
  const base = `/api/attendee/clubs/${encodeURIComponent(review.organizationId)}/forms/submissions/${encodeURIComponent(review.submissionId)}/roster`;
  const typeHint = formBirthDate
    ? attendeeTypeAgeHint(formType as keyof typeof clubRosterAttendeeTypeLabels, formBirthDate, calendarDateInEventTimeZone(new Date(), "America/Chicago"))
    : null;

  const term = EMERGENCY_CONTACT_TERM;

  async function send(body: unknown) {
    setSaving(true);
    setError("");
    try {
      const response = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({})) as { message?: string; error?: string; issues?: Array<{ key: string; message: string }> };
      if (!response.ok) {
        if (result.error === "DUPLICATE_ON_ROSTER") {
          const found = (result.issues ?? [])
            .filter((issue) => issue.key.startsWith("duplicate:"))
            .map((issue) => ({ id: issue.key.slice("duplicate:".length), firstName: issue.message, lastName: "", attendeeType: "", status: "" }));
          if (found.length > 0) setDuplicates(found);
        }
        setError(result.message ?? result.issues?.[0]?.message ?? "This could not be added to the roster.");
        return;
      }
      // Back to the form, which now reads "Added to roster".
      allowNavigation();
      window.location.assign(formHref);
    } catch {
      setError("This could not be added to the roster. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  function confirm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const errors = validateRosterForm({
      firstName: String(form.get("firstName") ?? ""),
      lastName: String(form.get("lastName") ?? ""),
      birthDate: String(form.get("birthDate") ?? ""),
      birthDateText: String(form.get("birthDateText") ?? ""),
      gender: String(form.get("gender") ?? ""),
      editing: false,
    });
    setFieldErrors(errors);
    const guardians = Array.from({ length: GUARDIAN_SLOTS }, (_, index) => ({
      name: String(form.get(`g${index + 1}Name`) ?? "").trim(),
      relationship: String(form.get(`g${index + 1}Relationship`) ?? "").trim(),
      email: String(form.get(`g${index + 1}Email`) ?? "").trim(),
      phone: String(form.get(`g${index + 1}Phone`) ?? "").trim(),
    }));
    const guardianProblems = validateGuardianForm(guardians);
    setGuardianErrors(guardianProblems);
    const problems = [
      ...rosterFormFieldOrder.filter((field) => errors[field]).map((field) => ({
        targetId: field === "birthDate" ? "birthDate-input" : `roster-${field}`,
        message: summaryMessage(fieldLabels[field], errors[field] as string),
      })),
      ...guardianErrorItems(guardianProblems),
    ];
    if (problems.length > 0) {
      showSummary(problems);
      return;
    }
    clearSummary();
    void send({
      action: "ADD",
      member: {
        firstName: String(form.get("firstName") ?? ""),
        lastName: String(form.get("lastName") ?? ""),
        birthDate: String(form.get("birthDate") ?? ""),
        attendeeType: String(form.get("attendeeType") ?? "YOUTH"),
        role: String(form.get("role") ?? ""),
        classLevel: String(form.get("classLevel") ?? "") || null,
        // The TLT yes/no (#1851) is a Pathfinder's own; the server drops it for any other type.
        isTlt: String(form.get("attendeeType") ?? "YOUTH") === "YOUTH" && form.get("isTlt") === "on",
        // Grade, school type and church membership (#1664, #1668): a Pathfinder's own, copied from the form for the director to check.
        ...(String(form.get("attendeeType") ?? "YOUTH") === "YOUTH"
          ? {
            schoolGrade: String(form.get("schoolGrade") ?? "") || null,
            schoolType: String(form.get("schoolType") ?? "") || null,
            churchMember: String(form.get("churchMember") ?? "") || null,
          }
          : {}),
        // Baptized (#1852) is asked of every member type.
        baptized: String(form.get("baptized") ?? "") || null,
        gender: String(form.get("gender") ?? "") || null,
        guardians,
      },
    });
  }

  return (
    <div className="form-stack">
      <header>
        <p className="public-registration-eyebrow">Add to roster</p>
        <h2>Review before adding</h2>
        <p className="field-help">
          Pre-filled from <span translate="no">{review.formName}</span>. Check and change anything, then confirm. Nothing is added to the roster until you do.
          Health information on the form is never copied to the roster.
        </p>
      </header>

      {duplicates.length > 0 && (
        <div className="inline-notice" role="status">
          <p>
            <strong>{review.canAdd ? "Possible duplicate." : "Already filed."}</strong> {review.canAdd ? `Someone with this name and birth date is already on the ${review.clubYear} roster. Link this form to them
            instead of adding a duplicate.` : "This form belongs to this roster member."} Nothing is merged: linking only records which member this form belongs to.
          </p>
          <ul>
            {duplicates.map((member) => (
              <li key={member.id}>
                <span translate="no">{`${member.firstName} ${member.lastName}`.trim()}</span>{" "}
                <button className="secondary-button" disabled={saving} onClick={() => void send({ action: "LINK", memberId: member.id })} type="button">
                  Link to existing member
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && <div className="inline-notice error" role="alert">{error}</div>}

      {review.canAdd ? (
      <form
        className="form-stack"
        noValidate
        onInput={(event) => {
          setDirty(true);
          const name = (event.target as HTMLInputElement).name;
          const field = name === "birthDateText" ? "birthDate" : name;
          setFieldErrors((current) => (field in current ? { ...current, [field]: undefined } : current));
          clearSummaryField((event.target as HTMLElement).id);
          if (name in guardianErrors) setGuardianErrors((current) => ({ ...current, [name]: undefined }));
        }}
        onSubmit={confirm}
      >
        {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
        <div className="form-grid two-column">
          <label>
            First name
            <input {...fieldErrorProps("roster-firstName-error", fieldErrors.firstName)} autoComplete="off" defaultValue={prefill.firstName} id="roster-firstName" maxLength={80} name="firstName" required />
            <FieldError id="roster-firstName-error">{fieldErrors.firstName}</FieldError>
          </label>
          <label>
            Last name
            <input {...fieldErrorProps("roster-lastName-error", fieldErrors.lastName)} autoComplete="off" defaultValue={prefill.lastName} id="roster-lastName" maxLength={80} name="lastName" required />
            <FieldError id="roster-lastName-error">{fieldErrors.lastName}</FieldError>
          </label>
          <BirthDateField defaultValue={prefill.birthDate} error={fieldErrors.birthDate} label="Birth date" name="birthDate" onParsedChange={setFormBirthDate} required />
          <label>
            Type
            <select aria-describedby="roster-add-type-hint" defaultValue={prefill.attendeeType} name="attendeeType" onChange={(event) => setFormType(event.target.value)}>
              {Object.entries(clubRosterAttendeeTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <div className="roster-type-help">
            <RosterTypeDefinitions className="field-help" />
            <p className="field-help roster-type-hint" id="roster-add-type-hint" role="status">{typeHint ?? ""}</p>
          </div>
          <label>
            Current class
            <select defaultValue={prefill.classLevel ?? ""} name="classLevel">
              <option value="">None</option>
              {rosterClassOptions(clubKind, formType).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {formType === "YOUTH" && (
            <>
              {clubOffersTlt(clubKind) && (
                <label className="checkbox-label">
                  <input defaultChecked={prefill.isTlt} name="isTlt" type="checkbox" />
                  {rosterTltLabel}
                </label>
              )}
              <label>
                Grade
                <select defaultValue={prefill.schoolGrade ?? ""} name="schoolGrade">
                  <option value="">Not given</option>
                  {clubSchoolGrades.map((grade) => <option key={grade} value={grade}>{clubSchoolGradeLabels[grade]}</option>)}
                </select>
              </label>
              <label>
                School
                <select defaultValue={prefill.schoolType ?? ""} name="schoolType">
                  <option value="">Not given</option>
                  {Object.entries(clubSchoolTypeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>
                {CHURCH_MEMBER_LABEL}
                <select defaultValue={prefill.churchMember ?? ""} name="churchMember">
                  <option value="">Not given</option>
                  {Object.entries(clubChurchMemberLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              {prefill.directContact && (
                // Shown, not editable: it is the family's own answer on the form, and only the family changes it later.
                <p className="field-help club-form-field-wide" id="roster-direct-contact-note" style={{ margin: "4px 0 0" }}>
                  Youth director contact: the family {prefill.directContact === "AGREED" ? "agreed to" : "declined"} direct contact from the conference youth director. It is saved with the member as the form says, whether you add them or link the form to an existing youth member.
                </p>
              )}
            </>
          )}
          <label>
            {BAPTIZED_LABEL}
            <select defaultValue={prefill.baptized ?? ""} name="baptized">
              <option value="">Not given</option>
              {Object.entries(clubBaptizedLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label>
            Role (optional)
            <input defaultValue={displayRosterRole(prefill.role, clubKind, formType)} maxLength={60} name="role" placeholder={defaultRosterRole(formType, clubKind)} />
          </label>
          <label>
            Gender
            <select {...fieldErrorProps("roster-gender-error", fieldErrors.gender)} defaultValue={prefill.gender ?? ""} id="roster-gender" name="gender" required>
              <option disabled value="">Choose one</option>
              {Object.entries(clubRosterGenderLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
            <FieldError id="roster-gender-error">{fieldErrors.gender}</FieldError>
          </label>
        </div>

        <fieldset className="roster-guardians">
            <legend>{`${term.plural} (optional)`}</legend>
            <p className="field-help">Up to two emergency contacts, from the contact details on the form. Only your club&apos;s director and deputy, Area Coordinators and conference staff with sensitive-data access can see them.</p>
            {Array.from({ length: GUARDIAN_SLOTS }, (_, index) => {
              const slot = (index + 1) as 1 | 2;
              const value = prefill.guardians[index];
              return (
                <div className="roster-guardian-slot" key={slot} role="group" aria-label={`${term.singular} ${slot}`}>
                  <div className="form-grid two-column">
                    <label>{guardianFieldLabels.name}
                      <input autoComplete="off" defaultValue={value.name} maxLength={120} name={`g${slot}Name`} />
                    </label>
                    <label>{guardianFieldLabels.relationship}
                      <input autoComplete="off" defaultValue={value.relationship} maxLength={60} name={`g${slot}Relationship`} placeholder="e.g. Spouse or parent" />
                    </label>
                    <label>{guardianFieldLabels.email}
                      <EmailInput autoComplete="email" defaultValue={value.email} error={guardianErrors[`g${slot}Email`]} errorId={`roster-g${slot}Email-error`} id={`roster-g${slot}Email`} label={guardianFieldLabels.email} maxLength={160} name={`g${slot}Email`} />
                    </label>
                    <label>{guardianFieldLabels.phone}
                      <PhoneInput defaultValue={value.phone} error={guardianErrors[`g${slot}Phone`]} errorId={`roster-g${slot}Phone-error`} id={`roster-g${slot}Phone`} label={guardianFieldLabels.phone} name={`g${slot}Phone`} />
                    </label>
                  </div>
                </div>
              );
            })}
        </fieldset>

        <div className="intro-actions">
          <SubmitButton className="primary-button" label="Add to roster" submitting={saving} submittingLabel="Adding…" />
          <a className="text-button" href={formHref}>Cancel</a>
        </div>
      </form>
      ) : (
        <p className="field-help">This form is already filed against a roster member, so it can only be linked to them. No new person is added.</p>
      )}
    </div>
  );
}
