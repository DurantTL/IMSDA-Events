"use client";

import { useState } from "react";
import { ListPager } from "@/components/list-pager";
import { paginate } from "@/lib/pagination";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmptyState } from "@/components/empty-state";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { eventPhotoChildrenLabels, eventPhotoTakedownLabels } from "@/modules/event-photos/domain";
import type { StaffEventPhoto, StaffEventPhotoQueue } from "@/modules/event-photos/repository";
import styles from "@/components/event-photo-moderation.module.css";

/** The event photo part of the staff moderation area (#314): takedown requests, re-checks and new photos. */
const PHOTOS_PER_PAGE = 24;

export function EventPhotoModeration({ queue, archived = false }: {
  queue: StaffEventPhotoQueue;
  /** The event is archived (#159): photos can be taken down or rejected, not approved or kept against a request. */
  archived?: boolean;
}) {
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [removing, setRemoving] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const base = `/api/events/${encodeURIComponent(queue.eventId)}/photos`;

  async function act(body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(base, {
        method: "PATCH",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "The photo change failed.");
      window.location.reload();
    } catch (caught) {
      setRemoving(null);
      setRejecting(null);
      setError(caught instanceof Error ? caught.message : "The photo change failed.");
      setBusy(false);
    }
  }

  function card(photo: StaffEventPhoto, kind: "takedown" | "recheck" | "pending" | "approved") {
    const showsChildren = photo.childrenShown !== "NONE";
    const needsDecision = !archived
      && (kind === "pending" || kind === "recheck" || (kind === "takedown" && (photo.status === "PENDING" || photo.needsRecheck)));
    const src = `${base}/${encodeURIComponent(photo.id)}/file`;
    return (
      <li className={styles.card} key={`${kind}:${photo.id}`}>
        <a href={`${src}?size=full`} rel="noopener noreferrer" target="_blank">
          {/* Private, authorized files: the image optimizer must not copy them. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img alt={photo.caption || `Event photo from ${photo.uploaderName}`} loading="lazy" src={`${src}?size=thumb`} />
        </a>
        {photo.caption && <p>{photo.caption}</p>}
        <p><strong>{photo.uploaderName}</strong> {photo.uploaderEmail}</p>
        <p>{formatInConferenceTime(photo.createdAt, { dateStyle: "medium", timeStyle: "short" })}. Uploader says: {eventPhotoChildrenLabels[photo.childrenShown]}.</p>
        {photo.takedowns.map((takedown) => (
          <div className={styles.card} key={takedown.id}>
            <p><strong>Removal request: {eventPhotoTakedownLabels[takedown.reason]}</strong></p>
            <p>From {takedown.reporterName} {takedown.reporterEmail}</p>
            {takedown.detail && <p>{takedown.detail}</p>}
            {!archived && (
              <div className={styles.actions}>
                <button className="secondary-button" disabled={busy} onClick={() => void act({ action: "DISMISS_TAKEDOWN", takedownId: takedown.id })} type="button">
                  Keep photo, close request
                </button>
              </div>
            )}
          </div>
        ))}
        {needsDecision && showsChildren && (
          <label className={styles.confirm}>
            <input
              checked={confirmed[photo.id] ?? false}
              onChange={(event) => setConfirmed((current) => ({ ...current, [photo.id]: event.target.checked }))}
              type="checkbox"
            />
            <span>Every child shown has permission.</span>
          </label>
        )}
        <div className={styles.actions}>
          {needsDecision && (
            <button
              className="primary-button"
              disabled={busy || (showsChildren && !confirmed[photo.id])}
              onClick={() => void act({ action: "APPROVE", photoId: photo.id, childrenConfirmed: confirmed[photo.id] ?? false, withdrawalsSeen: queue.withdrawalsSeen })}
              type="button"
            >
              Approve
            </button>
          )}
          {kind === "pending" && (
            <button className="secondary-button" disabled={busy} onClick={() => setRejecting(photo.id)} type="button">
              Do not approve
            </button>
          )}
          {kind !== "pending" && (
            <button className="secondary-button" disabled={busy} onClick={() => setRemoving(photo.id)} type="button">Remove photo</button>
          )}
        </div>
      </li>
    );
  }

  const groups = [
    { kind: "takedown" as const, title: "Removal requests (hidden until you decide)", photos: queue.takedowns },
    { kind: "recheck" as const, title: "Check permission again (hidden)", photos: queue.recheck },
    { kind: "pending" as const, title: `Waiting for review (${queue.pendingCount})`, photos: queue.pending },
    { kind: "approved" as const, title: "Shared now (newest first)", photos: queue.approved },
  ].filter((group) => group.photos.length > 0);
  const approvedPage = paginate(queue.approved, page, PHOTOS_PER_PAGE);

  return (
    <section aria-labelledby="event_photos_title" className={`panel ${styles.queue}`} id="event-photos">
      <div className="section-heading">
        <div>
          <h2 id="event_photos_title">Event photos</h2>
          <p>
            Only people registered for this event see approved photos. If a child is shown and you are not sure every child
            has permission, do not approve it. Do not approve a photo that shows a child when the uploader says none are shown.
          </p>
          {archived && <p>This event is archived, so photos can be removed or not approved, but not approved or kept against a removal request.</p>}
        </div>
      </div>
      <details className={styles.children}>
        <summary>Children whose parent said yes ({queue.permittedChildren.length})</summary>
        {queue.permittedChildren.length === 0
          ? <p>No parent has said yes for this event.</p>
          : <ul>{queue.permittedChildren.map((name, index) => <li key={`${name}_${index}`} translate="no">{name}</li>)}</ul>}
      </details>
      {error && <p className="inline-notice error" role="alert">{error}</p>}
      {groups.length === 0 ? (
        <EmptyState hint="Photos attendees share will wait here for review." title="No event photos yet">No one has shared a photo for this event.</EmptyState>
      ) : groups.map((group) => (
        <div className={styles.group} key={group.kind}>
          <h3>{group.title}</h3>
          <ul className={styles.grid}>
            {(group.kind === "approved" ? approvedPage.items : group.photos).map((photo) => card(photo, group.kind))}
          </ul>
          {group.kind === "approved" && (
            <ListPager label="Shared photo pages" noun="photos" nounOne="photo" onPage={setPage} slice={approvedPage} />
          )}
        </div>
      ))}
      <ConfirmDialog
        busy={busy}
        busyLabel="Removing…"
        confirmLabel="Remove photo"
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => void act({ action: "REMOVE", photoId: removing })}
        open={removing !== null}
        title="Remove this photo?"
      >
        <p>The photo and its files are deleted. This cannot be undone.</p>
      </ConfirmDialog>
      <ConfirmDialog
        busy={busy}
        busyLabel="Saving…"
        confirmLabel="Do not approve"
        destructive
        onCancel={() => setRejecting(null)}
        onConfirm={() => void act({ action: "REJECT", photoId: rejecting })}
        open={rejecting !== null}
        title="Do not approve this photo?"
      >
        <p>Its files are deleted and the uploader sees that it was not approved. This cannot be undone.</p>
      </ConfirmDialog>
    </section>
  );
}
