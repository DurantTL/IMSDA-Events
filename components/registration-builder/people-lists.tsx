// Saved people lists in the form creator (#2185): build a list of names and email addresses by pasting or importing a CSV,
// by picking people already in the system (system administrators only), or one at a time, then keep it to reuse on other forms.
// The list is personal data, so the server decides who may read or change it; this panel only shows what the server sends.
// It is a plain list: it does not decide who can fill a form.
import { useCallback, useEffect, useState } from "react";
import { Plus, Search, Trash2 } from "lucide-react";
import { cardCell } from "@/components/table-card-labels";
import { submitJson } from "@/lib/submit-json";
import { rosterApiBase, type InformationBuilderConfig } from "./information-mode";
import styles from "./people-lists.module.css";

type RosterSummary = { id: string; name: string; entryCount: number };
type Entry = { id: string; email: string; name: string; source: "PASTED" | "MANUAL" | "PERSON" };
type Roster = { id: string; name: string; entries: Entry[] };
type Picked = { kind: "staff" | "account"; id: string; name: string; email: string };
type Skipped = { line: number; reason: string };

const SHOWN_ENTRIES = 200;
const sourceWords: Record<Entry["source"], string> = { PASTED: "Pasted", MANUAL: "Added by hand", PERSON: "From people" };

type Reply = { ok: boolean; body: Record<string, unknown> };

/** A GET (the shared submit helper sends changes only). An answer that is not JSON reads as an empty body. */
async function getJson(url: string): Promise<Reply> {
  try {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    const body = await response.json().catch(() => ({})) as Record<string, unknown>;
    return { ok: response.ok, body };
  } catch {
    return { ok: false, body: {} };
  }
}

function messageOf(body: Record<string, unknown>, fallback: string) {
  return typeof body.message === "string" && body.message ? body.message : fallback;
}

export function PeopleLists({ information }: { information: InformationBuilderConfig }) {
  const base = rosterApiBase(information);
  // Only a system administrator may pick from the directory (the server checks again).
  const canPick = information.canEditRecipients;
  const [rosters, setRosters] = useState<RosterSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [roster, setRoster] = useState<Roster | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [result, setResult] = useState<{ text: string; skipped: Skipped[] } | null>(null);
  const [newName, setNewName] = useState("");
  const [oneName, setOneName] = useState("");
  const [oneEmail, setOneEmail] = useState("");
  const [pasted, setPasted] = useState("");
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Picked[] | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const loadRosters = useCallback(async (keep?: string) => {
    const response = await getJson(base);
    if (!response.ok) { setProblem(messageOf(response.body, "The people lists could not be loaded.")); setRosters([]); return; }
    const list = (response.body.rosters ?? []) as RosterSummary[];
    setRosters(list);
    setSelectedId((current) => { const wanted = keep ?? current; return list.some((item) => item.id === wanted) ? wanted : ""; });
  }, [base]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await getJson(base);
      if (cancelled) return;
      if (!response.ok) { setProblem(messageOf(response.body, "The people lists could not be loaded.")); setRosters([]); return; }
      setRosters((response.body.rosters ?? []) as RosterSummary[]);
    })();
    return () => { cancelled = true; };
  }, [base]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      if (!selectedId) { setRoster(null); return; }
      const response = await getJson(`${base}/${encodeURIComponent(selectedId)}`);
      if (cancelled) return;
      if (response.ok) setRoster(response.body.roster as Roster); else { setRoster(null); setProblem(messageOf(response.body, "That list could not be loaded.")); }
    }
    void load();
    return () => { cancelled = true; };
  }, [base, selectedId]);

  async function run(work: () => Promise<void>) {
    setBusy(true); setProblem(""); setResult(null);
    try { await work(); } catch { setProblem("That could not be completed. Check your connection and try again."); } finally { setBusy(false); }
  }

  const createList = () => run(async () => {
    const response = await submitJson(base, { name: newName }, { method: "POST" });
    if (!response.ok) { setProblem(messageOf(response.body, "The list could not be created.")); return; }
    const created = response.body.roster as RosterSummary;
    setNewName("");
    await loadRosters(created.id);
  });

  const deleteList = () => run(async () => {
    const response = await submitJson(`${base}/${encodeURIComponent(selectedId)}`, undefined, { method: "DELETE" });
    if (!response.ok) { setProblem(messageOf(response.body, "The list could not be deleted.")); return; }
    setConfirmDelete(false); setSelectedId(""); setRoster(null);
    await loadRosters("");
  });

  const add = (payload: Record<string, unknown>, after?: () => void) => run(async () => {
    const response = await submitJson(`${base}/${encodeURIComponent(selectedId)}/entries`, payload, { method: "POST" });
    if (!response.ok) { setProblem(messageOf(response.body, "Nobody could be added.")); return; }
    const body = response.body as { added: number; alreadyOnList: number; skipped?: Skipped[]; roster: Roster };
    setRoster(body.roster);
    setResult({ text: `Added ${body.added} ${body.added === 1 ? "person" : "people"}${body.alreadyOnList > 0 ? `; ${body.alreadyOnList} already on the list` : ""}.`, skipped: body.skipped ?? [] });
    after?.();
    await loadRosters(selectedId);
  });

  const removeEntry = (entry: Entry) => run(async () => {
    const response = await submitJson(`${base}/${encodeURIComponent(selectedId)}/entries/${encodeURIComponent(entry.id)}`, undefined, { method: "DELETE" });
    if (!response.ok) { setProblem(messageOf(response.body, "That person could not be removed.")); return; }
    setRoster(response.body.roster as Roster);
    await loadRosters(selectedId);
  });

  const search = () => run(async () => {
    const response = await getJson(`${base}/people?q=${encodeURIComponent(query)}`);
    if (!response.ok) { setProblem(messageOf(response.body, "The search could not be completed.")); return; }
    setFound((response.body.people ?? []) as Picked[]);
  });

  async function readFile(file: File | undefined) {
    if (!file) return;
    setPasted(await file.text());
  }

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="fb-people-lists-title">
      <div className="section-heading"><div><p className="eyebrow">People</p><h2 id="fb-people-lists-title">People lists</h2></div></div>
      <p className="fb-hint">
        Build a list of names and email addresses here and keep it to reuse on other forms. A list is personal data: only {information.scope === "EVENT" ? "staff who manage this event's forms" : "system administrators"} can see it, and every change is recorded. A list does not decide who can fill a form.
      </p>
      <div className={styles.row}>
        <label>New list name<input autoComplete="off" name="people-list-new-name" maxLength={120} disabled={busy} value={newName} onChange={(event) => setNewName(event.target.value)} /></label>
        <button className="fb-btn outline" type="button" disabled={busy || newName.trim().length < 2} onClick={createList}><Plus size={15} aria-hidden="true" /> Create list</button>
      </div>
      {rosters === null && <p className="fb-hint" role="status">Loading lists…</p>}
      {rosters !== null && rosters.length === 0 && <p className="fb-hint">No lists yet. Create one to start adding people.</p>}
      {rosters !== null && rosters.length > 0 && (
        <label>Open a list
          <select name="people-list-select" disabled={busy} value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setConfirmDelete(false); setResult(null); setFound(null); }}>
            <option value="">Choose a list</option>
            {rosters.map((item) => <option key={item.id} value={item.id}>{`${item.name} (${item.entryCount})`}</option>)}
          </select>
        </label>
      )}
      {problem && <p className="form-error" role="alert">{problem}</p>}
      {result && (
        <div className={styles.result} role="status">
          <p>{result.text}</p>
          {result.skipped.length > 0 && (
            <>
              <p>{`${result.skipped.length} ${result.skipped.length === 1 ? "line was" : "lines were"} skipped:`}</p>
              <ul>{result.skipped.slice(0, 10).map((item) => <li key={item.line}>{`Line ${item.line}: ${item.reason}`}</li>)}</ul>
            </>
          )}
        </div>
      )}
      {roster && (
        <>
          <h3>{roster.name}</h3>
          {roster.entries.length === 0 ? <p className="fb-hint">Nobody on this list yet.</p> : (
            <div className={`report-table-wrap ${styles.tableWrap}`}>
              <table role="table" className="report-table table-cards">
                <caption className="sr-only">{`People on ${roster.name}`}</caption>
                <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Name</th><th role="columnheader" scope="col">Email</th><th role="columnheader" scope="col">Added</th><th role="columnheader" scope="col"><span className="sr-only">Remove</span></th></tr></thead>
                <tbody role="rowgroup">
                  {roster.entries.slice(0, SHOWN_ENTRIES).map((entry) => (
                    <tr role="row" key={entry.id}>
                      <th role="rowheader" scope="row">{entry.name || "—"}</th><td {...cardCell("Email")}>{entry.email}</td><td {...cardCell("Added")}>{sourceWords[entry.source]}</td>
                      <td {...cardCell(null)}><button className={`fb-btn outline ${styles.remove}`} type="button" disabled={busy} aria-label={`Remove ${entry.email}`} onClick={() => removeEntry(entry)}><Trash2 size={15} aria-hidden="true" /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {roster.entries.length > SHOWN_ENTRIES && <p className="fb-hint">{`Showing the first ${SHOWN_ENTRIES} of ${roster.entries.length} people.`}</p>}
          <fieldset className={styles.panel} disabled={busy}>
            <legend>Add one person</legend>
            <div className={styles.row}>
              <label>Name<input autoComplete="off" name="people-list-one-name" maxLength={120} value={oneName} onChange={(event) => setOneName(event.target.value)} /></label>
              <label>Email<input autoComplete="off" type="email" name="people-list-one-email" maxLength={254} value={oneEmail} onChange={(event) => setOneEmail(event.target.value)} /></label>
              <button className="fb-btn outline" type="button" disabled={busy || oneEmail.trim() === ""} onClick={() => add({ email: oneEmail, name: oneName }, () => { setOneName(""); setOneEmail(""); })}>Add person</button>
            </div>
          </fieldset>
          <fieldset className={styles.panel} disabled={busy}>
            <legend>Paste or import a CSV</legend>
            <label>One person per line, such as &quot;Pat Sample, pat@example.test&quot;, or a CSV with an email column
              <textarea name="people-list-paste" rows={5} autoComplete="off" spellCheck={false} maxLength={200000} value={pasted} onChange={(event) => setPasted(event.target.value)} />
            </label>
            <div className={styles.row}>
              <label>Or choose a CSV file<input type="file" name="people-list-file" accept=".csv,text/csv,text/plain" onChange={(event) => { void readFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
              <button className="fb-btn outline" type="button" disabled={busy || pasted.trim() === ""} onClick={() => add({ text: pasted }, () => setPasted(""))}>Add these people</button>
            </div>
          </fieldset>
          {canPick && (
            <fieldset className={styles.panel} disabled={busy}>
              <legend>Pick from people already in the system</legend>
              <div className={styles.row}>
                <label>Search by name or email<input autoComplete="off" name="people-list-search" maxLength={120} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
                <button className="fb-btn outline" type="button" disabled={busy || query.trim().length < 2} onClick={search}><Search size={15} aria-hidden="true" /> Search</button>
              </div>
              {found && found.length === 0 && <p className="fb-hint">No one matched.</p>}
              {found && found.length > 0 && (
                <ul className={styles.pickList}>
                  {found.map((person) => (
                    <li className={styles.pickItem} key={`${person.kind}-${person.id}`}>
                      <span className={styles.pickText}>{`${person.name} (${person.email})`}</span>
                      <button className="fb-btn outline" type="button" disabled={busy} aria-label={`Add ${person.name} to the list`} onClick={() => add({ people: [{ kind: person.kind, id: person.id }] })}>Add</button>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
          )}
          {confirmDelete ? (
            <div className={styles.row}>
              <p className="fb-hint">Delete this list and everyone on it? This cannot be undone.</p>
              <button className="fb-btn" type="button" disabled={busy} onClick={deleteList}>Yes, delete the list</button>
              <button className="fb-btn outline" type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>Keep it</button>
            </div>
          ) : <button className="fb-btn outline" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={15} aria-hidden="true" /> Delete this list</button>}
        </>
      )}
    </section>
  );
}
