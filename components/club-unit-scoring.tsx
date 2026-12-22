"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormErrorSummary, summaryMessage, useFormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, notSavedMessage, restoreFocusAfterSave, savedMessage } from "@/components/form-message";
import { SubmitButton } from "@/components/submit-button";
import { cardCell } from "@/components/table-card-labels";
import { guardedNavigate } from "@/components/unsaved-changes-registry";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { countLabel } from "@/lib/pluralize";
import {
  SCORING_ITEM_NAME_MAX,
  SCORING_ITEM_POINTS_MAX,
  SCORING_SUGGESTIONS,
  normalizeScoringItemName,
  scoreKey,
  scoringItemNameTaken,
} from "@/modules/club-unit-scoring/domain";
import type { ClubScoringItemView, ClubUnitScoringPage } from "@/modules/club-unit-scoring/repository";
import styles from "./club-unit-scoring.module.css";

/**
 * The unit scoring page (#494): what units are scored on, one meeting's grid of points per unit, and the rankings. Scores are
 * numbers only. The routes check the role and the feature again and record every change.
 */

async function request(url: string, init: RequestInit) {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json" } });
  const result = await response.json().catch(() => ({})) as { message?: string };
  if (!response.ok) throw new Error(result.message ?? "That could not be saved.");
}

/** A whole number from `min` to `max`, or null. */
function parseWhole(value: string, min: number, max: number): number | null {
  return /^\d{1,3}$/.test(value.trim()) && Number(value) >= min && Number(value) <= max ? Number(value) : null;
}

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });

function ItemForm({ idBase, initial, existing, submitLabel, submittingLabel, onSubmit, resetOnSave }: {
  idBase: string;
  initial: { name: string; points: string };
  existing: ReadonlyArray<{ name: string }>;
  submitLabel: string;
  submittingLabel: string;
  onSubmit: (body: { name: string; points: number }) => Promise<void>;
  resetOnSave: boolean;
}) {
  const [name, setName] = useState(initial.name);
  const [points, setPoints] = useState(initial.points);
  const [nameError, setNameError] = useState("");
  const [pointsError, setPointsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [baseline, setBaseline] = useState(initial);
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  useUnsavedChangesGuard(name !== baseline.name || points !== baseline.points, "You have unsaved changes to the scoring list. Leave this page and discard them?");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    setNameError("");
    setPointsError("");
    clearSummary();
    const found: { targetId: string; message: string }[] = [];
    const cleaned = normalizeScoringItemName(name);
    const value = parseWhole(points, 1, SCORING_ITEM_POINTS_MAX);
    if (!cleaned) {
      setNameError("Enter a name.");
      found.push({ targetId: `${idBase}-name`, message: summaryMessage("Name", "Enter a name.") });
    } else if (scoringItemNameTaken(cleaned, existing)) {
      setNameError("Another item already has that name.");
      found.push({ targetId: `${idBase}-name`, message: summaryMessage("Name", "Another item already has that name.") });
    }
    if (value === null) {
      const message = `Enter a whole number from 1 to ${SCORING_ITEM_POINTS_MAX}.`;
      setPointsError(message);
      found.push({ targetId: `${idBase}-points`, message: summaryMessage("Most points per meeting", message) });
    }
    if (found.length > 0 || value === null) {
      showSummary(found);
      return;
    }
    setBusy(true);
    try {
      await onSubmit({ name: cleaned, points: value });
      setSaved(savedMessage());
      if (resetOnSave) { setName(""); setPoints("5"); setBaseline({ name: "", points: "5" }); }
      else setBaseline({ name, points });
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
      restoreFocusAfterSave(`${idBase}-save`);
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
      <div className={styles.row}>
        <div className={`${styles.field} ${styles.grow}`}>
          <label htmlFor={`${idBase}-name`}>Name</label>
          <input id={`${idBase}-name`} {...fieldErrorProps(`${idBase}-name-error`, nameError)} maxLength={SCORING_ITEM_NAME_MAX} onChange={(event) => { setName(event.target.value); setNameError(""); clearSummaryField(`${idBase}-name`); }} value={name} />
          <FieldError id={`${idBase}-name-error`}>{nameError}</FieldError>
        </div>
        <div className={`${styles.field} ${styles.points}`}>
          <label htmlFor={`${idBase}-points`}>Most points per meeting</label>
          <input id={`${idBase}-points`} {...fieldErrorProps(`${idBase}-points-error`, pointsError)} inputMode="numeric" onChange={(event) => { setPoints(event.target.value); setPointsError(""); clearSummaryField(`${idBase}-points`); }} value={points} />
          <FieldError id={`${idBase}-points-error`}>{pointsError}</FieldError>
        </div>
      </div>
      <div><SubmitButton id={`${idBase}-save`} icon={resetOnSave ? <Plus aria-hidden="true" size={16} /> : undefined} label={submitLabel} submitting={busy} submittingLabel={submittingLabel} /></div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
    </form>
  );
}

function ItemCard({ base, item, others, onDeleted, onChange }: { base: string; item: ClubScoringItemView; others: ReadonlyArray<{ name: string }>; onDeleted: (name: string) => void; onChange: () => void }) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    setBusy(true);
    setError("");
    try {
      onChange();
      await request(`${base}/items/${encodeURIComponent(item.id)}`, { method: "DELETE" });
      setConfirming(false);
      onDeleted(item.name);
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be deleted."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className={styles.card}>
      <h4 className={styles.cardTitle}>{item.name}</h4>
      <p className={styles.meta}>{`Up to ${countLabel(item.points, "point")} per meeting`}</p>
      <details className={`${styles.details} ${styles.noPrint}`}>
        <summary>{`Change ${item.name}`}</summary>
        <ItemForm
          existing={others}
          idBase={`item-${item.id}`}
          initial={{ name: item.name, points: String(item.points) }}
          onSubmit={async (body) => { onChange(); await request(`${base}/items/${encodeURIComponent(item.id)}`, { method: "PATCH", body: JSON.stringify(body) }); router.refresh(); }}
          resetOnSave={false}
          submitLabel="Save item"
          submittingLabel="Saving…"
        />
      </details>
      <div className={`${styles.actions} ${styles.noPrint}`}>
        <button className="secondary-button" disabled={busy} onClick={() => { setError(""); setConfirming(true); }} type="button">
          <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` ${item.name}`}</span>
        </button>
      </div>
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete item"
        destructive
        error={error}
        onCancel={() => setConfirming(false)}
        onConfirm={() => void remove()}
        open={confirming}
        title={`Delete ${item.name}?`}
      >
        <p>This deletes the item and every score given for it, in every meeting, and the rankings change to match. The change is recorded.</p>
      </ConfirmDialog>
    </li>
  );
}

function ScoreGrid({ base, page, meetingId }: { base: string; page: ClubUnitScoringPage; meetingId: string }) {
  const router = useRouter();
  const fresh = Object.fromEntries(page.units.flatMap((unit) => page.items.map((item) => [scoreKey(unit.id, item.id), String(page.scores[scoreKey(unit.id, item.id)] ?? "")])));
  const [values, setValues] = useState<Record<string, string>>(fresh);
  const [baseline, setBaseline] = useState<Record<string, string>>(fresh);
  // A refresh (after adding or deleting an item, or saving) hands this grid new scores without remounting it, so typed scores and the
  // message stay: a cell the person has not touched takes the new value, a cell they changed keeps what they typed. The grid is the
  // same for the whole meeting, so a different meeting is a different grid (keyed by meeting id).
  const freshSignature = JSON.stringify(fresh);
  const [signatureFrom, setSignatureFrom] = useState(freshSignature);
  if (signatureFrom !== freshSignature) {
    setSignatureFrom(freshSignature);
    setValues((current) => Object.fromEntries(Object.keys(fresh).map((key) => [key, (current[key] ?? "") !== (baseline[key] ?? "") ? current[key]! : fresh[key]!])));
    setBaseline(fresh);
  }
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const { ref: summaryRef, items: summaryItems, show: showSummary, clear: clearSummary, clearField: clearSummaryField } = useFormErrorSummary();
  const dirty = Object.keys(values).some((key) => values[key] !== baseline[key]);
  useUnsavedChangesGuard(dirty, "You have unsaved scores for this meeting. Leave this page and discard them?");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setSaved("");
    clearSummary();
    const next: Record<string, string> = {};
    const found: { targetId: string; message: string }[] = [];
    const scores: Array<{ unitId: string; itemId: string; points: number | null }> = [];
    // Only the cells this person changed are sent, so a page left open cannot erase scores someone else entered since.
    for (const unit of page.units) {
      for (const item of page.items) {
        const key = scoreKey(unit.id, item.id);
        const raw = (values[key] ?? "").trim();
        if (raw === (baseline[key] ?? "").trim()) continue;
        if (raw === "") { scores.push({ unitId: unit.id, itemId: item.id, points: null }); continue; }
        const points = parseWhole(raw, 0, item.points);
        if (points === null) {
          const message = `Enter a whole number from 0 to ${item.points}, or leave it blank.`;
          next[key] = message;
          found.push({ targetId: `score-${key}`, message: summaryMessage(`${unit.name}, ${item.name}`, message) });
        } else scores.push({ unitId: unit.id, itemId: item.id, points });
      }
    }
    setErrors(next);
    if (found.length > 0) { showSummary(found); return; }
    if (scores.length === 0) { setSaved("No changes to save."); return; }
    const submitted = values;
    setBusy(true);
    try {
      await request(`${base}/meetings/${encodeURIComponent(meetingId)}`, { method: "PUT", body: JSON.stringify({ scores }) });
      // Only the cells that were sent are now saved; a box edited while the save ran stays unsaved.
      setBaseline((current) => ({ ...current, ...Object.fromEntries(scores.map((entry) => { const key = scoreKey(entry.unitId, entry.itemId); return [key, submitted[key] ?? ""]; })) }));
      setSaved(savedMessage());
      router.refresh();
    } catch (caught) {
      setError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setBusy(false);
      restoreFocusAfterSave("score-save-button");
    }
  }

  return (
    <form className={styles.form} noValidate onSubmit={(event) => void submit(event)}>
      {summaryItems.length > 0 ? <FormErrorSummary items={summaryItems} ref={summaryRef} /> : null}
      {page.units.map((unit) => (
        <fieldset className={styles.unitGroup} key={unit.id}>
          <legend>{unit.name}</legend>
          <div className={styles.cells}>
            {page.items.map((item) => {
              const key = scoreKey(unit.id, item.id);
              const id = `score-${key}`;
              return (
                <div className={styles.field} key={item.id}>
                  <label htmlFor={id}>{`${item.name} (0 to ${item.points})`}</label>
                  <input
                    id={id}
                    {...fieldErrorProps(`${id}-error`, errors[key])}
                    inputMode="numeric"
                    onChange={(event) => { setValues((current) => ({ ...current, [key]: event.target.value })); setSaved(""); setErrors((current) => ({ ...current, [key]: "" })); clearSummaryField(id); }}
                    value={values[key] ?? ""}
                  />
                  <FieldError id={`${id}-error`}>{errors[key]}</FieldError>
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
      <div><SubmitButton id="score-save-button" icon={<Save aria-hidden="true" size={16} />} label="Save scores" submitting={busy} submittingLabel="Saving…" /></div>
      <FormMessage alwaysMounted message={error || saved} tone={error ? "error" : "success"} />
    </form>
  );
}

function MeetingPicker({ page, base }: { page: ClubUnitScoringPage; base: string }) {
  const router = useRouter();
  return (
    <div className={`${styles.field} ${styles.noPrint}`}>
      <label htmlFor="scoring-meeting">Meeting</label>
      <select id="scoring-meeting" onChange={(event) => { const target = `${base}/unit-scoring?meeting=${encodeURIComponent(event.target.value)}`; void guardedNavigate(() => router.push(target, { scroll: false })); }} value={page.selectedMeetingId ?? ""}>
        {page.meetings.map((meeting) => <option key={meeting.id} value={meeting.id}>{`${dayLabel(meeting.meetingDate)}${meeting.scored ? " (scored)" : ""}`}</option>)}
      </select>
    </div>
  );
}

/** Units is its own optional feature: its page is "not found" while it is off, so then the link goes to the switch. */
function UnitsLink({ clubBase, unitsOn }: { clubBase: string; unitsOn: boolean }) {
  return unitsOn
    ? <Link href={`${clubBase}/units`}>Set up units</Link>
    : <Link href={`${clubBase}/club-info#club-optional-features`}>Turn on Units in Club settings and set up units</Link>;
}

export function ClubUnitScoring({ organizationId, page }: { organizationId: string; page: ClubUnitScoringPage }) {
  const router = useRouter();
  const clubBase = `/account/clubs/${encodeURIComponent(organizationId)}`;
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/unit-scoring`;
  const missing = SCORING_SUGGESTIONS.filter((suggestion) => !scoringItemNameTaken(suggestion.name, page.items));
  const [suggesting, setSuggesting] = useState("");
  const [suggestError, setSuggestError] = useState("");
  const [notice, setNotice] = useState("");
  const noticeRef = useRef<HTMLDivElement>(null);
  /** The control that had focus (a suggestion button, a deleted item's button) may be gone after the refresh: the message takes focus. */
  function announce(message: string) {
    setNotice(message);
    window.setTimeout(() => noticeRef.current?.focus(), 50);
  }
  async function addSuggestion(suggestion: { name: string; points: number }) {
    setSuggesting(suggestion.name);
    setSuggestError("");
    setNotice("");
    try {
      await request(`${base}/items`, { method: "POST", body: JSON.stringify(suggestion) });
      router.refresh();
      announce(`Added ${suggestion.name}.`);
    } catch (caught) {
      setSuggestError(notSavedMessage(caught instanceof Error ? caught.message : "That could not be saved."));
    } finally {
      setSuggesting("");
    }
  }
  const canScore = page.items.length > 0 && page.units.length > 0 && page.selectedMeetingId !== null;
  return (
    <>
      <section aria-labelledby="scoring-rankings-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="scoring-rankings-heading">{`Unit rankings, ${page.clubYear}`}</h3>
        <p className={styles.meta}>{`Totals count only meetings in the ${page.clubYear} club year. A new club year starts fresh in September.`}</p>
        {page.units.length === 0 ? (
          <p className="inline-notice">
            {"No units for this club year yet. "}
            <UnitsLink clubBase={clubBase} unitsOn={page.unitsOn} />
            {" first."}
          </p>
        ) : (
          <div className="report-table-wrap">
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">{`Unit totals for ${page.clubYear}, highest first`}</caption>
              <thead role="rowgroup">
                <tr role="row"><th role="columnheader" scope="col">Unit</th><th role="columnheader" scope="col">Rank</th><th role="columnheader" scope="col">Points</th><th role="columnheader" scope="col">Meetings scored</th></tr>
              </thead>
              <tbody role="rowgroup">
                {page.rankings.map((row) => (
                  <tr key={row.unitId} role="row">
                    <th role="rowheader" scope="row">{row.name}</th>
                    <td {...cardCell("Rank")}>{row.rank}</td>
                    <td {...cardCell("Points")}>{row.total}</td>
                    <td {...cardCell("Meetings scored")}>{row.meetings}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="scoring-meeting-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="scoring-meeting-heading">Score a meeting</h3>
        {page.meetings.length === 0 ? (
          <p className="inline-notice">
            {"No meetings recorded this club year yet. "}
            <Link href={`${clubBase}/records`}>Add a meeting in Monthly Records</Link>
            {" first, then score it here."}
          </p>
        ) : page.items.length === 0 ? <p className="inline-notice">Add what your units are scored on below, then enter scores here.</p>
          : page.units.length === 0 ? <p className="inline-notice"><UnitsLink clubBase={clubBase} unitsOn={page.unitsOn} />{" first, then enter scores here."}</p>
            : (
              <>
                <MeetingPicker base={clubBase} page={page} />
                <p className={styles.meta}>{`A unit can earn up to ${countLabel(page.maxPerMeeting, "point")} at one meeting. Leave a box blank for no score. Only the boxes you change are saved.`}</p>
                {canScore && page.selectedMeetingId ? <ScoreGrid base={base} key={page.selectedMeetingId} meetingId={page.selectedMeetingId} page={page} /> : null}
              </>
            )}
      </section>

      <section aria-labelledby="scoring-items-heading" className={`${styles.section} ${styles.noPrint}`}>
        <h3 className={styles.sectionTitle} id="scoring-items-heading">{`What units are scored on (${page.items.length})`}</h3>
        <div ref={noticeRef} tabIndex={-1}>
          <FormMessage alwaysMounted message={notice} tone="success" />
        </div>
        {missing.length > 0 && (
          <div>
            <p className={styles.meta}>Suggestions, if you want them:</p>
            <div className={styles.actions}>
              {missing.map((suggestion) => (
                <button className="secondary-button" disabled={suggesting !== ""} key={suggestion.name} onClick={() => void addSuggestion(suggestion)} type="button">
                  <Plus aria-hidden="true" size={16} /> {suggesting === suggestion.name ? "Adding…" : `Add ${suggestion.name} (${suggestion.points})`}
                </button>
              ))}
            </div>
            <FormMessage alwaysMounted message={suggestError} tone="error" />
          </div>
        )}
        {page.items.length === 0
          ? <p className="inline-notice">Nothing yet. Add a suggestion above or your own below.</p>
          : <ul className={styles.list}>{page.items.map((item) => <ItemCard base={base} item={item} key={item.id} onChange={() => setNotice("")} onDeleted={(name) => announce(`Deleted ${name}.`)} others={page.items.filter((other) => other.id !== item.id)} />)}</ul>}
        <h4 className={styles.cardTitle}>Add your own</h4>
        <ItemForm
          existing={page.items}
          idBase="scoring-new"
          initial={{ name: "", points: "5" }}
          onSubmit={async (body) => { setNotice(""); await request(`${base}/items`, { method: "POST", body: JSON.stringify(body) }); router.refresh(); }}
          resetOnSave
          submitLabel="Add item"
          submittingLabel="Adding…"
        />
      </section>
    </>
  );
}
