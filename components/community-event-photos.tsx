"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Camera, ChevronDown, ImageIcon } from "lucide-react";
import { eventPhotoAltText, eventPhotoStateLabels } from "@/components/attendee-event-photos";
import { EventPhotoUploadForm, eventPhotoUploadIntro } from "@/components/event-photo-upload-form";
import { photoTakedownByEmailText } from "@/modules/event-photos/wording";
import type { AttendeeEventPhoto, OwnEventPhoto } from "@/modules/event-photos/repository";
import styles from "@/components/community-event-photos.module.css";

export type CommunityPhotos = {
  eventId: string;
  /** The event's photos page, where removal requests and deleting live. */
  href: string;
  helpEmail: string;
  canUpload: boolean;
  recent: Array<AttendeeEventPhoto | OwnEventPhoto>;
};

export function CommunitySharePhoto({ eventId, onDirtyChange, onShared }: {
  eventId: string;
  onDirtyChange: (dirty: boolean) => void;
  onShared: () => void;
}) {
  // If the form goes away, its chosen photo goes with it, so there is nothing left to warn about.
  const report = useRef(onDirtyChange);
  useEffect(() => { report.current = onDirtyChange; });
  useEffect(() => () => report.current(false), []);
  return (
    <details className={styles.share}>
      <summary><Camera size={18} aria-hidden="true" /> Share a photo<ChevronDown aria-hidden="true" className={styles.chevron} size={18} /></summary>
      <p className={styles.fine}>{eventPhotoUploadIntro} Once approved, it shows as a post under General.</p>
      <EventPhotoUploadForm eventId={eventId} onDirtyChange={onDirtyChange} onShared={onShared} shareToCommunity />
    </details>
  );
}

export function CommunityRecentPhotos({ photos }: { photos: CommunityPhotos }) {
  if (photos.recent.length === 0) return null;
  const fileUrl = (photoId: string, size: "thumb" | "full") =>
    `/api/attendee/events/${encodeURIComponent(photos.eventId)}/photos/${encodeURIComponent(photoId)}/file?size=${size}`;
  return (
    <section aria-labelledby="community_photos_title" className={styles.recent}>
      <div className={styles.heading}>
        <h2 id="community_photos_title"><ImageIcon size={16} aria-hidden="true" /> Recent photos</h2>
        <Link className={styles.all} href={photos.href}>See all photos</Link>
      </div>
      <ul className={styles.strip}>
        {photos.recent.map((photo) => (
          <li className={styles.photo} key={photo.id}>
            <a href={fileUrl(photo.id, "full")} rel="noopener noreferrer" target="_blank">
              {/* Private, authorized files: the image optimizer must not copy them. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img alt={eventPhotoAltText(photo)} loading="lazy" src={fileUrl(photo.id, "thumb")} />
            </a>
            {photo.caption && <p>{photo.caption}</p>}
            {"state" in photo
              ? <p><strong>{eventPhotoStateLabels[photo.state]}</strong></p>
              : <p>Shared by <span translate="no">{photo.uploaderName}</span></p>}
          </li>
        ))}
      </ul>
      <p className={styles.fine}>To delete your photo or ask for one to be removed, open all photos. {photoTakedownByEmailText(photos.helpEmail)}</p>
    </section>
  );
}
