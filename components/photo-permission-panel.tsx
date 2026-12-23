"use client";

import { useEffect, useState, type FormEvent } from "react";
import { FormMessage, notSavedMessage, savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { changedPhotoAnswers } from "@/modules/event-photos/domain";
import { childPhotoPermissionText, photoTakedownByEmailText } from "@/modules/event-photos/wording";
import type { PhotoPermissionView } from "@/modules/event-photos/consent";
import styles from "@/components/photo-permission-panel.module.css";

/**
 * The optional parent question about event photos (#314), on the registration confirmation, the private registration
 * page and the attendee event page. It shows nothing unless the event has the module on and the registration has a
 * child (or someone whose age is not known). An unticked box means No.
 */
export function PhotoPermissionPanel({ endpoint }: { endpoint: string }) {
  const [view, setView] = useState<PhotoPermissionView | null>(null);
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  /** After a refusal, a box the person had left unticked stays unticked. */
  function show(next: PhotoPermissionView, kept: Record<string, boolean> = {}) {
    setView(next);
    setTicked(Object.fromEntries(next.children.map((child) => [child.attendeeId, kept[child.attendeeId] !== false && child.answer === true])));
  }

  useUnsavedChangesGuard(Boolean(view?.children.some((child) => (ticked[child.attendeeId] ?? false) !== (child.answer === true))));

  useEffect(() => {
    let current = true;
    fetch(endpoint, { cache: "no-store" })
      .then(async (response) => (response.ok ? (await response.json()) as PhotoPermissionView : null))
      .then((next) => { if (current && next?.children) show(next); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [endpoint]);

  if (!view?.enabled || view.children.length === 0) return null;

  // The event is archived (#159): only a recorded Yes can be changed, to take it back.
  const withdrawOnly = view.withdrawOnly;
  const canSave = !withdrawOnly || view.children.some((child) => child.answer === true);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !view) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ wordingVersion: view.wordingVersion, answers: changedPhotoAnswers(view.children, ticked) }),
      });
      const result = await response.json() as PhotoPermissionView & { message?: string };
      if (!response.ok) {
        // Part of the answers may have been saved, or be out of date: show the current ones before another try.
        if (response.status === 409 || response.status === 403 || response.status === 404) {
          const latest = await fetch(endpoint, { cache: "no-store" });
          if (latest.ok) show(await latest.json() as PhotoPermissionView, ticked);
        }
        throw new Error(result.message ?? "Please try again.");
      }
      show(result);
      setMessage({ tone: "success", text: savedMessage() });
    } catch (error) {
      setMessage({ tone: "error", text: notSavedMessage(error instanceof Error ? error.message : "Please try again.") });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="photo_permission_title" className="public-manage-card">
      <div className="public-manage-card-heading">
        <p className="public-registration-eyebrow">Optional</p>
        <h2 id="photo_permission_title">Event photos of your children</h2>
        <p>{withdrawOnly ? "A ticked box means Yes. This event is archived: you can untick a box to take back a Yes, but a new Yes can't be given." : "Leave a box unticked to answer No."}</p>
      </div>
      <form onSubmit={save}>
        <ul className={styles.list}>
          {view.children.map((child) => (
            <li key={child.attendeeId}>
              <label className={styles.choice}>
                <input
                  checked={ticked[child.attendeeId] ?? false}
                  disabled={withdrawOnly && child.answer !== true}
                  onChange={(event) => {
                    setTicked((current) => ({ ...current, [child.attendeeId]: event.target.checked }));
                    setMessage(null);
                  }}
                  type="checkbox"
                />
                <span>{childPhotoPermissionText(child.name)}</span>
              </label>
            </li>
          ))}
        </ul>
        {canSave && (
          <p className={styles.note}>
            <button className="secondary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save photo answers"}</button>
          </p>
        )}
        {message && <FormMessage message={message.text} tone={message.tone} />}
        <p className={styles.note}>{photoTakedownByEmailText(view.helpEmail)}</p>
      </form>
    </section>
  );
}
