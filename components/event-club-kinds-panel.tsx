"use client";

import { useState } from "react";
import { CheckCircle2, UsersRound } from "lucide-react";
import { savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { CLUB_KINDS, type ClubKindValue } from "@/modules/organizations/club-kind";

const choices = [
  { value: "BOTH", label: "Pathfinder and Adventurer clubs" },
  { value: "PATHFINDER", label: "Pathfinder clubs only" },
  { value: "ADVENTURER", label: "Adventurer clubs only" },
] as const;

type Choice = (typeof choices)[number]["value"];

/** "Which clubs can register" (#1517), for event administrators, saved on its own like the other club event options. */
export function EventClubKindsPanel({ eventId, initialClubKinds }: { eventId: string; initialClubKinds: readonly ClubKindValue[] }) {
  const [saved, setSaved] = useState<Choice>(initialClubKinds.length === 1 ? initialClubKinds[0]! : "BOTH");
  const [choice, setChoice] = useState<Choice>(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useUnsavedChangesGuard(choice !== saved);

  async function save() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/events/${encodeURIComponent(eventId)}/club-kinds`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clubKinds: choice === "BOTH" ? CLUB_KINDS : [choice] }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) {
        setError(result.message ?? "The setting couldn't be saved.");
        return;
      }
      setSaved(choice);
      setNotice(savedMessage());
    } catch {
      setError("We couldn't reach the server. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" aria-labelledby="club-kinds-heading" id="club-kinds">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Club registration</p>
          <h3 id="club-kinds-heading"><UsersRound aria-hidden="true" size={18} /> Which clubs can register</h3>
          <p>Clubs of the other kind are not offered this event. A club that already registered can still view and change its registration. The public group form is not limited by this setting.</p>
        </div>
      </div>
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {notice && <div className="inline-notice" role="status"><CheckCircle2 aria-hidden="true" size={14} /> {notice}</div>}
      <div className="form-stack">
        <label>
          Which clubs can register
          <select disabled={busy} name="clubKinds" onChange={(event) => { setChoice(event.currentTarget.value as Choice); setNotice(""); }} value={choice}>
            {choices.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <div>
          <button className="secondary-button" disabled={busy || choice === saved} onClick={() => void save()} type="button">{busy ? "Saving…" : "Save which clubs"}</button>
        </div>
      </div>
    </section>
  );
}
