"use client";

import { useState } from "react";
import { Camera } from "lucide-react";
import { submitJson } from "@/lib/submit-json";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import styles from "./club-member-photos-switch.module.css";

export type ClubMemberPhotosSwitchState = { enabled: boolean; setAt: string | null };

/**
 * The conference-wide switch for photos a club director adds for adult members with no account (#1640). Off by default and
 * kept off until the consent wording is approved. Saves at once; the server audits each change.
 */
export function ClubMemberPhotosSwitch({ initial, consentIsPlaceholder }: { initial: ClubMemberPhotosSwitchState; consentIsPlaceholder: boolean }) {
  const [state, setState] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function change(enabled: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await submitJson("/api/admin/platform-settings/club-member-photos", { enabled }, { method: "PATCH", init: { cache: "no-store" } });
      const body = response.body as { enabled?: boolean; setAt?: string; message?: string } | null;
      if (!response.ok || typeof body?.enabled !== "boolean") throw new Error(body?.message ?? "The switch could not be changed.");
      setState({ enabled: body.enabled, setAt: body.setAt ?? null });
      setNotice(body.enabled ? "Director-added member photos are on." : "Director-added member photos are off.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The switch could not be changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="club-member-photos-switch-heading">
      <div className="section-heading">
        <div>
          <p className="eyebrow"><Camera aria-hidden="true" size={14} /> Club rosters</p>
          <h2 id="club-member-photos-switch-heading">Photos added by club directors</h2>
        </div>
      </div>
      <label className={styles.check}>
        <input checked={state.enabled} disabled={busy} onChange={(event) => void change(event.target.checked)} type="checkbox" />
        <span>Director-added photos are {state.enabled ? "on" : "off"}</span>
      </label>
      <p className={`field-help ${styles.help}`}>
        Off by default. When on, a club director or deputy can add a photo for an adult member or staff member who has no account. Never for children. It cannot be turned on until the consent wording is approved. Turning it off hides the photos directors added (they are kept, not deleted) and stops new ones.
      </p>
      {consentIsPlaceholder && (
        <p className={`field-help ${styles.help}`}>The consent wording is still a placeholder, so the switch cannot be turned on yet; trying will show why.</p>
      )}
      {state.setAt && <p className={`field-help ${styles.help}`}>Last changed {formatInConferenceTime(state.setAt, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}.</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="inline-notice" role="status">{notice}</p>}
    </section>
  );
}
