"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Copy, Link2, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormMessage, notSavedMessage, restoreFocusAfterSave } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { SubmitButton } from "@/components/submit-button";
import { cardCell } from "@/components/table-card-labels";
import { useTableSort, type SortSpec } from "@/components/use-table-sort";
import { paginate } from "@/lib/pagination";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { friendlyRequestError } from "@/modules/club-quizzes/domain";
import type { ClubQuizShareBoard } from "@/modules/club-quizzes/share";
import styles from "./club-quizzes.module.css";

/**
 * Share links and results for one quiz (#1702), for the club's director and deputy. A new link's address is shown once
 * (only its hash is stored). Turning a link off and deleting a result both ask first; the server checks the role again and
 * records each change.
 */

const PAGE_SIZE = 25;
type Result = ClubQuizShareBoard["results"][number];

const percent = (row: Result) => (row.correct === null || !row.total ? -1 : row.correct / row.total);
const scoreText = (row: Result) => (row.correct === null || !row.total ? "Time ran out" : `${row.correct} of ${row.total} (${Math.round(percent(row) * 100)}%)`);
const when = (iso: string) => formatInConferenceTime(iso, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

const RESULT_SORT = {
  participant: { label: "Participant", value: (row) => row.participant },
  score: { label: "Score", kind: "number", value: percent },
  date: { label: "Date", kind: "date", value: (row) => row.submittedAt },
} satisfies Record<string, SortSpec<Result>>;

export function ClubQuizResults({ organizationId, board }: { organizationId: string; board: ClubQuizShareBoard }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/quizzes/${encodeURIComponent(board.quiz.id)}/links`;
  const [who, setWho] = useState("");
  const [whoError, setWhoError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  const [made, setMade] = useState<{ id: string; url: string; participant: string } | null>(null);
  // Set while a link is being made: the fields lock and focus is lost, so it goes to the new link, or back to the button.
  const focusAfterMake = useRef<"quiz-link-url" | "quiz-link-make" | null>(null);
  const [copied, setCopied] = useState("");
  const [removing, setRemoving] = useState<{ id: string; participant: string; result: boolean } | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [page, setPage] = useState(1);
  // The last link or result of a withdrawn quiz was removed: its page is gone on the next load, so it is not refreshed.
  const [emptied, setEmptied] = useState("");
  const sorted = useTableSort(board.results, RESULT_SORT, "results", { onChange: () => setPage(1) });
  const slice = paginate(sorted.rows, page, PAGE_SIZE);

  useEffect(() => {
    if (busy || !focusAfterMake.current) return;
    const target = focusAfterMake.current;
    focusAfterMake.current = null;
    if (target === "quiz-link-url") document.getElementById(target)?.focus();
    else restoreFocusAfterSave(target);
  }, [busy, made]);

  async function make(event: FormEvent) {
    event.preventDefault();
    setMessage({ tone: "success", text: "" });
    setCopied("");
    if (!who) {
      setWhoError("Choose who the link is for.");
      document.getElementById("quiz-link-who")?.focus();
      return;
    }
    setBusy(true);
    const [kind, id] = [who.slice(0, 1), who.slice(2)];
    const participant = kind === "u"
      ? `Unit: ${board.units.find((unit) => unit.id === id)?.name ?? ""}`
      : board.members.find((member) => member.id === id)?.name ?? "";
    try {
      const response = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(kind === "u" ? { unitId: id } : { rosterMemberId: id }) });
      const result = await response.json().catch(() => ({})) as { message?: string; link?: { id: string; url: string } };
      if (!response.ok || !result.link) throw new Error(result.message ?? "That link could not be made.");
      setMade({ id: result.link.id, url: result.link.url, participant });
      focusAfterMake.current = "quiz-link-url";
      setMessage({ tone: "success", text: `Saved. The link for ${participant} is ready to copy.` });
      router.refresh();
    } catch (caught) {
      focusAfterMake.current = "quiz-link-make";
      setMessage({ tone: "error", text: notSavedMessage(friendlyRequestError(caught, "That link could not be made.")) });
    } finally {
      setBusy(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("Link copied.");
    } catch {
      setCopied("Select the link and copy it yourself.");
    }
  }

  async function remove() {
    if (!removing) return;
    setBusy(true);
    setRemoveError("");
    try {
      const response = await fetch(`${base}/${encodeURIComponent(removing.id)}`, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be removed.");
      setRemoving(null);
      if (made?.id === removing.id) setMade(null);
      const saved = removing.result ? "Saved. The result was deleted." : "Saved. The link was turned off.";
      if (board.quiz.withdrawn && board.links.length + board.results.length <= 1) {
        setEmptied(saved);
        window.setTimeout(() => document.getElementById("quiz-emptied-heading")?.focus(), 150);
        return;
      }
      setMessage({ tone: "success", text: saved });
      router.refresh();
      window.setTimeout(() => document.getElementById(removing.result ? "quiz-results-heading" : "quiz-links-heading")?.focus(), 150);
    } catch (caught) {
      setRemoveError(notSavedMessage(friendlyRequestError(caught, "That could not be removed.")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {emptied ? (
        <section aria-labelledby="quiz-emptied-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="quiz-emptied-heading" tabIndex={-1}>Nothing left for this quiz</h3>
          <FormMessage message={emptied} tone="success" />
          <p><a href={`/account/clubs/${encodeURIComponent(organizationId)}/quizzes`}>Back to Quizzes</a></p>
        </section>
      ) : (
        <>
        <section aria-labelledby="quiz-link-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="quiz-link-heading">Make a link</h3>
          {board.quiz.withdrawn
            ? <p className="inline-notice">The conference has withdrawn this quiz, so no new links can be made and unused ones no longer open. Results stay until you delete them.</p>
            : board.members.length === 0 && board.units.length === 0
            ? <p className="inline-notice">Nobody is on this year&apos;s roster yet. <a href={`/account/clubs/${organizationId}/roster`}>Add people on the Roster</a>, then come back to make a link.</p>
            : (
              <form className={styles.row} noValidate onSubmit={(event) => void make(event)}>
                <div className={`${styles.field} ${styles.grow}`}>
                  <label htmlFor="quiz-link-who">Who is the link for?</label>
                  <select id="quiz-link-who" {...fieldErrorProps("quiz-link-who-error", whoError)} disabled={busy} onChange={(event) => { setWho(event.target.value); setWhoError(""); }} value={who}>
                    <option value="">Choose a person or unit</option>
                    {board.units.length > 0 ? <optgroup label="Units">{board.units.map((unit) => <option key={unit.id} value={`u:${unit.id}`}>{unit.name}</option>)}</optgroup> : null}
                    {board.members.length > 0 ? <optgroup label="People">{board.members.map((member) => <option key={member.id} translate="no" value={`m:${member.id}`}>{member.name}</option>)}</optgroup> : null}
                  </select>
                  <FieldError id="quiz-link-who-error">{whoError}</FieldError>
                </div>
                <div className={styles.actions}>
                  <SubmitButton id="quiz-link-make" icon={<Link2 aria-hidden="true" size={16} />} label="Make link" submitting={busy && !removing} submittingLabel="Saving…" />
                </div>
              </form>
            )}
          {made ? (
            <div className={styles.question}>
              <div className={styles.field}>
                <label htmlFor="quiz-link-url">{`Link for ${made.participant}`}</label>
                <input id="quiz-link-url" onFocus={(event) => event.currentTarget.select()} readOnly translate="no" value={made.url} />
              </div>
              <p className={styles.meta}>Copy it now: it is shown only once. It works one time, with no sign-in. If it is lost, make a new one.</p>
              <div className={styles.actions}>
                <button className="secondary-button" onClick={() => void copy(made.url)} type="button"><Copy aria-hidden="true" size={16} /> Copy link</button>
                <span className={styles.meta} role="status">{copied}</span>
              </div>
            </div>
          ) : null}
          <FormMessage alwaysMounted message={message.text} tone={message.tone} />
        </section>

        <section aria-labelledby="quiz-links-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="quiz-links-heading" tabIndex={-1}>{`Links not used yet (${board.links.length})`}</h3>
          {board.links.length === 0
            ? <p className="inline-notice">{board.quiz.withdrawn ? "No links are waiting." : "No links are waiting. Make one above and send it to the person or unit."}</p>
            : (
              <ul className={styles.list}>
                {board.links.map((link) => (
                  <li className={styles.card} key={link.id}>
                    <h4 className={styles.cardTitle} translate="no">{link.participant}</h4>
                    <p className={styles.meta}>{`${link.status}. Made ${when(link.createdAt)}.`}</p>
                    <div className={styles.actions}>
                      <button className="secondary-button" disabled={busy} onClick={() => { setRemoveError(""); setRemoving({ id: link.id, participant: link.participant, result: false }); }} type="button">
                        <Trash2 aria-hidden="true" size={16} /> Turn off<span className="sr-only">{` the link for ${link.participant}`}</span>
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
        </section>

        <section aria-labelledby="quiz-results-heading" className={styles.section}>
          <h3 className={styles.sectionTitle} id="quiz-results-heading" tabIndex={-1}>{`Results (${board.results.length})`}</h3>
          {board.results.length === 0
            ? <p className="inline-notice">{board.quiz.withdrawn ? "No results yet." : "No results yet. A score appears here after someone finishes the quiz from their link."}</p>
            : (
              <>
                {sorted.note}
                <div className="report-table-wrap card-box">
                  <table className="report-table table-cards" role="table">
                    <caption className="sr-only">{`Results for ${board.quiz.title}`}</caption>
                    <thead role="rowgroup">
                      <tr role="row">
                        {sorted.header("participant", "Participant")}
                        {sorted.header("score", "Score")}
                        {sorted.header("date", "Date")}
                        <th role="columnheader" scope="col"><span className="sr-only">Delete</span></th>
                      </tr>
                    </thead>
                    <tbody role="rowgroup">
                      {slice.items.map((row) => (
                        <tr key={row.id} role="row">
                          <th role="rowheader" scope="row" translate="no">{row.participant}</th>
                          <td {...cardCell("Score")}>{scoreText(row)}</td>
                          <td {...cardCell("Date")}>{when(row.submittedAt)}</td>
                          <td {...cardCell(null)}>
                            <button className="secondary-button" disabled={busy} onClick={() => { setRemoveError(""); setRemoving({ id: row.id, participant: row.participant, result: true }); }} type="button">
                              <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` the result for ${row.participant}`}</span>
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <ListPager label="Results pages" noun="results" nounOne="result" onPage={setPage} slice={slice} />
              </>
            )}
        </section>
        </>
      )}

      <ConfirmDialog
        busy={busy}
        busyLabel={removing?.result ? "Deleting…" : "Saving…"}
        confirmLabel={removing?.result ? "Delete result" : "Turn off link"}
        destructive
        error={removeError}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
        open={removing !== null}
        title={removing?.result ? `Delete the result for ${removing.participant}?` : `Turn off the link for ${removing?.participant ?? ""}?`}
      >
        <p>{removing?.result ? "The score is removed for good and the used link stays unusable. The change is recorded." : `The link stops working at once.${board.quiz.withdrawn ? "" : " You can make a new one later."} The change is recorded.`}</p>
      </ConfirmDialog>
    </>
  );
}
