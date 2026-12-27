"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import styles from "@/components/club-honors-grid-preview.module.css";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { SearchClearButton } from "@/components/search-clear-button";
import type { HonorArchivePerson } from "@/modules/honors/archive-repository";

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** A club's past members and their honors, which can only be read or deleted. */
export function ClubHonorArchive({ organizationId, people }: { organizationId: string; people: HonorArchivePerson[] }) {
  const router = useRouter();
  const find = useClientSearch();
  // One person, "all", or nothing being confirmed.
  const [target, setTarget] = useState<HonorArchivePerson | "all" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const doneMessage = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (done) doneMessage.current?.focus();
  }, [done]);

  const wanted = find.term.trim().toLowerCase();
  const shown = people.filter((person) => !wanted || `${person.name} ${person.honors.join(" ")}`.toLowerCase().includes(wanted));

  async function remove() {
    if (!target) return;
    setBusy(true);
    setError("");
    setDone("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/honors/archive`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(target === "all" ? { all: true } : { nameKey: target.nameKey }),
      });
      const answer = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(answer.message ?? "That could not be deleted.");
      setTarget(null);
      setDone(target === "all" ? "The archive was deleted." : "That person was deleted from the archive.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That could not be deleted.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="club-roster-stack">
      <section className={`public-manage-card ${styles.card}`} aria-labelledby="honor-archive-heading">
        <p><Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(organizationId)}/honors`}>Back to Honors</Link></p>
        <h2 id="honor-archive-heading">Past members&apos; honors</h2>
        <p>
          Names and honors of people who had left the club, brought in from a spreadsheet. Only your club&apos;s director and deputy
          can see this. It stays until you delete it. If someone comes back, add them to the roster and upload the spreadsheet again.
        </p>
        <div role="status">{done && <p ref={doneMessage} tabIndex={-1}>{done}</p>}</div>
        {people.length === 0 ? (
          <p>Nothing here yet. Use Import a spreadsheet on the Honors page to add past members.</p>
        ) : (
          <>
            <label className="search-field">
              <Search aria-hidden="true" size={18} />
              <span className="sr-only">Search by name or honor</span>
              <input {...find.inputProps} autoComplete="off" placeholder="Search by name or honor" />
              <SearchClearButton onClear={() => find.setValue("")} visible={find.value !== ""} />
            </label>
            <SearchResultStatus message={`${shown.length} ${shown.length === 1 ? "person" : "people"} listed.`} />
            <p>{wanted ? `${shown.length} of ${count(people.length, "person", "people")}` : count(people.length, "person", "people")}</p>
            {shown.length === 0 && <p>No one matches that search. Clear the search to see everyone.</p>}
            <ul className={styles.list}>
              {shown.map((person) => (
                <li className={styles.item} key={person.nameKey}>
                  <span>
                    <strong translate="no">{person.name}</strong>
                    <span className={styles.note} translate="no">{person.honors.join(", ")}</span>
                  </span>
                  <button aria-label={`Delete ${person.name}`} className="secondary-button" onClick={() => { setError(""); setTarget(person); }} type="button">Delete</button>
                </li>
              ))}
            </ul>
            <p><button className="secondary-button" onClick={() => { setError(""); setTarget("all"); }} type="button">Delete the whole archive</button></p>
          </>
        )}
      </section>
      <ConfirmDialog busy={busy} busyLabel="Deleting…" confirmLabel="Delete" destructive error={error} onCancel={() => setTarget(null)} onConfirm={remove} open={target !== null} title={target === "all" ? "Delete the whole archive?" : "Delete this person?"}>
        <p>
          {target === "all" && `${count(people.length, "person", "people")} and their honors will be deleted.`}
          {target && target !== "all" && <><span translate="no">{target.name}</span> and their honors will be deleted.</>}
          {" "}This can&apos;t be undone here.
        </p>
      </ConfirmDialog>
    </div>
  );
}
