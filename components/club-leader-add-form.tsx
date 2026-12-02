"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { UserPlus } from "lucide-react";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { clubDirectorRoleLabels } from "@/modules/organizations/director-grants-domain";
import styles from "./club-leader-add-form.module.css";

type GrantResponse = {
  grants?: unknown[];
  granted?: { displayName: string; email: string; twoStepOn: boolean; emailQueued: boolean } | null;
  message?: string;
  issues?: Array<{ message?: string }>;
};

type Given = { displayName: string; email: string; twoStepOn: boolean; emailQueued: boolean; clubId: string; clubName: string };

/**
 * Add a leader from the Club leaders list: pick the club, the person's account email, the role and a reason. It posts
 * to the same club route the club's own Club admins page uses, so that route's permission check (a system
 * administrator, or a Clubs Administrator for a club) decides again on every save.
 */
export function ClubLeaderAddForm({
  clubs,
  defaultClubId,
}: {
  clubs: readonly { id: string; name: string }[];
  defaultClubId: string | null;
}) {
  const router = useRouter();
  const formId = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [typed, setTyped] = useState(false);
  const [error, setError] = useState("");
  const [given, setGiven] = useState<Given | null>(null);
  useUnsavedChangesGuard(open && typed);
  const startClub = defaultClubId && clubs.some((club) => club.id === defaultClubId) ? defaultClubId : "";

  function close() {
    setOpen(false);
    setTyped(false);
    setError("");
    openButton.current?.focus();
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    const clubId = String(form.get("club") ?? "");
    const club = clubs.find((option) => option.id === clubId);
    if (!club) {
      setError("Choose the club this leader belongs to.");
      return;
    }
    setSaving(true);
    setError("");
    setGiven(null);
    try {
      const response = await fetch(`/api/admin/organizations/${encodeURIComponent(club.id)}/director-grants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: String(form.get("email") ?? ""),
          role: String(form.get("role") ?? "DIRECTOR"),
          reason: String(form.get("reason") ?? ""),
        }),
      });
      const result = (await response.json().catch(() => ({}))) as GrantResponse;
      if (!response.ok || !result.grants) {
        throw new Error(result.message ?? result.issues?.[0]?.message ?? "The leader could not be added.");
      }
      formElement.reset();
      setTyped(false);
      setOpen(false);
      setGiven(result.granted ? { ...result.granted, clubId: club.id, clubName: club.name } : null);
      router.refresh();
      openButton.current?.focus();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The leader could not be added.");
    } finally {
      setSaving(false);
    }
  }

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
            <Link href={`/admin/organizations/${encodeURIComponent(given.clubId)}/directors`}>See all of this club&apos;s admins</Link>
          </p>
        </div>
      )}
      {open && (
        <form
          aria-labelledby={`${formId}-title`}
          className={`panel form-stack ${styles.form}`}
          id={formId}
          onChange={(event) => {
            const data = new FormData(event.currentTarget);
            setTyped(["email", "reason"].some((name) => String(data.get(name) ?? "").trim() !== "") || data.get("role") !== "DIRECTOR" || data.get("club") !== startClub);
          }}
          onSubmit={submit}
        >
          <h2 className={styles.title} id={`${formId}-title`}>Add a leader</h2>
          {error && <div className="inline-notice error" role="alert">{error}</div>}
          <div className="form-grid two-column">
            <label>
              Club
              <select defaultValue={startClub} name="club" required>
                <option disabled value="">Choose a club</option>
                {clubs.map((club) => <option key={club.id} translate="no" value={club.id}>{club.name}</option>)}
              </select>
            </label>
            <label>
              Role
              <select defaultValue="DIRECTOR" name="role">
                {Object.entries(clubDirectorRoleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label>
              Account email
              <input autoComplete="off" name="email" required type="email" />
            </label>
            <label>
              Reason
              <input maxLength={500} minLength={3} name="reason" placeholder="e.g. 2026–27 director per church board" required />
            </label>
          </div>
          <p className={`field-help ${styles.help}`}>
            The person needs a verified account first. If they don&apos;t have one, ask them to create one at /account/sign-up.
            To set start or end dates, use the club&apos;s own Club admins page.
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
