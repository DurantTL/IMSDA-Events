"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Award, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { FormMessage, notSavedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { cardCell } from "@/components/table-card-labels";
import { useTableSort, type SortSpec } from "@/components/use-table-sort";
import { paginate } from "@/lib/pagination";
import { friendlyRequestError } from "@/modules/club-quizzes/domain";
import { courseDateText } from "@/modules/training-courses/domain";
import type { ClubCourseCompletion } from "@/modules/training-courses/repository";
import styles from "./club-quizzes.module.css";

/**
 * Who has passed a course (#493), for the club's director and deputy: the certificate, and removing a pass that should not
 * be on record. Removing asks first; the server checks the role again and records it.
 */

const PAGE_SIZE = 25;

const PASS_SORT = {
  person: { label: "Person", value: (row) => row.person },
  course: { label: "Course", value: (row) => row.courseTitle },
  passed: { label: "Passed", kind: "date", value: (row) => row.completedOn },
  expires: { label: "Expires", kind: "date", value: (row) => row.expiresOn },
} satisfies Record<string, SortSpec<ClubCourseCompletion>>;

export function ClubCoursePasses({ organizationId, completions, today }: { organizationId: string; completions: ClubCourseCompletion[]; today: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<ClubCourseCompletion | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [saved, setSaved] = useState("");
  const [page, setPage] = useState(1);
  const sorted = useTableSort(completions, PASS_SORT, "passes", { onChange: () => setPage(1) });
  const slice = paginate(sorted.rows, page, PAGE_SIZE);
  const base = `/account/clubs/${encodeURIComponent(organizationId)}/courses`;

  async function remove() {
    if (!removing) return;
    setBusy(true);
    setRemoveError("");
    try {
      const response = await fetch(`/api/attendee/clubs/${encodeURIComponent(organizationId)}/courses/completions/${encodeURIComponent(removing.id)}`, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(result.message ?? "That could not be removed.");
      setRemoving(null);
      setSaved("Saved. The pass was deleted.");
      router.refresh();
      window.setTimeout(() => document.getElementById("courses-passed-heading")?.focus(), 150);
    } catch (caught) {
      setRemoveError(notSavedMessage(friendlyRequestError(caught, "That could not be removed.")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="courses-passed-heading" className={styles.section}>
      <h3 className={styles.sectionTitle} id="courses-passed-heading" tabIndex={-1}>{`Passed (${completions.length})`}</h3>
      {completions.length === 0
        ? <p className="inline-notice">Nobody has passed a course yet. Choose Give and follow on a course to send someone their link.</p>
        : (
          <>
            {sorted.note}
            <div className="report-table-wrap card-box">
              <table className="report-table table-cards" role="table">
                <caption className="sr-only">People who have passed a course</caption>
                <thead role="rowgroup">
                  <tr role="row">
                    {sorted.header("person", "Person")}
                    {sorted.header("course", "Course")}
                    {sorted.header("passed", "Passed")}
                    {sorted.header("expires", "Expires")}
                    <th role="columnheader" scope="col"><span className="sr-only">Certificate and delete</span></th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {slice.items.map((row) => (
                    <tr key={row.id} role="row">
                      <th role="rowheader" scope="row" translate="no">{row.person}</th>
                      <td {...cardCell("Course")}>{row.courseTitle}</td>
                      <td {...cardCell("Passed")}>{courseDateText(row.completedOn)}</td>
                      <td {...cardCell("Expires")}>{row.expiresOn ? `${row.expiresOn < today ? "Expired " : ""}${courseDateText(row.expiresOn)}` : "Does not expire"}</td>
                      <td {...cardCell(null)}>
                        <div className={styles.actions}>
                          <Link className="secondary-button" href={`${base}/certificates/${encodeURIComponent(row.id)}`}>
                            <Award aria-hidden="true" size={16} /> Certificate<span className="sr-only">{` for ${row.courseTitle}, ${row.person}`}</span>
                          </Link>
                          <button className="secondary-button" disabled={busy} onClick={() => { setSaved(""); setRemoveError(""); setRemoving(row); }} type="button">
                            <Trash2 aria-hidden="true" size={16} /> Delete<span className="sr-only">{` the pass in ${row.courseTitle} for ${row.person}`}</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ListPager label="Passed pages" noun="passes" nounOne="pass" onPage={setPage} slice={slice} />
          </>
        )}
      <FormMessage alwaysMounted message={saved} tone="success" />
      <ConfirmDialog
        busy={busy}
        busyLabel="Deleting…"
        confirmLabel="Delete pass"
        destructive
        error={removeError}
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
        open={removing !== null}
        title={`Delete the pass for ${removing?.person ?? ""}?`}
      >
        <p>The record and its certificate are removed for good, and the link it was passed from is turned off. You can give them the course again. The change is recorded.</p>
      </ConfirmDialog>
    </section>
  );
}
