// Saved people lists in the form creator (#2185): build a list of names and email addresses by pasting or importing a CSV,
// or one at a time, then keep it to reuse on other forms.
// The list is personal data, so the server decides who may read or change it; this panel only shows what the server sends.
// It is a plain list: it does not decide who can fill a form.
import { useCallback, useEffect, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { EmailInput } from "@/components/email-input";
import { ListPager } from "@/components/list-pager";
import { cardCell } from "@/components/table-card-labels";
import { useTableSort, type SortSpec } from "@/components/use-table-sort";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { paginate } from "@/lib/pagination";
import { submitJson } from "@/lib/submit-json";
import { rosterApiBase, type InformationBuilderConfig } from "./information-mode";
import styles from "./people-lists.module.css";

type RosterSummary = { id: string; name: string; entryCount: number };
type Entry = { id: string; email: string; name: string; source: "PASTED" | "MANUAL" | "PERSON" };
type Roster = { id: string; name: string; entries: Entry[] };
type Skipped = { line: number; reason: string };
/** Where a message shows: next to the control that caused it. */
type Where = "create" | "open" | "one" | "paste" | "remove" | "delete";

const PAGE_SIZE = 25;
const NO_ENTRIES: Entry[] = [];
const sourceWords: Record<Entry["source"], string> = { PASTED: "Pasted", MANUAL: "Added by hand", PERSON: "From people" };

const ENTRY_SORT = {
  name: { label: "Name", value: (entry) => entry.name || entry.email },
  email: { label: "Email", value: (entry) => entry.email },
  added: { label: "Added", value: (entry) => sourceWords[entry.source] },
} satisfies Record<string, SortSpec<Entry>>;

type Reply = { ok: boolean; body: Record<string, unknown> };

/** A GET (the shared submit helper sends changes only). An answer that is not JSON reads as an empty body. */
async function getJson(url: string): Promise<Reply> {
  try {
    const response = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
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
  const [rosters, setRosters] = useState<RosterSummary[] | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [roster, setRoster] = useState<Roster | null>(null);
  const [working, setWorking] = useState<Where | null>(null);
  const [problem, setProblem] = useState<{ where: Where; text: string } | null>(null);
  const [result, setResult] = useState<{ text: string; skipped: Skipped[] } | null>(null);
  const [newName, setNewName] = useState("");
  const [oneName, setOneName] = useState("");
  const [oneEmail, setOneEmail] = useState("");
  const [pasted, setPasted] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmEntryId, setConfirmEntryId] = useState("");
  const [page, setPage] = useState(1);
  const busy = working !== null;
  const sorted = useTableSort(roster?.entries ?? NO_ENTRIES, ENTRY_SORT, "peopleList", { onChange: () => setPage(1) });
  const slice = paginate(sorted.rows, page, PAGE_SIZE);

  // Text typed here is not on any list until it is added, so leaving the page would lose it (rule B6).
  useUnsavedChangesGuard(
    pasted.trim() !== "" || oneName.trim() !== "" || oneEmail.trim() !== "" || newName.trim() !== "",
    "The people you typed or pasted have not been added to a list. Leave and discard them?",
  );

  const loadRosters = useCallback(async (keep?: string) => {
    const response = await getJson(base);
    if (!response.ok) { setProblem({ where: "open", text: messageOf(response.body, "The people lists could not be loaded.") }); setRosters([]); return; }
    const list = (response.body.rosters ?? []) as RosterSummary[];
    setRosters(list);
    setSelectedId((current) => { const wanted = keep ?? current; return list.some((item) => item.id === wanted) ? wanted : ""; });
  }, [base]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const response = await getJson(base);
      if (cancelled) return;
      if (!response.ok) { setProblem({ where: "open", text: messageOf(response.body, "The people lists could not be loaded.") }); setRosters([]); return; }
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
      if (response.ok) setRoster(response.body.roster as Roster); else { setRoster(null); setProblem({ where: "open", text: messageOf(response.body, "That list could not be loaded.") }); }
    }
    void load();
    return () => { cancelled = true; };
  }, [base, selectedId]);

  async function run(where: Where, work: () => Promise<void>) {
    setWorking(where); setProblem(null); setResult(null);
    try { await work(); } catch { setProblem({ where, text: "That could not be completed. Check your connection and try again." }); } finally { setWorking(null); }
  }

  const createList = () => run("create", async () => {
    const response = await submitJson(base, { name: newName }, { method: "POST" });
    if (!response.ok) { setProblem({ where: "create", text: messageOf(response.body, "The list could not be created.") }); return; }
    const created = response.body.roster as RosterSummary;
    setNewName("");
    await loadRosters(created.id);
  });

  const deleteList = () => run("delete", async () => {
    const response = await submitJson(`${base}/${encodeURIComponent(selectedId)}`, undefined, { method: "DELETE" });
    if (!response.ok) { setProblem({ where: "delete", text: messageOf(response.body, "The list could not be deleted.") }); return; }
    setConfirmDelete(false); setSelectedId(""); setRoster(null);
    await loadRosters("");
  });

  const add = (where: "one" | "paste", payload: Record<string, unknown>, after: () => void) => run(where, async () => {
    const response = await submitJson(`${base}/${encodeURIComponent(selectedId)}/entries`, payload, { method: "POST" });
    if (!response.ok) { setProblem({ where, text: messageOf(response.body, "Nobody could be added.") }); return; }
    const body = response.body as { added: number; alreadyOnList: number; skipped?: Skipped[]; roster: Roster };
    setRoster(body.roster);
    setResult({ text: `Added ${body.added} ${body.added === 1 ? "person" : "people"}${body.alreadyOnList > 0 ? `; ${body.alreadyOnList} already on the list` : ""}.`, skipped: body.skipped ?? [] });
    after();
    await loadRosters(selectedId);
  });

  const removeEntry = (entry: Entry) => run("remove", async () => {
    const response = await submitJson(`${base}/${encodeURIComponent(selectedId)}/entries/${encodeURIComponent(entry.id)}`, undefined, { method: "DELETE" });
    if (!response.ok) { setProblem({ where: "remove", text: messageOf(response.body, "That person could not be removed.") }); return; }
    setConfirmEntryId("");
    setRoster(response.body.roster as Roster);
    await loadRosters(selectedId);
  });

  async function readFile(file: File | undefined) {
    if (!file) return;
    setPasted(await file.text());
  }

  const problemAt = (where: Where) => (problem?.where === where ? <p className="form-error" role="alert">{problem.text}</p> : null);

  return (
    <section className={`panel ${styles.panel}`} aria-labelledby="fb-people-lists-title">
      <div className="section-heading"><div><p className="eyebrow">People</p><h2 id="fb-people-lists-title">People lists</h2></div></div>
      <p className="fb-hint">
        Build a list of names and email addresses here and keep it to reuse on other forms. A list is personal data: only {information.scope === "EVENT" ? "staff who manage this event's forms" : "system administrators"} can see it, and every change is recorded. A list does not decide who can fill a form.
      </p>
      <div className={styles.row}>
        <label>New list name<input autoComplete="off" name="builder-people-list-new-name" maxLength={120} disabled={busy} value={newName} onChange={(event) => setNewName(event.target.value)} /></label>
        <button className="fb-btn outline" type="button" disabled={busy || newName.trim().length < 2} onClick={createList}><Plus size={15} aria-hidden="true" /> {working === "create" ? "Saving…" : "Create list"}</button>
      </div>
      {problemAt("create")}
      {rosters === null && <p className="fb-hint" role="status">Loading lists…</p>}
      {rosters !== null && rosters.length === 0 && <p className="fb-hint">No lists yet. Create one to start adding people.</p>}
      {rosters !== null && rosters.length > 0 && (
        <label className={styles.field}>Open a list
          <select name="builder-people-list-select" disabled={busy} value={selectedId} onChange={(event) => { setSelectedId(event.target.value); setConfirmDelete(false); setConfirmEntryId(""); setResult(null); setPage(1); }}>
            <option value="">Choose a list</option>
            {rosters.map((item) => <option key={item.id} value={item.id}>{`${item.name} (${item.entryCount})`}</option>)}
          </select>
        </label>
      )}
      {problemAt("open")}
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
            <>
              {sorted.note}
              <div className={`report-table-wrap ${styles.tableWrap}`}>
                <table role="table" className="report-table table-cards">
                  <caption className="sr-only">{`People on ${roster.name}`}</caption>
                  <thead role="rowgroup"><tr role="row">{sorted.header("name", "Name")}{sorted.header("email", "Email")}{sorted.header("added", "Added")}<th role="columnheader" scope="col"><span className="sr-only">Remove</span></th></tr></thead>
                  <tbody role="rowgroup">
                    {slice.items.map((entry) => (
                      <tr role="row" key={entry.id}>
                        <th role="rowheader" scope="row">{entry.name || "—"}</th><td {...cardCell("Email")}>{entry.email}</td><td {...cardCell("Added")}>{sourceWords[entry.source]}</td>
                        <td {...cardCell(null)}>
                          {confirmEntryId === entry.id ? (
                            <div className={styles.confirm}>
                              <span className="fb-hint">{`Remove ${entry.email} from this list?`}</span>
                              <button className="fb-btn" type="button" disabled={busy} onClick={() => removeEntry(entry)}>{working === "remove" ? "Saving…" : "Yes, remove"}</button>
                              <button className="fb-btn outline" type="button" disabled={busy} onClick={() => setConfirmEntryId("")}>Keep</button>
                            </div>
                          ) : (
                            <button className={`fb-btn outline ${styles.remove}`} type="button" disabled={busy} aria-label={`Remove ${entry.email}`} onClick={() => setConfirmEntryId(entry.id)}><Trash2 size={15} aria-hidden="true" /></button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ListPager label="People list pages" noun="people" nounOne="person" onPage={setPage} slice={slice} />
            </>
          )}
          {problemAt("remove")}
          <fieldset className={styles.panel} disabled={busy}>
            <legend>Add one person</legend>
            <div className={styles.row}>
              <label>Name<input autoComplete="off" name="builder-people-list-one-name" maxLength={120} value={oneName} onChange={(event) => setOneName(event.target.value)} /></label>
              <label>Email<EmailInput label="Email" name="builder-people-list-one-email" maxLength={254} value={oneEmail} onValueChange={setOneEmail} error={problem?.where === "one" ? problem.text : ""} /></label>
              <button className="fb-btn outline" type="button" disabled={busy || oneEmail.trim() === ""} onClick={() => add("one", { email: oneEmail, name: oneName }, () => { setOneName(""); setOneEmail(""); })}>{working === "one" ? "Saving…" : "Add person"}</button>
            </div>
          </fieldset>
          <fieldset className={styles.panel} disabled={busy}>
            <legend>Paste or import a CSV</legend>
            <label className={styles.field}>One person per line, such as &quot;Pat Sample, pat@example.test&quot;, or a CSV with an email column
              <textarea name="builder-people-list-paste" rows={5} autoComplete="off" spellCheck={false} maxLength={200000} value={pasted} onChange={(event) => setPasted(event.target.value)} />
            </label>
            <div className={styles.row}>
              <label>Or choose a CSV file<input autoComplete="off" className={styles.file} type="file" name="builder-people-list-file" accept=".csv,text/csv,text/plain" onChange={(event) => { void readFile(event.target.files?.[0]); event.target.value = ""; }} /></label>
              <button className="fb-btn outline" type="button" disabled={busy || pasted.trim() === ""} onClick={() => add("paste", { text: pasted }, () => setPasted(""))}>{working === "paste" ? "Saving…" : "Add these people"}</button>
            </div>
            {problemAt("paste")}
          </fieldset>
          {confirmDelete ? (
            <div className={styles.row}>
              <p className="fb-hint">Delete this list and everyone on it? This cannot be undone.</p>
              <button className="fb-btn" type="button" disabled={busy} onClick={deleteList}>{working === "delete" ? "Saving…" : "Yes, delete the list"}</button>
              <button className="fb-btn outline" type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>Keep it</button>
            </div>
          ) : <button className="fb-btn outline" type="button" disabled={busy} onClick={() => setConfirmDelete(true)}><Trash2 size={15} aria-hidden="true" /> Delete this list</button>}
          {problemAt("delete")}
        </>
      )}
    </section>
  );
}
