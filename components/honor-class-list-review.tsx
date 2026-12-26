"use client";

import { useState } from "react";
import { useConfirm } from "@/components/use-confirm";
import { suggestRealHonors, isClassListEntry } from "@/modules/honors/class-list-entries";
import type { HonorRecord } from "@/modules/honors/repository";
import styles from "@/components/honor-class-list-review.module.css";

type Response_ = { results?: Array<{ fromId: string; combined: boolean; message?: string }>; honors?: HonorRecord[]; message?: string };

/** Lists the honors that came from a class list and combines the ticked ones into the honor each repeats. */
export function HonorClassListReview({ honors, onChange }: { honors: HonorRecord[]; onChange: (honors: HonorRecord[]) => void }) {
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const [refused, setRefused] = useState<Readonly<Record<string, string>>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const { confirm, confirmDialog } = useConfirm();

  const rows = suggestRealHonors(honors).sort((a, b) => a.entry.name.localeCompare(b.entry.name));
  if (rows.length === 0 && !status) return null;
  const targets = honors.filter((honor) => !isClassListEntry(honor));
  const targetOf = (id: string, suggestion: string | undefined) => chosen[id] ?? suggestion ?? "";
  const pairs = rows.flatMap(({ entry, suggestion }) => {
    const intoId = targetOf(entry.id, suggestion?.id);
    return ticked.has(entry.id) && intoId ? [{ fromId: entry.id, intoId }] : [];
  });

  function tick(ids: string[], on: boolean) {
    setTicked((before) => {
      const next = new Set(before);
      for (const id of ids) if (on) next.add(id); else next.delete(id);
      return next;
    });
  }

  async function combine() {
    if (busy || pairs.length === 0) return;
    const sending = pairs.slice(0, 200);
    const count = `${sending.length} ${sending.length === 1 ? "entry" : "entries"}`;
    const named = (id: string) => {
      const found = honors.find((honor) => honor.id === id);
      return found ? `${found.name} (${found.code})` : "";
    };
    if (!(await confirm({
      title: `Combine ${count}`,
      body: (
        <>
          <p>Each entry below is removed, and any member records, certificates, classes or patch orders on it move to the honor after the arrow. This can&apos;t be undone here.</p>
          <ul className={styles.pairs}>
            {sending.map((pair) => <li key={pair.fromId} translate="no">{named(pair.fromId)} → {named(pair.intoId)}</li>)}
          </ul>
        </>
      ),
      confirmLabel: `Combine ${count}`,
      destructive: true,
    }))) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/admin/honors/combine", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pairs: sending }),
      });
      const result = await response.json().catch(() => ({})) as Response_;
      if (!response.ok || !result.results || !result.honors) throw new Error(result.message ?? "The honors could not be combined.");
      const done = result.results.filter((row) => row.combined);
      const left = result.results.filter((row) => !row.combined);
      setRefused(Object.fromEntries(left.map((row) => [row.fromId, row.message ?? "Not combined."])));
      tick(done.map((row) => row.fromId), false);
      setStatus(`Combined ${done.length}.${left.length ? ` ${left.length} could not be combined; see the reason beside each.` : ""}`);
      onChange(result.honors);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The honors could not be combined.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel">
      <div className="section-heading">
        <div>
          <h2>Entries from a class list</h2>
        </div>
        <span className="count-badge">{rows.length}</span>
      </div>
      <p className={styles.intro}>
        These look like classes that were uploaded as honors. Tick the ones to combine into the real honor. Unticked ones stay as they are. If one has no match, add the real honor to the catalog first.
      </p>
      {status && <div className="inline-notice success" role="status">{status}</div>}
      {error && <div className="inline-notice error" role="alert">{error}</div>}
      {rows.length > 0 && (
        <button aria-expanded={open} className={`secondary-button ${styles.action}`} onClick={() => setOpen(!open)} type="button">
          {open ? "Hide list" : "Review list"}
        </button>
      )}
      {open && rows.length > 0 && (
        <>
          {rows.some(({ entry, suggestion }) => targetOf(entry.id, suggestion?.id)) && <label className={styles.tick}>
            <input
              checked={rows.every(({ entry, suggestion }) => !targetOf(entry.id, suggestion?.id) || ticked.has(entry.id))}
              onChange={(event) => tick(rows.filter(({ entry, suggestion }) => targetOf(entry.id, suggestion?.id)).map(({ entry }) => entry.id), event.target.checked)}
              type="checkbox"
            />
            Tick all that have a match
          </label>}
          <ul className={styles.list}>
            {rows.map(({ entry, suggestion }) => {
              const intoId = targetOf(entry.id, suggestion?.id);
              return (
                <li className={styles.row} key={entry.id}>
                  <label className={styles.tick}>
                    <input checked={ticked.has(entry.id) && intoId !== ""} disabled={intoId === ""} onChange={(event) => tick([entry.id], event.target.checked)} type="checkbox" />
                    <span>
                      <strong translate="no">{entry.name}</strong> <code>{entry.code}</code>
                      {entry.description && <small className={styles.detail}>{entry.description}</small>}
                    </span>
                  </label>
                  <label className={styles.target}>
                    <span className="sr-only">Combine <span translate="no">{entry.name}</span> ({entry.code}) into</span>
                    <select onChange={(event) => setChosen({ ...chosen, [entry.id]: event.target.value })} value={intoId}>
                      <option value="">No match: leave it</option>
                      {targets.map((honor) => <option key={honor.id} translate="no" value={honor.id}>{honor.name} ({honor.code}){honor.kind === "STANDARD" ? "" : ", no patch order"}{honor.isActive ? "" : ", inactive"}</option>)}
                    </select>
                  </label>
                  {refused[entry.id] && <p className={styles.refused}>{refused[entry.id]}</p>}
                </li>
              );
            })}
          </ul>
          <div className="form-actions">
            <button aria-disabled={busy || pairs.length === 0 || undefined} className={`primary-button ${styles.action}`} onClick={() => void combine()} type="button">
              {busy ? "Combining…" : `Combine ${pairs.length} ticked`}
            </button>
          </div>
        </>
      )}
      {confirmDialog}
    </section>
  );
}
