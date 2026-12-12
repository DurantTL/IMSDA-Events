"use client";

import { useState } from "react";
import { fileNameFromDisposition } from "@/components/export-link";
import styles from "./club-roster-charts.module.css";

export type RosterReportColumnOption = { key: string; header: string };

/**
 * The roster report column chooser (#1704): tick the columns, download a CSV. The columns come in the file's own order.
 * Only columns the server offers are listed (no health, contact or full birth date column exists), and the server checks
 * the role, the feature and the columns again on every download.
 */
export function ClubRosterReport({ endpoint, options, defaultKeys }: { endpoint: string; options: RosterReportColumnOption[]; defaultKeys: string[] }) {
  const [chosen, setChosen] = useState<string[]>(defaultKeys);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function toggle(key: string) {
    setMessage("");
    setChosen((current) => (current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key]));
  }

  async function download() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ columns: chosen }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        throw new Error(result.message ?? "The report could not be built.");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = fileNameFromDisposition(response.headers.get("Content-Disposition")) ?? "roster-report.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setMessage("Downloaded the report.");
    } catch (caught) {
      setMessage(caught instanceof Error ? caught.message : "The report could not be built.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.report}>
      <fieldset className={styles.reportGroup}>
        <legend>Columns to include</legend>
        <ul className={styles.reportChoices}>
          {options.map((option) => (
            <li key={option.key}>
              <label className={styles.reportChoice}>
                <input checked={chosen.includes(option.key)} onChange={() => toggle(option.key)} type="checkbox" />
                {option.header}
              </label>
            </li>
          ))}
        </ul>
      </fieldset>
      <div>
        <button className="secondary-button" disabled={busy || chosen.length === 0} onClick={download} type="button">
          {busy ? "Preparing download…" : "Download CSV"}
        </button>
      </div>
      <p aria-live="polite" className={styles.empty} role="status">{chosen.length === 0 ? "Choose at least one column." : message}</p>
    </div>
  );
}
