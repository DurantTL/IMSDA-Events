"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, type FormEvent } from "react";
import { UserPlus } from "lucide-react";
import { EmailInput } from "@/components/email-input";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { EMAIL_FIELD_MESSAGE, MAX_EMAIL_LENGTH, isEmail } from "@/lib/field-validation";
import { clubDirectorRoleLabels, handOutClubRoles, type ClubRole } from "@/modules/organizations/director-grants-domain";
import styles from "./club-leader-add-form.module.css";

type GrantResponse = {
  grants?: unknown[];
  granted?: { displayName: string; email: string; twoStepOn: boolean; emailQueued: boolean } | null;
  message?: string;
  issues?: Array<{ message?: string; path?: Array<string | number> }>;
};

type Given = { displayName: string; email: string; twoStepOn: boolean; emailQueued: boolean; clubId: string; clubName: string };
type Field = "club" | "email" | "reason";
type FieldErrors = Partial<Record<Field, string>>;

const FIELD_LABELS: Record<Field, string> = { club: "Club", email: "Account email", reason: "Reason" };
const FIELDS: readonly Field[] = ["club", "email", "reason"];

/**
 * Add a leader from the Club leaders list: pick the club, the person's account email, the role and a reason. It posts
 * to the same club route the club's own Club admins page uses, so that route's permission check (a system
 * administrator, or a Clubs Administrator for a club) decides again on every save.
 */
export function ClubLeaderAddForm({
  clubs,
  defaultClubId,
  limitedRoles = false,
}: {
  clubs: readonly { id: string; name: string }[];
  defaultClubId: string | null;
  limitedRoles?: boolean;
}) {
  const router = useRouter();
  const uid = useId();
  const formId = `${uid}-form`;
  const ids = { club: `${uid}-club`, email: `${uid}-email`, reason: `${uid}-reason` };
  const openButton = useRef<HTMLButtonElement>(null);
  const startClub = defaultClubId && clubs.some((club) => club.id === defaultClubId) ? defaultClubId : "";
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clubId, setClubId] = useState(startClub);
  const roles = handOutClubRoles(limitedRoles);
  const startRole: ClubRole = roles[0];
  const [role, setRole] = useState<ClubRole>(startRole);
  const [email, setEmail] = useState("");
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [failure, setFailure] = useState("");
  const [given, setGiven] = useState<Given | null>(null);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const dirty = open && (email.trim() !== "" || reason.trim() !== "" || role !== startRole || clubId !== startClub);
  useUnsavedChangesGuard(dirty);

  function reset() {
    setClubId(startClub);
    setRole(startRole);
    setEmail("");
    setReason("");
    setErrors({});
    setFailure("");
    clearSummary();
  }

  function close() {
    setOpen(false);
    reset();
    openButton.current?.focus();
  }

  function fieldChanged(field: Field) {
    clearSummaryField(ids[field]);
    setErrors((current) => (current[field] ? { ...current, [field]: undefined } : current));
  }

  function validate(): FieldErrors {
    const found: FieldErrors = {};
    if (!clubs.some((club) => club.id === clubId)) found.club = "Choose the club this leader belongs to.";
    if (!isEmail(email.trim())) found.email = EMAIL_FIELD_MESSAGE;
    if (reason.trim().length < 3) found.reason = "Give a short reason (at least 3 characters).";
    return found;
  }

  function showProblems(found: FieldErrors) {
    setErrors(found);
    showSummary(FIELDS.filter((key) => found[key]).map((key) => ({ targetId: ids[key], message: summaryMessage(FIELD_LABELS[key], found[key] as string) })));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure("");
    const found = validate();
    if (Object.keys(found).length > 0) {
      showProblems(found);
      return;
    }
    setErrors({});
    clearSummary();
    const club = clubs.find((option) => option.id === clubId)!;
    setSaving(true);
    setGiven(null);
    try {
      const response = await fetch(`/api/admin/organizations/${encodeURIComponent(club.id)}/director-grants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), role, reason: reason.trim() }),
      });
      const result = (await response.json().catch(() => ({}))) as GrantResponse;
      if (!response.ok || !result.grants) {
        const issue = result.issues?.[0];
        const field = issue?.path?.[0];
        if ((field === "email" || field === "reason") && issue?.message) {
          showProblems({ [field]: issue.message });
          return;
        }
        setFailure(result.message ?? issue?.message ?? "The leader could not be added.");
        return;
      }
      setOpen(false);
      reset();
      setGiven(result.granted ? { ...result.granted, clubId: club.id, clubName: club.name } : null);
      router.refresh();
      openButton.current?.focus();
    } catch {
      setFailure("The leader could not be added. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  const clubAdminsHref = (id: string) => `/admin/organizations/${encodeURIComponent(id)}/directors`;

  return (
    <div className={styles.wrap}>
      <p className={styles.actions}>
        <button
          aria-controls={formId}
          aria-expanded={open}
          className="secondary-button"
          onClick={() => {
            if (open) close();
            else {
              setGiven(null);
              setOpen(true);
            }
          }}
          ref={openButton}
          type="button"
        >
          <UserPlus aria-hidden="true" size={16} />
          Add a leader
        </button>
      </p>
      {given && (
        <div className="inline-notice success" role="status">
          <strong>
            <span translate="no">{given.displayName}</span> (<span translate="no">{given.email}</span>) is now a leader of{" "}
            <span translate="no">{given.clubName}</span>.
          </strong>
          <p className={styles.notice}>
            {given.emailQueued ? "We emailed them. " : "Email isn't set up on this server, so we didn't email them. "}
            {given.twoStepOn ? null : "Before they can open club pages, they'll set up two-step sign-in. "}
            <Link href={clubAdminsHref(given.clubId)}>See all of this club&apos;s admins</Link>
          </p>
        </div>
      )}
      {open && (
        <form aria-labelledby={`${uid}-title`} className={`panel form-stack ${styles.form}`} id={formId} noValidate onSubmit={(event) => void submit(event)}>
          <h2 className={styles.title} id={`${uid}-title`}>Add a leader</h2>
          {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
          {failure && <div className="inline-notice error" role="alert">{failure}</div>}
          <div className="form-grid two-column">
            <label>
              Club
              <select
                {...fieldErrorProps(`${ids.club}-error`, errors.club)}
                id={ids.club}
                name="club"
                onChange={(event) => { setClubId(event.target.value); fieldChanged("club"); }}
                value={clubId}
              >
                <option disabled value="">Choose a club</option>
                {clubs.map((club) => <option key={club.id} translate="no" value={club.id}>{club.name}</option>)}
              </select>
              <FieldError id={`${ids.club}-error`}>{errors.club}</FieldError>
            </label>
            <label>
              Role
              <select name="role" onChange={(event) => setRole(event.target.value as ClubRole)} value={role}>
                {roles.map((value) => <option key={value} value={value}>{clubDirectorRoleLabels[value]}</option>)}
              </select>
            </label>
            <label>
              Account email
              <EmailInput
                autoComplete="off"
                error={errors.email}
                errorId={`${ids.email}-error`}
                id={ids.email}
                label="Account email"
                maxLength={MAX_EMAIL_LENGTH}
                name="email"
                onValueChange={(value) => { setEmail(value); fieldChanged("email"); }}
                value={email}
              />
            </label>
            <label>
              Reason
              <input
                {...fieldErrorProps(`${ids.reason}-error`, errors.reason)}
                id={ids.reason}
                maxLength={500}
                name="reason"
                onChange={(event) => { setReason(event.target.value); fieldChanged("reason"); }}
                placeholder="e.g. 2026–27 director per church board"
                value={reason}
              />
              <FieldError id={`${ids.reason}-error`}>{errors.reason}</FieldError>
            </label>
          </div>
          <p className={`field-help ${styles.help}`}>
            The person needs a verified account first. If they don&apos;t have one, ask them to create one at{" "}
            <Link href="/account/sign-up">/account/sign-up</Link>.{" "}
            {clubId
              ? <>To set start or end dates, use the <Link href={clubAdminsHref(clubId)}>club&apos;s own Club admins page</Link>.</>
              : "To set start or end dates, use the club's own Club admins page."}
          </p>
          <div className={styles.buttons}>
            <SubmitButton className="primary-button" icon={<UserPlus aria-hidden="true" size={16} />} label="Add leader" submitting={saving} submittingLabel="Adding…" />
            <button className="secondary-button" disabled={saving} onClick={close} type="button">Cancel</button>
          </div>
        </form>
      )}
    </div>
  );
}
