"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Camera, Trash2 } from "lucide-react";
import { savedMessage } from "@/components/form-message";
import { useConfirm } from "@/components/use-confirm";
import { PROFILE_PHOTO_UNREADABLE, shrinkProfilePhoto } from "@/components/profile-photo-resize";
import { initialsOf } from "@/components/profile-photo-card";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { addedByLabel, memberPhotoUrl, type MemberPhotoSubject } from "@/modules/profile-photos/member-photo-domain";
import styles from "./profile-photo-card.module.css";

export type MemberPhotoCardProps = {
  /** The person's name, for the initials and the labels. */
  name: string;
  subject: MemberPhotoSubject;
  version: number | null;
  /** The route that takes the upload (POST) and the removal (DELETE). */
  endpoint: string;
  /**
   * "own" is a person's own profile; "director" is a club director adding a photo for an adult member; "linked" is a person
   * with an account who sees a photo a director added for their roster row and can only remove it (#1640).
   */
  mode: "own" | "director" | "linked";
  addedByName?: string | null;
  removedByStaffAt?: string | null;
  /** Own mode: whether other members see the photo. Null or absent when this account is not offered the choice. */
  sharing?: boolean | null;
  /** Director mode: the consent wording and its version, read from one constant on the server. */
  consent?: { version: string; text: string; placeholder: boolean };
};

/**
 * Add, change or remove an adult's profile photo (#1640). The browser shrinks the photo first; the server checks it again,
 * drops hidden camera data and stores two small sizes. No photo means initials. In director mode the director must tick
 * the consent statement before a photo can be chosen.
 */
export function MemberPhotoCard({ name, subject, version, endpoint, mode, addedByName, removedByStaffAt, sharing, consent }: MemberPhotoCardProps) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const inputRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<"upload" | "remove" | "share" | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const hasPhoto = version !== null;
  const own = mode !== "director";
  const linked = mode === "linked";
  const uploading = busy && busyAction === "upload";
  const removing = busy && busyAction === "remove";
  const needsConsent = mode === "director";
  const subjectName = own ? "your" : `${name}'s`;

  async function choose(file: File | undefined) {
    if (!file) return;
    setBusyAction("upload");
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const blob = await shrinkProfilePhoto(file);
      const body = new FormData();
      body.append("file", blob, "profile-photo.jpg");
      if (consent) body.append("consent", consent.version);
      const response = await fetch(endpoint, { method: "POST", body });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(typeof result.message === "string" ? result.message : "The photo could not be saved. Please try again.");
      }
      setMessage(own ? "Your profile photo was saved." : `${name}'s photo was saved.`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : PROFILE_PHOTO_UNREADABLE);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function remove() {
    const confirmed = await confirm({
      title: linked ? "Remove the photo a director added" : own ? "Remove your profile photo" : `Remove the photo of ${name}`,
      body: `The stored photo is deleted. Initials show instead. A photo can be added again at any time.`,
      confirmLabel: "Remove photo",
      destructive: true,
    });
    if (!confirmed) return;
    setBusyAction("remove");
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(endpoint, { method: "DELETE" });
      if (!response.ok) throw new Error("The photo could not be removed. Please try again.");
      setChoice(null);
      setMessage(linked ? "The photo was removed." : own ? "Your profile photo was removed." : `${name}'s photo was removed.`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The photo could not be removed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const offersSharing = mode === "own" && typeof sharing === "boolean" && hasPhoto;
  // The box answers at once; a refusal puts it back.
  const [choice, setChoice] = useState<boolean | null>(null);
  const shared = offersSharing && (choice ?? sharing === true);

  async function share(on: boolean) {
    if (busy) return;
    setChoice(on);
    setBusyAction("share");
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const response = await fetch(endpoint, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ showToOthers: on }) });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(typeof result.message === "string" ? result.message : "That could not be saved. Please try again.");
      }
      setMessage(savedMessage());
      router.refresh();
    } catch (caught) {
      setChoice(null);
      setError(caught instanceof Error ? caught.message : "That could not be saved. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const chooseDisabled = busy || (needsConsent && !agreed);

  return (
    <section aria-label={own ? undefined : `Photo of ${name}`} aria-labelledby={own ? headingId : undefined} className={`panel ${styles.card}`}>
      {own && (
        <div className="section-heading">
          <div>
            <p className="eyebrow">{linked ? "Club roster" : "Registration account"}</p>
            <h2 id={headingId}>{linked ? "Photo a club director added" : "Profile photo"}</h2>
          </div>
        </div>
      )}
      {removedByStaffAt && !hasPhoto && !linked && (
        <p className="inline-notice" role="status">
          A staff member removed {subjectName} profile photo on {formatInConferenceTime(removedByStaffAt, { dateStyle: "medium" })}.{own ? " You can add a different one." : ""}
        </p>
      )}
      <div className={styles.row}>
        {hasPhoto
          // eslint-disable-next-line @next/next/no-img-element -- a signed-in route, not a static asset
          ? <img alt="" className={styles.photo} height={96} src={memberPhotoUrl(subject, version, "full")} width={96} />
          : <span aria-hidden="true" className={styles.initials}>{initialsOf(name)}</span>}
        <div className={styles.actions}>
          {!linked && <input
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
            hidden
            disabled={chooseDisabled}
            id={`${headingId}-input`}
            onChange={(event) => { void choose(event.target.files?.[0]); }}
            ref={inputRef}
            type="file"
          />}
          {!linked && (
            <button aria-busy={uploading} className="secondary-button" disabled={chooseDisabled} onClick={() => inputRef.current?.click()} type="button">
              <Camera aria-hidden="true" size={16} />
              {uploading ? "Saving…" : hasPhoto ? "Change photo" : own ? "Add a profile photo" : "Add a photo"}
            </button>
          )}
          {hasPhoto && (
            <button aria-busy={removing} className="secondary-button" disabled={busy} onClick={() => { void remove(); }} type="button">
              <Trash2 aria-hidden="true" size={16} />
              {removing ? "Removing…" : "Remove photo"}
            </button>
          )}
        </div>
      </div>
      {hasPhoto && !own && addedByName !== undefined && <p className={`field-help ${styles.help}`}>{addedByLabel(addedByName)}</p>}
      {hasPhoto && linked && <p className={`field-help ${styles.help}`}>{addedByLabel(addedByName)}. Choose Remove photo to delete it. Your own photo, if you add one, shows instead.</p>}
      {offersSharing && (
        <div className="field">
          <label className={styles.consentRow}>
            <input aria-describedby={`${headingId}-sharing`} aria-disabled={busy} checked={shared} onChange={(event) => { void share(event.target.checked); }} type="checkbox" />
            <span>Show my photo to others in event communities and club groups</span>
          </label>
          <p className={`field-help ${styles.help}`} id={`${headingId}-sharing`}>
            When this is on, people who already see your name in an event community, in its “Who is coming” list or in your club groups also see this photo. That includes any members under 18 in your club groups; parents reading a group don’t. When it is off, they see your initials. Removing your photo turns this off.
          </p>
        </div>
      )}
      {needsConsent && consent && (
        <div className="field">
          <p id={`${headingId}-consent`}>{consent.text}</p>
          {consent.placeholder && <p className={`field-help ${styles.help}`}>This wording is not final yet.</p>}
          <label className={styles.consentRow}>
            <input aria-describedby={`${headingId}-consent`} checked={agreed} disabled={busy} onChange={(event) => setAgreed(event.target.checked)} type="checkbox" />
            <span>I have read this and the member agrees.</span>
          </label>
        </div>
      )}
      <p className={`field-help ${styles.help}`}>
        {shared
          ? "Shown to you, to staff who already see you on their lists, and to the people described above. Never shown on public pages, emails, exports or name badges. Location and other hidden photo data are removed."
          : own
          ? "Shown only to you and to staff who already see you on their lists. Never shown on public pages, emails, exports or name badges. Location and other hidden photo data are removed."
          : "Adults only. Shown only to you and to staff who already see this person. Never shown on public pages, emails, exports or name badges. Location and other hidden photo data are removed."}
      </p>
      <div role="status">{message && <p className="auth-success">{message}</p>}</div>
      <div role="alert">{error && <p className="form-error">{error}</p>}</div>
      {confirmDialog}
    </section>
  );
}
