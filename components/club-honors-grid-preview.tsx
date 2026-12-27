"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import styles from "@/components/club-honors-grid-preview.module.css";
import { HonorCombobox, type HonorComboboxOption } from "@/components/honor-combobox";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SubmitButton } from "@/components/submit-button";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { dateTimeInZone } from "@/lib/format-date-time";
import { formatPersonName } from "@/lib/person-name";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/domain";
import { anyClassLabel } from "@/modules/club-rosters/domain";
import { GRID_IMPORT_MAX_RECORDS } from "@/modules/honors/grid-import-schemas";
import { buildArchiveEntries, defaultMeaning, summarizeHonorsGrid, type GridPreview, type GridRosterMember, type MarkMeaning } from "@/modules/honors/grid-import-domain";
import type { HonorsGridImport, HonorsGridSaveResult } from "@/modules/honors/grid-import-repository";

type Result = { preview: GridPreview; members: GridRosterMember[] };

/** The choice for an unmatched name that sends it to the past-member archive. */
const ARCHIVE = "archive";

const MEANINGS: Array<{ value: MarkMeaning; label: string }> = [
  { value: "", label: "Don't save" },
  { value: "HAS", label: "Completed, patch in hand" },
  { value: "NEEDS", label: "Completed, patch still to order" },
  { value: "IN_PROGRESS", label: "In progress" },
];

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/**
 * Upload an honors grid, see how its names and honors match the roster and the
 * catalog, settle anything not matched exactly, say what each mark means, then
 * save. Nothing is saved until the director confirms.
 */
export function ClubHonorsGridPreview({ organizationId, honorOptions, imports, canUndo, canArchive }: {
  organizationId: string;
  honorOptions: HonorComboboxOption[];
  imports: HonorsGridImport[];
  canUndo: boolean;
  /** The club's own director or deputy, not staff acting as one. */
  canArchive: boolean;
}) {
  const router = useRouter();
  const [meaningChoices, setMeaningChoices] = useState<Record<string, MarkMeaning>>({});
  const [confirming, setConfirming] = useState(false);
  const [undoing, setUndoing] = useState<HonorsGridImport | null>(null);
  const [saving, setSaving] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [done, setDone] = useState("");
  const doneMessage = useRef<HTMLParagraphElement>(null);
  // The button that was pressed is gone after a save or an undo, so focus (and the screen) goes to what happened.
  useEffect(() => {
    if (done) doneMessage.current?.focus();
  }, [done]);
  const [result, setResult] = useState<Result | null>(null);
  const [personChoices, setPersonChoices] = useState<Record<string, string>>({});
  const [honorChoices, setHonorChoices] = useState<Record<string, string>>({});
  // Close matches the director has unticked, keyed "honor:…" or "person:…".
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const summaryHeading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const honorNames = useMemo(() => new Map(honorOptions.map((honor) => [honor.id, honor.name])), [honorOptions]);
  const members = useMemo(
    () => [...(result?.members ?? [])].sort((a, b) => a.lastName.localeCompare(b.lastName) || a.firstName.localeCompare(b.firstName)),
    [result],
  );
  const memberNames = useMemo(() => {
    // Two roster members with one name are told apart by class, then by number.
    const labels = members.map((member) => {
      const level = anyClassLabel(member.classLevel);
      return { id: member.memberId, label: level ? `${formatPersonName(member)} (${level})` : formatPersonName(member) };
    });
    const seen = new Map<string, number>();
    return new Map(labels.map(({ id, label }) => {
      const total = labels.filter((other) => other.label === label).length;
      const number = (seen.get(label) ?? 0) + 1;
      seen.set(label, number);
      return [id, total > 1 ? `${label}, roster entry ${number} of ${total}` : label];
    }));
  }, [members]);
  const meanings = useMemo(
    () => Object.fromEntries((result?.preview.codes ?? []).map(({ code, keyLabel }) => [code, meaningChoices[code] ?? defaultMeaning(keyLabel)])),
    [result, meaningChoices],
  );
  const summary = result
    ? summarizeHonorsGrid(result.preview, { people: personChoices, honors: honorChoices }, result.members, meanings)
    : null;
  // Matching names and honors is work worth a warning before leaving.
  useUnsavedChangesGuard(result !== null);
  const endpoint = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/honors/import`;
  // Past members the director has unticked; hidden rows start ticked.
  const [notArchived, setNotArchived] = useState<ReadonlySet<string>>(new Set());
  const [archiving, setArchiving] = useState(false);
  // What was last saved from the sheet on screen. A later change in choices brings its button back.
  const [savedRecords, setSavedRecords] = useState("");
  const [savedArchive, setSavedArchive] = useState("");
  const archiveEntries = result && canArchive
    ? buildArchiveEntries(
      [...result.preview.past.filter((person) => !notArchived.has(person.key)), ...result.preview.people.filter((person) => personChoices[person.key] === ARCHIVE)],
      result.preview,
      honorChoices,
      meanings,
    )
    : [];

  async function send(method: "POST" | "DELETE", body: unknown, failure: string) {
    setSaving(true);
    setDialogError("");
    // Cleared first, so the same message twice in a row still takes focus and is read out.
    setDone("");
    try {
      const response = await fetch(endpoint, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const answer = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(answer.message ?? failure);
      return answer;
    } catch (caught) {
      setDialogError(caught instanceof Error ? caught.message : failure);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    if (!summary) return;
    const answer = await send("POST", { records: summary.records }, "The honors could not be saved.") as HonorsGridSaveResult | null;
    if (!answer) return;
    setConfirming(false);
    setSavedRecords(JSON.stringify(summary.records));
    // With past members still to add, the checked sheet stays on screen.
    if (archiveEntries.length === 0 || archiveSaved) setResult(null);
    setDone([
      `Saved ${count(answer.added, "honor record", "honor records")}.`,
      answer.skipped ? `${answer.skipped} were already on file.` : "",
      answer.markedInHand ? `${count(answer.markedInHand, "patch was", "patches were")} taken off the order list as already in hand.` : "",
    ].filter(Boolean).join(" "));
    router.refresh();
  }

  async function undo() {
    if (!undoing) return;
    const answer = await send("DELETE", { batchId: undoing.batchId }, "That save could not be undone.") as { voided: number } | null;
    if (!answer) return;
    setUndoing(null);
    setDone(`Undone. ${count(answer.voided, "honor record was", "honor records were")} voided. Any patch already ordered stays on that order.`);
    router.refresh();
  }

  async function addToArchive() {
    setSaving(true);
    setDialogError("");
    setDone("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/honors/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entries: archiveEntries }),
      });
      const answer = await response.json().catch(() => ({})) as { message?: string; added?: number; skippedOnRoster?: number };
      if (!response.ok) throw new Error(answer.message ?? "The archive could not be saved.");
      setArchiving(false);
      setSavedArchive(JSON.stringify(archiveEntries));
      // Close the sheet only when nothing is left to save or to decide.
      if ((membersSaved || (summary?.records.length ?? 0) === 0) && !undecided) setResult(null);
      setDone([
        `Added ${count(answer.added ?? 0, "honor", "honors")} to the past-member archive.`,
        answer.skippedOnRoster ? `${count(answer.skippedOnRoster, "name is", "names are")} on the roster, so left out.` : "",
      ].filter(Boolean).join(" "));
    } catch (caught) {
      setDialogError(caught instanceof Error ? caught.message : "The archive could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function check(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = new FormData(event.currentTarget);
    const file = body.get("file");
    if (!(file instanceof File) || file.size === 0) {
      setError("Choose a spreadsheet file first.");
      return;
    }
    setBusy(true);
    setError("");
    setResult(null);
    setPersonChoices({});
    setHonorChoices({});
    setUnticked(new Set());
    setMeaningChoices({});
    setNotArchived(new Set());
    setSavedRecords("");
    setSavedArchive("");
    setDone("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/honors/import-preview`, { method: "POST", body });
      const answer = await response.json().catch(() => ({})) as Partial<Result> & { message?: string };
      if (!response.ok || !answer.preview || !answer.members) throw new Error(answer.message ?? "The spreadsheet could not be checked.");
      setResult({ preview: answer.preview, members: answer.members });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The spreadsheet could not be checked.");
    } finally {
      setBusy(false);
    }
  }

  const honorLabels = new Map(result?.preview.honors.map((honor) => [honor.key, honor.label]));
  const unmatchedHonors = result?.preview.honors.filter((honor) => !honor.honorId) ?? [];
  const unmatchedPeople = result?.preview.people.filter((person) => !person.memberId) ?? [];
  const sameName = (person: GridPreview["people"][number]) => unmatchedPeople.filter((other) => other.repeated && other.label === person.label);
  const rowNumber = (person: GridPreview["people"][number]) => sameName(person).indexOf(person) + 1;
  const matchedHonors = result?.preview.honors.filter((honor) => honor.honorId) ?? [];
  const matchedPeople = result?.preview.people.filter((person) => person.memberId) ?? [];
  // Close matches still waiting: one button accepts them all, and each can be changed afterwards.
  const undecided = unmatchedPeople.some((person) => personChoices[person.key] === undefined)
    || unmatchedHonors.some((honor) => honorChoices[honor.key] === undefined);
  const membersSaved = savedRecords !== "" && savedRecords === JSON.stringify(summary?.records);
  const archiveSaved = savedArchive !== "" && savedArchive === JSON.stringify(archiveEntries);
  const closeHonors = unmatchedHonors.filter((honor) => honor.closeId && honorChoices[honor.key] === undefined);
  const closePeople = unmatchedPeople.filter((person) => person.closeId && personChoices[person.key] === undefined);
  const closeRows = [
    ...closeHonors.map((honor) => ({ id: `honor:${honor.key}`, text: `${honor.label} → ${honorNames.get(honor.closeId!)}` })),
    ...closePeople.map((person) => ({ id: `person:${person.key}`, text: `${person.label} → ${memberNames.get(person.closeId!)}` })),
  ];
  const tickedCount = closeRows.filter((row) => !unticked.has(row.id)).length;
  function toggle(id: string) {
    setUnticked((previous) => {
      const next = new Set(previous);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  function acceptClose() {
    const honors = closeHonors.filter((honor) => !unticked.has(`honor:${honor.key}`));
    const people = closePeople.filter((person) => !unticked.has(`person:${person.key}`));
    setHonorChoices((previous) => ({ ...previous, ...Object.fromEntries(honors.map((honor) => [honor.key, honor.closeId!])) }));
    setPersonChoices((previous) => ({ ...previous, ...Object.fromEntries(people.map((person) => [person.key, person.closeId!])) }));
    // The button may be gone after this, so the keyboard is left on the new counts.
    summaryHeading.current?.focus();
  }
  const skippedTabs = result?.preview.sheets.filter((sheet) => !sheet.read) ?? [];

  return (
    <div className="club-roster-stack">
      <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-heading">
        <p><Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(organizationId)}/honors`}>Back to Honors</Link></p>
        <h2 id="honors-grid-heading">Import an honors spreadsheet</h2>
        <p>
          Upload an Excel or CSV grid with names down one side, honors across the top, and a mark where someone has the honor:
          an X, or numbers if the sheet has its own key. You check the matches first. Nothing is saved until you choose Save.
          An Excel file is best, because hidden rows (former members) are then told apart.
        </p>
        <form className={styles.upload} onSubmit={check}>
          <label>
            Spreadsheet (.xlsx, .xlsm or .csv, up to 5 MB)
            <input
              accept=".xlsx,.xlsm,.csv,text/csv,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              aria-describedby={error ? "honors-grid-error" : undefined}
              aria-invalid={error ? true : undefined}
              name="file"
              onChange={() => setError("")}
              type="file"
            />
          </label>
          <SubmitButton label="Check spreadsheet" submitting={busy} submittingLabel="Checking…" />
        </form>
        {error && <div className="inline-notice error" id="honors-grid-error" role="alert">{error}</div>}
        <div role="status">{done && <p ref={doneMessage} tabIndex={-1}>{done}</p>}</div>
      </section>

      {result && summary && (
        <>
          <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-summary">
            <h2 id="honors-grid-summary" ref={summaryHeading} tabIndex={-1}>What the spreadsheet holds</h2>
            <div role="status">
              <p>{`${count(result.preview.people.length, "person", "people")}, ${count(result.preview.honors.length, "honor", "honors")} and ${count(summary.totalMarks, "mark", "marks")}.`}</p>
              <ul>
                <li>{`${count(summary.newRecords, "new honor record", "new honor records")}`}</li>
                <li>{`${summary.alreadyCompleted} already completed`}</li>
                {summary.toOrder > 0 && <li>{`${summary.toOrder} of the new records still need a patch ordered`}</li>}
                {summary.alreadyInProgress > 0 && <li>{`${summary.alreadyInProgress} already in progress`}</li>}
                <li>{`${summary.notIncluded} left out: not matched, or set to Don't save`}</li>
                {summary.duplicates > 0 && <li>{`${count(summary.duplicates, "repeat", "repeats")} of the same person and honor, counted once`}</li>}
              </ul>
            </div>
            {skippedTabs.length > 0 && <p>No honors grid was found on: <span translate="no">{skippedTabs.map((sheet) => sheet.name).join(", ")}</span>.</p>}
            {result.preview.hiddenRows > 0 && <p>{`${count(result.preview.hiddenRows, "hidden row", "hidden rows")}: names on your roster are saved like the others, and the rest count as past members${canArchive ? "" : ". A director or deputy can add them to the past-member archive"}.`}</p>}
            {result.preview.otherValues.length > 0 && (
              <p>These cells are not a mark, so they are not counted: <span translate="no">{result.preview.otherValues.join(", ")}</span>.</p>
            )}
          </section>

          {result.preview.codes.length > 0 && (
            <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-marks">
              <h2 id="honors-grid-marks">What each mark means</h2>
              <ul className={styles.list}>
                {result.preview.codes.map(({ code, count: total, keyLabel }) => (
                  <li className={styles.item} key={code}>
                    <span>
                      <strong translate="no">{keyLabel ? `${code} (${keyLabel})` : code}</strong>
                      <span className={styles.note}>{count(total, "mark", "marks")}</span>
                    </span>
                    <select
                      aria-label={keyLabel ? `What ${code} (${keyLabel}) means` : code === "?" ? "What the question mark means" : `What ${code} means`}
                      onChange={(event) => setMeaningChoices((previous) => ({ ...previous, [code]: event.target.value as MarkMeaning }))}
                      value={meanings[code] ?? ""}
                    >
                      {MEANINGS.map((meaning) => <option key={meaning.value} value={meaning.value}>{meaning.label}</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {closeRows.length > 0 && (
            <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-close">
              <h2 id="honors-grid-close">{`Close matches (${closeRows.length})`}</h2>
              <p>These look like a different spelling, a nickname or a shortened name. Untick any that are wrong, then use the rest.</p>
              <ul className={styles.list}>
                {closeRows.map((row) => (
                  <li key={row.id}>
                    <label className={styles.tick}>
                      <input checked={!unticked.has(row.id)} onChange={() => toggle(row.id)} type="checkbox" />
                      <span translate="no">{row.text}</span>
                    </label>
                  </li>
                ))}
              </ul>
              <button className="primary-button" disabled={tickedCount === 0} onClick={acceptClose} type="button">{`Use ${tickedCount === 1 ? "1 ticked match" : `${tickedCount} ticked matches`}`}</button>
            </section>
          )}

          {unmatchedHonors.length > 0 && (
            <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-honors">
              <h2 id="honors-grid-honors">{`Honors to match (${unmatchedHonors.length})`}</h2>
              <p>Pick the honor each column means, or leave it blank to leave it out. Tap a likely choice or search all honors.</p>
              <ul className={styles.list}>
                {unmatchedHonors.map((honor) => (
                  <li className={styles.item} key={honor.key}>
                    <strong translate="no">{honor.label}</strong>
                    <div className={styles.choice}>
                      {honor.suggestions.length > 0 && (
                        <div className={styles.suggestions} role="group" aria-label={`Likely honors for ${honor.label}`}>
                          {honor.suggestions.map((id) => (
                            <button
                              aria-pressed={honorChoices[honor.key] === id}
                              className={honorChoices[honor.key] === id ? "primary-button" : "secondary-button"}
                              key={id}
                              onClick={() => setHonorChoices((previous) => ({ ...previous, [honor.key]: id }))}
                              type="button"
                            >
                              <span translate="no">{honorNames.get(id)}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <HonorCombobox
                        allLabel="Leave it out"
                        label={`Honor for ${honor.label}`}
                        onChange={(value) => setHonorChoices((previous) => ({ ...previous, [honor.key]: value }))}
                        options={honorOptions}
                        value={honorChoices[honor.key] ?? ""}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {unmatchedPeople.length > 0 && (
            <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-people">
              <h2 id="honors-grid-people">{`Names to match (${unmatchedPeople.length})`}</h2>
              <p>Only people already on this year&apos;s roster can be chosen. Nobody is added from a spreadsheet.</p>
              <ul className={styles.list}>
                {unmatchedPeople.map((person) => (
                  <li className={styles.item} key={person.key}>
                    <span>
                      <strong translate="no">{person.label}</strong>
                      {person.repeated && <span className={styles.note}>This name is on more than one row, so choose who each row is.</span>}
                      {person.mergedTabs && <span className={styles.note}>Found on several tabs and listed once. Check it is one person.</span>}
                      <span className={styles.note} translate="no">{person.honorKeys.map((key) => honorLabels.get(key)).join(", ")}</span>
                    </span>
                    <select
                      aria-label={person.repeated && sameName(person).length > 1 ? `Roster member for ${person.label}, row ${rowNumber(person)} of ${sameName(person).length}` : `Roster member for ${person.label}`}
                      onChange={(event) => setPersonChoices((previous) => ({ ...previous, [person.key]: event.target.value }))}
                      value={personChoices[person.key] ?? ""}
                    >
                      <option value="">Leave this person out</option>
                      {canArchive && <option value={ARCHIVE}>Past member: add to the archive</option>}
                      {person.suggestions.length > 0 && (
                        <optgroup label="Likely">
                          {person.suggestions.map((id) => <option key={id} translate="no" value={id}>{memberNames.get(id)}</option>)}
                        </optgroup>
                      )}
                      <optgroup label="Roster">
                        {members.filter((member) => !person.suggestions.includes(member.memberId)).map((member) => (
                          <option key={member.memberId} translate="no" value={member.memberId}>{memberNames.get(member.memberId)}</option>
                        ))}
                      </optgroup>
                    </select>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-matched">
            <h2 id="honors-grid-matched">Matched automatically</h2>
            <details className={styles.matched}>
              <summary>{count(matchedHonors.length, "honor", "honors")}</summary>
              <ul>
                {matchedHonors.map((honor) => <li key={honor.key} translate="no">{honor.label}: {honorNames.get(honor.honorId!)}</li>)}
              </ul>
            </details>
            <details className={styles.matched}>
              <summary>{count(matchedPeople.length, "person", "people")}</summary>
              <ul>
                {matchedPeople.map((person) => <li key={person.key} translate="no">{person.label}: {memberNames.get(person.memberId!)}</li>)}
              </ul>
            </details>
          </section>

          {canArchive && (result.preview.past.length > 0 || archiveEntries.length > 0) && (
            <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-past">
              <h2 id="honors-grid-past">{`Past members (${result.preview.past.length})`}</h2>
              <p>
                These people are not on your roster. The archive keeps only their name and earned honors, for your director and deputy.
                Nobody is added to the roster.
              </p>
              <ul className={styles.list}>
                {result.preview.past.map((person) => (
                  <li key={person.key}>
                    <label className={styles.tick}>
                      <input
                        checked={!notArchived.has(person.key)}
                        onChange={() => setNotArchived((previous) => {
                          const next = new Set(previous);
                          if (!next.delete(person.key)) next.add(person.key);
                          return next;
                        })}
                        type="checkbox"
                      />
                      <span translate="no">{person.label}</span>
                    </label>
                    {person.repeated && <span className={styles.note}>This name is on more than one row, listed once. Untick it if they are different people.</span>}
                  </li>
                ))}
              </ul>
              {archiveSaved
                ? <p>Added to the archive.</p>
                : <button className="secondary-button" disabled={archiveEntries.length === 0} onClick={() => { setDialogError(""); setArchiving(true); }} type="button">{`Add ${count(archiveEntries.length, "name", "names")} to the archive`}</button>}
              <p><Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(organizationId)}/honors/archive`}>Open the archive</Link></p>
            </section>
          )}

          <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-save">
            <h2 id="honors-grid-save">Save</h2>
            {membersSaved ? <p>Members&apos; honors are saved.</p> : (
              <>
              <p>{`${count(summary.newRecords, "new honor record", "new honor records")} will be saved, with no completion date.`}</p>
              {summary.records.length > GRID_IMPORT_MAX_RECORDS && (
                <p>{`That is ${summary.records.length.toLocaleString("en-US")} honors. Save at most ${GRID_IMPORT_MAX_RECORDS.toLocaleString("en-US")} at once: set a kind of mark to Don't save, or split the spreadsheet.`}</p>
              )}
              <button className="primary-button" disabled={summary.records.length === 0 || summary.records.length > GRID_IMPORT_MAX_RECORDS} onClick={() => { setDialogError(""); setConfirming(true); }} type="button">Save honors</button>
              </>
            )}
          </section>
        </>
      )}

      {imports.length > 0 && (
        <section className={`public-manage-card ${styles.card}`} aria-labelledby="honors-grid-saves">
          <h2 id="honors-grid-saves">Earlier saves</h2>
          <ul className={styles.list}>
            {imports.map((saved) => (
              <li className={styles.item} key={saved.batchId}>
                <span>
                  <span>{dateTimeInZone(saved.savedAt, CONFERENCE_TIME_ZONE)}</span>
                  <span className={styles.note}>{`${count(saved.added, "record", "records")}${saved.undone ? ", undone" : ""}`}</span>
                </span>
                {canUndo && !saved.undone && <button className="secondary-button" onClick={() => { setDialogError(""); setUndoing(saved); }} type="button">Undo this save</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <ConfirmDialog busy={saving} busyLabel="Saving…" confirmLabel="Save honors" error={dialogError} onCancel={() => setConfirming(false)} onConfirm={save} open={confirming} title="Save these honors?">
        <p>{summary && `${count(summary.newRecords, "new honor record", "new honor records")} will be added to your members' records. Any patch marked as in hand comes off the order list.`}</p>
      </ConfirmDialog>
      <ConfirmDialog busy={saving} busyLabel="Adding…" confirmLabel="Add to the archive" error={dialogError} onCancel={() => setArchiving(false)} onConfirm={addToArchive} open={archiving} title="Add past members to the archive?">
        <p>{`${count(archiveEntries.length, "name", "names")} with their earned honors will be kept until your club deletes them.`}</p>
      </ConfirmDialog>
      <ConfirmDialog busy={saving} busyLabel="Undoing…" confirmLabel="Undo save" destructive error={dialogError} onCancel={() => setUndoing(null)} onConfirm={undo} open={undoing !== null} title="Undo this save?">
        <p>The honor records it added will be voided. They stay in each member&apos;s history.</p>
      </ConfirmDialog>
    </div>
  );
}
