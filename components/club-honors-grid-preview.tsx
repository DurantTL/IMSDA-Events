"use client";

import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import styles from "@/components/club-honors-grid-preview.module.css";
import { HonorCombobox, type HonorComboboxOption } from "@/components/honor-combobox";
import { SubmitButton } from "@/components/submit-button";
import { formatPersonName } from "@/lib/person-name";
import { clubClassLevelLabels } from "@/modules/club-rosters/domain";
import { summarizeHonorsGrid, type GridPreview, type GridRosterMember } from "@/modules/honors/grid-import-domain";

type Result = { preview: GridPreview; members: GridRosterMember[] };

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/**
 * Upload an honors grid and see how its names and honors match the roster and
 * the catalog. The director can settle anything not matched exactly. This page
 * never saves a record.
 */
export function ClubHonorsGridPreview({ organizationId, honorOptions }: { organizationId: string; honorOptions: HonorComboboxOption[] }) {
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
      const level = member.classLevel ? clubClassLevelLabels[member.classLevel as keyof typeof clubClassLevelLabels] : "";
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
  const summary = result
    ? summarizeHonorsGrid(result.preview, { people: personChoices, honors: honorChoices }, result.members)
    : null;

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
        <h2 id="honors-grid-heading">Check an honors spreadsheet</h2>
        <p>
          Upload an Excel or CSV grid with names down one side, honors across the top, and an X where someone has the honor.
          This only shows what would match. Nothing is saved.
        </p>
        <form className={styles.upload} onSubmit={check}>
          <label>
            Spreadsheet (.xlsx or .csv, up to 2 MB)
            <input
              accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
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
                <li>{`${summary.inProgress} marked in progress now`}</li>
                <li>{`${summary.notIncluded} left out until the name or honor is matched`}</li>
                {summary.duplicates > 0 && <li>{`${count(summary.duplicates, "repeat", "repeats")} of the same person and honor, counted once`}</li>}
              </ul>
            </div>
            {skippedTabs.length > 0 && <p>No honors grid was found on: <span translate="no">{skippedTabs.map((sheet) => sheet.name).join(", ")}</span>.</p>}
            {result.preview.otherValues.length > 0 && (
              <p>These cells are not an X, so they are not counted: <span translate="no">{result.preview.otherValues.join(", ")}</span>.</p>
            )}
          </section>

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
        </>
      )}
    </div>
  );
}
