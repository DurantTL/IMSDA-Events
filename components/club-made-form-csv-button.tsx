"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { fileNameFromDisposition } from "@/components/export-link";
import styles from "./club-made-form.module.css";

/** The CSV download of one club-made form's answers (#2099). A POST, because every download is logged. */
export function MadeFormCsvButton({ url }: { url: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function download() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch(url, { method: "POST" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(result.message ?? "The download could not be made.");
      }
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = fileNameFromDisposition(response.headers.get("Content-Disposition")) ?? "club-made-form-answers.csv";
      document.body.append(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(href);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The download could not be made.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button className="secondary-button" disabled={busy} onClick={() => void download()} type="button">
        <Download aria-hidden="true" size={15} /> {busy ? "Preparing download…" : "Download CSV"}
      </button>
      {error ? <small className={`club-report-problem ${styles.csvStatus}`} role="alert">{error}</small> : null}
    </>
  );
}
