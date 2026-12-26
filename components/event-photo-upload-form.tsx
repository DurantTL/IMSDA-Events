"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import {
  eventPhotoChildrenChoices,
  eventPhotoChildrenLabels,
  MAX_EVENT_PHOTO_CAPTION_LENGTH,
  MAX_EVENT_PHOTOS_PER_PERSON,
  type EventPhotoChildrenChoice,
} from "@/modules/event-photos/domain";
import { ADULT_CONFIRMATION_TEXT, OWN_CHILDREN_PERMISSION_TEXT } from "@/modules/event-photos/wording";
import styles from "@/components/attendee-event-photos.module.css";

export const eventPhotoUploadIntro = `JPG, PNG or WebP, up to 10 MB and ${MAX_EVENT_PHOTOS_PER_PERSON} photos. Event staff check every photo before anyone else sees it. Only people registered for this event can see it.`;

export async function sendEventPhotoRequest(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, cache: "no-store" });
  const result = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) throw new Error(result.message ?? "That did not work. Please try again.");
}

/**
 * The one way to share an event photo (#314), on the photos page and in the community: its fields, permission wording
 * and route. `onDirtyChange` tells the page that a chosen file or typed words have not been sent.
 */
export function EventPhotoUploadForm({ eventId, onDirtyChange, onShared, shareToCommunity = false }: {
  eventId: string;
  onDirtyChange: (dirty: boolean) => void;
  onShared?: () => void;
  /** The community's share box: the photo also becomes a community post. */
  shareToCommunity?: boolean;
}) {
  const router = useRouter();
  const [childrenShown, setChildrenShown] = useState<EventPhotoChildrenChoice | "">("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const body = new FormData(form);
    if (shareToCommunity) body.set("shareToCommunity", "yes");
    setBusy(true);
    setNotice(null);
    try {
      await sendEventPhotoRequest(`/api/attendee/events/${encodeURIComponent(eventId)}/photos`, { method: "POST", body });
      form.reset();
      setChildrenShown("");
      onDirtyChange(false);
      setNotice({ tone: "success", text: savedMessage("Sent for review.") });
      router.refresh();
      onShared?.();
    } catch (caught) {
      setNotice({ tone: "error", text: notSavedMessage(caught instanceof Error ? caught.message : "That did not work. Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.form} onChange={() => onDirtyChange(true)} onSubmit={(event) => void upload(event)}>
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
      {notice && <FormMessage message={notice.text} tone={notice.tone} />}
    </form>
  );
}
