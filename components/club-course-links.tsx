"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link2, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FieldError, fieldErrorProps } from "@/components/field-error";
import { FormMessage, notSavedMessage, restoreFocusAfterSave } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { OneTimeLink } from "@/components/one-time-link";
import { SubmitButton } from "@/components/submit-button";
import { cardCell } from "@/components/table-card-labels";
import { useTableSort, type SortSpec } from "@/components/use-table-sort";
import { paginate } from "@/lib/pagination";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { friendlyRequestError, quizPlural } from "@/modules/club-quizzes/domain";
import { courseDateText } from "@/modules/training-courses/domain";
import type { ClubCourseBoard, ClubCourseProgress } from "@/modules/training-courses/repository";
import styles from "./club-quizzes.module.css";

/**
 * Giving one course and following it (#493), for the club's director and deputy. A new link's address is shown once (only
 * its hash is stored). Turning a link off asks first; the server checks the role again and records each change.
 */

const PAGE_SIZE = 25;
const when = (iso: string) => formatInConferenceTime(iso, { month: "short", day: "numeric", year: "numeric" });

const PROGRESS_SORT = {
  person: { label: "Person", value: (row) => row.person },
  progress: { label: "Progress", kind: "number", value: (row) => (row.passedOn ? row.lessonCount + 1 : row.lessonsOpened) },
  made: { label: "Link made", kind: "date", value: (row) => row.createdAt },
} satisfies Record<string, SortSpec<ClubCourseProgress>>;

function progressText(link: ClubCourseProgress): string {
  if (link.passedOn) return `Passed ${courseDateText(link.passedOn)}.`;
  if (link.pastYear) return "From a past club year. The link no longer opens.";
  return link.lessonsOpened === 0 ? "No lessons opened yet. Not passed." : `Opened ${link.lessonsOpened} of ${quizPlural(link.lessonCount, "lesson")}. Not passed.`;
}

export function ClubCourseLinks({ organizationId, board }: { organizationId: string; board: ClubCourseBoard }) {
  const router = useRouter();
  const base = `/api/attendee/clubs/${encodeURIComponent(organizationId)}/courses/${encodeURIComponent(board.course.id)}/links`;
  const [who, setWho] = useState("");
  const [whoError, setWhoError] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string }>({ tone: "success", text: "" });
  const [made, setMade] = useState<{ id: string; url: string; person: string } | null>(null);
  const focusAfterMake = useRef<"course-link-url" | "course-link-make" | null>(null);
  const [removing, setRemoving] = useState<{ id: string; person: string } | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [page, setPage] = useState(1);
  const sorted = useTableSort(board.links, PROGRESS_SORT, "progress", { onChange: () => setPage(1) });
  const slice = paginate(sorted.rows, page, PAGE_SIZE);

  useEffect(() => {
    if (busy || !focusAfterMake.current) return;
    const target = focusAfterMake.current;
    focusAfterMake.current = null;
    if (target === "course-link-url") document.getElementById(target)?.focus();
    else restoreFocusAfterSave(target);
  }, [busy, made]);

  async function make(event: FormEvent) {
    event.preventDefault();
    setMessage({ tone: "success", text: "" });
    if (!who) {
      setWhoError("Choose who the course is for.");
      document.getElementById("course-link-who")?.focus();
      return;
    }
    setBusy(true);
    const person = board.members.find((member) => member.id === who)?.name ?? "";
    try {
      const response = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rosterMemberId: who }) });
      const result = await response.json().catch(() => ({})) as { message?: string; link?: { id: string; url: string } };
      if (!response.ok || !result.link) throw new Error(result.message ?? "That link could not be made.");
      setMade({ id: result.link.id, url: result.link.url, person });
      focusAfterMake.current = "course-link-url";
      setMessage({ tone: "success", text: `Saved. The link for ${person} is ready to copy.` });
      router.refresh();
    } catch (caught) {
      focusAfterMake.current = "course-link-make";
      setMessage({ tone: "error", text: notSavedMessage(friendlyRequestError(caught, "That link could not be made.")) });
    } finally {
      setBusy(false);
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
      if (made?.id === removing.id) setMade(null);
      setRemoving(null);
      // A withdrawn course with no links left has no page to reload, so go back to the list.
      if (board.course.withdrawn && board.links.length <= 1) {
        router.push(`/account/clubs/${encodeURIComponent(organizationId)}/courses`);
        return;
      }
      setMessage({ tone: "success", text: "Saved. The link was turned off." });
      router.refresh();
      window.setTimeout(() => document.getElementById("course-links-heading")?.focus(), 150);
    } catch (caught) {
      setRemoveError(notSavedMessage(friendlyRequestError(caught, "That could not be removed.")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <section aria-labelledby="course-give-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="course-give-heading">Give this course</h3>
        {board.course.withdrawn
          ? <p className="inline-notice">The conference has withdrawn this course, so no new links can be made and earlier ones no longer open. Passes stay on record.</p>
          : board.members.length === 0
            ? <p className="inline-notice">No adults are on this year&apos;s roster yet. <a href={`/account/clubs/${organizationId}/roster`}>Add an adult or staff member on the Roster</a>, then come back.</p>
            : (
              <form className={styles.row} noValidate onSubmit={(event) => void make(event)}>
                <div className={`${styles.field} ${styles.grow}`}>
                  <label htmlFor="course-link-who">Who is the course for?</label>
                  <select id="course-link-who" {...fieldErrorProps("course-link-who-error", whoError)} disabled={busy} onChange={(event) => { setWho(event.target.value); setWhoError(""); }} value={who}>
                    <option value="">Choose an adult or staff member</option>
                    {board.members.map((member) => <option key={member.id} translate="no" value={member.id}>{member.name}</option>)}
                  </select>
                  <FieldError id="course-link-who-error">{whoError}</FieldError>
                </div>
                <div className={styles.actions}>
                  <SubmitButton id="course-link-make" icon={<Link2 aria-hidden="true" size={16} />} label="Make link" submitting={busy && !removing} submittingLabel="Saving…" />
                </div>
              </form>
            )}
        {made ? <OneTimeLink id="course-link-url" key={made.url} label={`Link for ${made.person}`} note="Copy it now: it is shown only once. It opens with no sign-in, so send it only to this person. A new link for them turns this one off." url={made.url} /> : null}
        <FormMessage alwaysMounted message={message.text} tone={message.tone} />
      </section>

      <section aria-labelledby="course-links-heading" className={styles.section}>
        <h3 className={styles.sectionTitle} id="course-links-heading" tabIndex={-1}>{`Progress (${board.links.length})`}</h3>
        {board.links.length === 0
          ? <p className="inline-notice">{board.course.withdrawn ? "No links are left." : "Nobody has been given this course yet. Make a link above and send it to them."}</p>
          : (
            <>
              {sorted.note}
              <div className="report-table-wrap card-box">
                <table className="report-table table-cards" role="table">
                  <caption className="sr-only">{`Progress for ${board.course.title}`}</caption>
                  <thead role="rowgroup">
                    <tr role="row">
                      {sorted.header("person", "Person")}
                      {sorted.header("progress", "Progress")}
                      {sorted.header("made", "Link made")}
                      <th role="columnheader" scope="col"><span className="sr-only">Turn off</span></th>
                    </tr>
                  </thead>
                  <tbody role="rowgroup">
                    {slice.items.map((link) => (
                      <tr key={link.id} role="row">
                        <th role="rowheader" scope="row" translate="no">{link.person}</th>
                        <td {...cardCell("Progress")}>{progressText(link)}</td>
                        <td {...cardCell("Link made")}>{when(link.createdAt)}</td>
                        <td {...cardCell(null)}>
                          <button className={`secondary-button ${styles.nowrap}`} disabled={busy} onClick={() => { setRemoveError(""); setRemoving({ id: link.id, person: link.person }); }} type="button">
                            <Trash2 aria-hidden="true" size={16} /> Turn off<span className="sr-only">{` the link for ${link.person}`}</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ListPager label="Progress pages" noun="people" nounOne="person" onPage={setPage} slice={slice} />
            </>
          )}
      </section>
      <ConfirmDialog
        busy={busy}
        busyLabel="Turning off…"
        confirmLabel="Turn off link"
        destructive
        error={removeError}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
        open={removing !== null}
        title={`Turn off the link for ${removing?.person ?? ""}?`}
      >
        <p>The link stops working and its progress is removed. A course they already passed stays on record.</p>
      </ConfirmDialog>
    </>
  );
}
