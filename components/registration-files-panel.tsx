"use client";

import { useEffect, useState } from "react";
import { Paperclip } from "lucide-react";
import { useConfirm } from "@/components/use-confirm";
import styles from "@/components/registration-files-panel.module.css";

type StaffFile = { id: string; fieldLabel: string; personName: string | null; fileName: string; byteSize: number; retentionYear: number; held: boolean };
type Listing = { files: StaffFile[]; canHold: boolean };

function sizeLabel(bytes: number) {
  return bytes >= 1024 * 1024 ? `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The files uploaded on a registration (#151). The server lists only those this person's role may open; each download
 * asks for a fresh short-lived link. Nothing is shown when there are none.
 */
export function RegistrationFilesPanel({ eventId, registrationId }: { eventId: string; registrationId: string }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();
  const base = `/api/events/${encodeURIComponent(eventId)}/form-uploads`;

  useEffect(() => {
    let live = true;
    fetch(`${base}?registrationId=${encodeURIComponent(registrationId)}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("not ok");
        return await response.json() as Listing;
      })
      .then((data) => { if (live) setListing(data); })
      .catch(() => { if (live) setError("Uploaded files could not be loaded."); });
    return () => { live = false; };
  }, [base, registrationId]);

  async function act(id: string, run: () => Promise<void>) {
    // The buttons stay focusable while working (aria-disabled), so a second press is ignored here.
    if (busy !== null) return;
    setBusy(id);
    setError("");
    try {
      await run();
    } catch (failure) {
      setError(failure instanceof TypeError ? "Check your connection and try again." : (failure as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function ok(response: Response) {
    const body = await response.json().catch(() => ({})) as { message?: string; url?: string; held?: boolean };
    if (!response.ok) throw new Error(body.message ?? "That didn't work. Try again in a moment.");
    return body;
  }

  const open = (file: StaffFile) => act(file.id, async () => {
    const { url } = await ok(await fetch(`${base}/${encodeURIComponent(file.id)}/access`, { method: "POST" }));
    // The file is always sent as a download, so the page stays where it is.
    if (url) window.location.assign(url);
  });

  /** The file, its question and whose it is: two people's files often share a name (#2361). */
  const described = (file: StaffFile) => `${file.fileName}, ${file.fieldLabel}${file.personName ? ` for ${file.personName}` : ""}`;

  const hold = async (file: StaffFile) => {
    if (file.held && !(await confirm({ title: "Release the retention hold?", body: `${described(file)}: this file can then be removed, and is deleted once its retention year has passed.`, confirmLabel: "Release hold" }))) return;
    await act(file.id, async () => {
      const { held } = await ok(await fetch(`${base}/${encodeURIComponent(file.id)}/hold`, { method: file.held ? "DELETE" : "PUT" }));
      setListing((current) => current && { ...current, files: current.files.map((entry) => entry.id === file.id ? { ...entry, held: Boolean(held) } : entry) });
    });
  };

  if (!listing || listing.files.length === 0) return error ? <p className="quiet-copy" role="status">{error}</p> : null;
  return (
    <section className="registration-related-panel" aria-labelledby={`registration-files-${registrationId}`} data-testid="registration-files">
      <header>
        <span><Paperclip aria-hidden="true" size={17} /></span>
        <div><p className="eyebrow">Staff-only</p><h3 id={`registration-files-${registrationId}`}>Uploaded files</h3></div>
        <strong>{listing.files.length}</strong>
      </header>
      <div className="registration-related-list">
        <p className={styles.note}>These files have not been scanned for viruses. Open only files you expect.</p>
        {listing.files.map((file) => (
          <article key={file.id} className={styles.file}>
            <p><strong>{file.fieldLabel}</strong>{file.personName && <> · For <span translate="no">{file.personName}</span></>}</p>
            <p><span translate="no">{file.fileName}</span> · {sizeLabel(file.byteSize)} · {file.held ? "On a retention hold" : `Kept through ${file.retentionYear}`}</p>
            <div className={styles.actions}>
              <button type="button" className="secondary-button" aria-disabled={busy !== null} onClick={() => open(file)} aria-label={`Download ${described(file)}`}>Download</button>
              {listing.canHold && <button type="button" className="secondary-button" aria-disabled={busy !== null} onClick={() => hold(file)} aria-label={`${file.held ? "Release the hold on" : "Place a hold on"} ${described(file)}`}>{file.held ? "Release hold" : "Place hold"}</button>}
            </div>
          </article>
        ))}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
      {confirmDialog}
    </section>
  );
}
