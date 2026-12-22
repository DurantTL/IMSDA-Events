"use client";

import { useState, type FormEvent } from "react";
import { ListPager } from "@/components/list-pager";
import { paginate } from "@/lib/pagination";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import {
  eventPhotoChildrenChoices,
  eventPhotoChildrenLabels,
  eventPhotoTakedownLabels,
  eventPhotoTakedownReasons,
  MAX_EVENT_PHOTO_CAPTION_LENGTH,
  MAX_EVENT_PHOTOS_PER_PERSON,
  type EventPhotoChildrenChoice,
} from "@/modules/event-photos/domain";
import { ADULT_CONFIRMATION_TEXT, OWN_CHILDREN_PERMISSION_TEXT, photoTakedownByEmailText } from "@/modules/event-photos/wording";
import type { AttendeeEventPhoto, OwnEventPhoto } from "@/modules/event-photos/repository";
import styles from "@/components/attendee-event-photos.module.css";

const stateLabels: Record<OwnEventPhoto["state"], string> = {
  WAITING: "Waiting for event staff to review it",
  SHARED: "Shared with people registered for this event",
  HIDDEN: "Hidden while event staff check it",
  NOT_APPROVED: "Not approved. Only you can see this notice.",
};

async function send(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, cache: "no-store" });
  const result = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) throw new Error(result.message ?? "That did not work. Please try again.");
}

function altText(photo: AttendeeEventPhoto) {
  return photo.caption || `Event photo shared by ${photo.uploaderName}`;
}

type Props = {
  eventId: string;
  mine: OwnEventPhoto[];
  shared: AttendeeEventPhoto[];
  canUpload: boolean;
  registered: boolean;
  helpEmail: string;
};

const PHOTOS_PER_PAGE = 24;

export function AttendeeEventPhotos({ eventId, mine, shared, canUpload, registered, helpEmail }: Props) {
  const endpoint = `/api/attendee/events/${encodeURIComponent(eventId)}/photos`;
  const fileUrl = (photoId: string, size: "thumb" | "full") => `${endpoint}/${encodeURIComponent(photoId)}/file?size=${size}`;
  const [page, setPage] = useState(1);
  const [childrenShown, setChildrenShown] = useState<EventPhotoChildrenChoice | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  // A chosen file or typed words that have not been sent yet.
  const [dirty, setDirty] = useState(false);
  const allowNavigation = useUnsavedChangesGuard(dirty);

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await work();
      // The lists come from the server, so a change is shown by loading the page again.
      allowNavigation();
      window.location.reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That did not work. Please try again.");
      setBusy(false);
    }
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = new FormData(event.currentTarget);
    void run(() => send(endpoint, { method: "POST", body }));
  }

  function takedown(event: FormEvent<HTMLFormElement>, photoId: string) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    void run(() => send(`${endpoint}/${encodeURIComponent(photoId)}/takedown`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: form.get("reason"), detail: String(form.get("detail") ?? "") }),
    }));
  }

  const sharedPage = paginate(shared, page, PHOTOS_PER_PAGE);

  function picture(photo: AttendeeEventPhoto) {
    return (
      <a href={fileUrl(photo.id, "full")} rel="noopener noreferrer" target="_blank">
        {/* Private, authorized files: the image optimizer must not copy them. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img alt={altText(photo)} loading="lazy" src={fileUrl(photo.id, "thumb")} />
      </a>
    );
  }

  return (
    <>
      {error && <p className="inline-notice error" role="alert">{error}</p>}

      {canUpload && (
        <section aria-labelledby="share_photo_title" className="public-manage-card">
          <div className="public-manage-card-heading">
            <h2 id="share_photo_title">Share a photo</h2>
            <p>
              JPG, PNG or WebP, up to 10 MB and {MAX_EVENT_PHOTOS_PER_PERSON} photos. Event staff check every photo before
              anyone else sees it. Only people registered for this event can see it.
            </p>
          </div>
          <form className={styles.form} onChange={() => setDirty(true)} onSubmit={upload}>
            <label className={styles.field}>
              <span>Photo</span>
              <input accept="image/jpeg,image/png,image/webp" name="file" required type="file" />
            </label>
            <label className={styles.field}>
              <span>Describe the photo (optional, read aloud to people who cannot see it)</span>
              <input maxLength={MAX_EVENT_PHOTO_CAPTION_LENGTH} name="caption" type="text" />
            </label>
            <fieldset className={styles.choices}>
              <legend>Are children shown?</legend>
              {eventPhotoChildrenChoices.map((choice) => (
                <label className={styles.choice} key={choice}>
                  <input checked={childrenShown === choice} name="childrenShown" onChange={() => setChildrenShown(choice)} required type="radio" value={choice} />
                  <span>{eventPhotoChildrenLabels[choice]}</span>
                </label>
              ))}
            </fieldset>
            {childrenShown === "OWN_ONLY" && (
              <label className={styles.choice}>
                <input name="ownChildrenPermission" required type="checkbox" value="yes" />
                <span>{OWN_CHILDREN_PERMISSION_TEXT}</span>
              </label>
            )}
            <label className={styles.choice}>
              <input name="adultConfirmed" required type="checkbox" value="yes" />
              <span>{ADULT_CONFIRMATION_TEXT}</span>
            </label>
            <div className={styles.actions}>
              <button className="primary-button" disabled={busy} type="submit">{busy ? "Sending…" : "Send for review"}</button>
            </div>
          </form>
        </section>
      )}

      {mine.length > 0 && (
        <section aria-labelledby="my_photos_title" className="public-manage-card">
          <div className="public-manage-card-heading"><h2 id="my_photos_title">Your photos</h2></div>
          <ul className={styles.grid}>
            {mine.map((photo) => (
              <li className={styles.card} key={photo.id}>
                {photo.state !== "NOT_APPROVED" && picture(photo)}
                {photo.caption && <p>{photo.caption}</p>}
                <p><strong>{stateLabels[photo.state]}</strong></p>
                <div className={styles.actions}>
                  <button className="secondary-button" disabled={busy} onClick={() => setDeleting(photo.id)} type="button">Delete photo</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {registered && (
        <section aria-labelledby="shared_photos_title" className="public-manage-card">
          <div className="public-manage-card-heading"><h2 id="shared_photos_title">Photos from other attendees</h2></div>
          {shared.length === 0 ? (
            <EmptyState hint="Photos appear here after event staff approve them." title="No photos yet">No one else has shared a photo for this event yet.</EmptyState>
          ) : (
            <ul className={styles.grid}>
              {sharedPage.items.map((photo) => (
                <li className={styles.card} key={photo.id}>
                  {picture(photo)}
                  {photo.caption && <p>{photo.caption}</p>}
                  <p>Shared by <span translate="no">{photo.uploaderName}</span></p>
                  <details>
                    <summary className={styles.choice}>Ask for this photo to be removed</summary>
                    <form className={styles.form} onSubmit={(event) => takedown(event, photo.id)}>
                      <label className={styles.field}>
                        <span>Reason</span>
                        <select name="reason">
                          {eventPhotoTakedownReasons.map((reason) => <option key={reason} value={reason}>{eventPhotoTakedownLabels[reason]}</option>)}
                        </select>
                      </label>
                      <label className={styles.field}>
                        <span>Anything staff should know (optional)</span>
                        <textarea maxLength={500} name="detail" rows={3} />
                      </label>
                      <p>The photo is hidden at once while event staff decide.</p>
                      <div className={styles.actions}>
                        <button className="secondary-button" disabled={busy} type="submit">Send removal request</button>
                      </div>
                    </form>
                  </details>
                </li>
              ))}
            </ul>
          )}
          <ListPager label="Shared photo pages" noun="photos" nounOne="photo" onPage={setPage} slice={sharedPage} />
        </section>
      )}

      <p>{photoTakedownByEmailText(helpEmail)}</p>

      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete photo"
        destructive
        onCancel={() => setDeleting(null)}
        onConfirm={() => void run(() => send(`${endpoint}/${encodeURIComponent(deleting!)}`, { method: "DELETE" }))}
        open={deleting !== null}
        title="Delete this photo?"
      >
        <p>It is removed for everyone and cannot be brought back.</p>
      </ConfirmDialog>
    </>
  );
}
