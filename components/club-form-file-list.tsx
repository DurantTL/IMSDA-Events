"use client";

import { useState } from "react";
import { fileSize, type SavedClubFormFile } from "@/components/club-form-file-question";
import styles from "@/components/club-form-files.module.css";

/**
 * A form's files (#2361) for the club's director or deputy, or a system administrator. Download asks for a link that
 * lasts a minute. `fileBase` is the API address for this viewer.
 */
export function ClubFormFileList({ files, fileBase }: { files: SavedClubFormFile[]; fileBase?: string }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");

  async function download(id: string) {
    setBusy(id);
    setError("");
    try {
      const response = await fetch(`${fileBase}/${encodeURIComponent(id)}`, { method: "POST" });
      const body = await response.json().catch(() => ({})) as { url?: string; message?: string };
      if (!response.ok || !body.url) setError(body.message ?? "The file could not be opened.");
      else window.location.assign(body.url);
    } catch {
      setError("The file could not be opened. Check your connection and try again.");
    } finally {
      setBusy("");
    }
  }

  return (
    <>
      <ul className={styles.list}>
        {files.map((file) => (
          <li key={file.id}>
            <span className={styles.name} translate="no">{file.fileName} ({fileSize(file.byteSize)})</span>
            {fileBase && <button aria-label={`Download ${file.fileName}`} className="text-button" disabled={busy !== ""} onClick={() => void download(file.id)} type="button">Download</button>}
          </li>
        ))}
      </ul>
      {error && <p className="inline-notice error" role="alert">{error}</p>}
    </>
  );
}
