"use client";

import { ExactNames } from "@/components/exact-value";
import { useRouter } from "next/navigation";
import { useBranding } from "@/components/branding-provider";
import { SubmitButton } from "@/components/submit-button";
import { useConfirm } from "@/components/use-confirm";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { CircleAlert, FileText, RefreshCw, Save, Send, X } from "lucide-react";
import {
  MAX_HONORS,
  pickedTotal,
  pointItems,
  reportProblems,
  type PickedPoints,
  type PointItemKey,
  type ReportHonor,
} from "@/modules/club-reports/domain";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import type { ClubReportRecord } from "@/modules/club-reports/repository";
import { clubClassLevelLabels, type ClubClassLevel } from "@/modules/club-rosters/domain";
import { savedMessage } from "@/components/form-message";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { clubMemberNounPlural } from "@/modules/organizations/club-kind";
import { AreaItemReviewControls, ItemDecisionView, ReturnedItemsNotice } from "@/components/monthly-record-item-review";
import { RETURNED_ONLY_NOTE, decisionsByItem, returnedNotice, type ItemDecision } from "@/modules/club-reports/area-review-domain";

type Prefill = {
  meetingPlace: string;
  meetingSchedule: string;
  pathfinderCount: number;
  tltCount: number;
  staffCount: number;
  /** From that month's meeting notes, for a brand new report (#426); null with no notes yet. */
  averageAttendance: number | null;
  honors: ReportHonor[];
};

/** The raw meeting-notes averages, for the "Refresh from meeting notes" button on a draft (#426). */
export type NotesPrefill = { averageAttendance: number | null; pathfinderCount: number | null; tltCount: number | null; staffCount: number | null; honors: ReportHonor[] };

type SaveResponse = { report?: ClubReportRecord; message?: string; issues?: Array<{ message?: string }> };

const pathfinderClasses: ClubClassLevel[] = ["FRIEND", "COMPANION", "EXPLORER", "RANGER", "VOYAGER", "GUIDE"];

function toCount(value: string) {
  if (value.trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? Math.trunc(number) : null;
}

function today() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function formatShortDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function padHonors(honors: readonly ReportHonor[]) {
  const list = [...honors];
  while (list.length < MAX_HONORS) list.push({ name: "", participants: null });
  return list;
}

/**
 * The monthly report (#377). Every item is picked from the values the old
 * form offered, except on time, which the server works out. The total is
 * shown live and anything the rules refuse is flagged before saving. A new
 * report prefills from that month's meeting notes (#426); "Save draft" and
 * "Submit report" are distinct actions with a visible draft/submitted state.
 */
export function ClubReportForm({
  endpoint,
  reopenEndpoint,
  monthLabel,
  dueLabel,
  initial,
  prefill,
  notesPrefill,
  expectedOnTime,
  readOnly,
  readOnlyNote,
  allowDraft = false,
  variant = "account",
  asDialog = false,
  clubKind,
  itemDecisions,
  areaReviewTarget,
  showReturnedNotice = false,
  returnedOnly,
}: {
  /**
   * Set only after the due date, when an Area Coordinator's return reopened the record (#1701): the items still open to
   * change. Every other answer is shown read-only. Leave it out before the due date, when everything can change.
   */
  returnedOnly?: readonly PointItemKey[];
  /** The club's own page only: tells the director how many items were returned (#1701). */
  showReturnedNotice?: boolean;
  /** The Area Coordinator's current item decisions (#1701); only passed while the conference switch is on. */
  itemDecisions?: readonly ItemDecision[];
  /** Set only for a real Area Coordinator on a record in their ministries while the switch is on: shows the OK / Return controls. */
  areaReviewTarget?: { organizationId: string; month: string; version: string };
  /** Pathfinder or Adventurer: the member wording (#1517). Pathfinder when omitted. */
  clubKind?: string | null;
  endpoint: string;
  /** Only for the account variant: reopens a SUBMITTED report back to DRAFT (#426). */
  reopenEndpoint?: string;
  monthLabel: string;
  dueLabel: string;
  initial: ClubReportRecord | null;
  prefill: Prefill;
  notesPrefill?: NotesPrefill | null;
  /** On-time points this report will get: fixed once submitted, otherwise whether today is by the due date. */
  expectedOnTime: number;
  readOnly: boolean;
  /** Replaces the "closed after the due date" note, e.g. for an Area Coordinator's view (#387). */
  readOnlyNote?: string;
  /** Whether Save draft / Submit report are offered separately (club directors); staff always submits directly. */
  allowDraft?: boolean;
  variant?: "account" | "staff";
  /** Shows a summary card with an open button, and the form itself in a dialog (#789). */
  asDialog?: boolean;
}) {
  const router = useRouter();
  const changeRequestEmail = useBranding().clubHelpEmail;
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState(initial);
  const [points, setPoints] = useState<PickedPoints>(initial?.points ?? {});
  const [classLevels, setClassLevels] = useState<ClubClassLevel[]>(initial?.classLevels ?? []);
  const [honors, setHonors] = useState<ReportHonor[]>(() => padHonors(initial?.honors ?? (initial ? [] : prefill.honors)));
  const [countsRefresh, setCountsRefresh] = useState<Pick<NotesPrefill, "averageAttendance" | "pathfinderCount" | "tltCount" | "staffCount"> | null>(null);
  // The meeting-note averages this form was opened with; a change means notes were edited since.
  const [openedNotes] = useState(() => JSON.stringify(notesPrefill ?? null));
  const notesChanged = JSON.stringify(notesPrefill ?? null) !== openedNotes;
  const [saving, setSaving] = useState(false);
  // Which of the two submit buttons was pressed, so only it shows the busy label.
  const [savingIntent, setSavingIntent] = useState<"draft" | "submit" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // Any edit since the form was opened or last saved (B6, #1452). The facts are uncontrolled, so the form's change event marks it.
  const [dirty, setDirty] = useState(false);
  useUnsavedChangesGuard(dirty && !readOnly, "You have unsaved changes to this Monthly Record. Leave this page and discard them?");

  // As a dialog the form stays mounted (hidden) so what was typed survives closing it (#789).
  const dialogOpen = asDialog && open;
  const feedbackRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  // After a save in the dialog the buttons disable and focus would fall to the page: bring it to the result.
  useEffect(() => {
    if (!asDialog) return;
    (errorRef.current ?? feedbackRef.current)?.focus();
  }, [asDialog, notice, error]);
  const dialogRef = useAccessibleDialog<HTMLElement>(dialogOpen, () => { if (!saving) setOpen(false); });

  // A draft stores no on-time points yet; show what submitting now would earn.
  const onTime = report?.status === "SUBMITTED" ? report.onTimePoints : expectedOnTime;
  const total = onTime + pickedTotal(points);
  const problems = useMemo(() => reportProblems({ points, honors, classLevels }), [points, honors, classLevels]);
  const problemFor = (key: PointItemKey | "honorsList") => problems.find((problem) => problem.key === key)?.message;
  const unanswered = pointItems.filter((item) => points[item.key] === undefined).length;
  const isDraft = report?.status === "DRAFT";
  const returnedOnlyMode = returnedOnly !== undefined && !readOnly;
  const itemLocked = (key: PointItemKey) => returnedOnlyMode && !returnedOnly.includes(key);
  const factsLocked = returnedOnlyMode;
  const classLevelsLocked = itemLocked("classLevel");
  const honorsLocked = itemLocked("honors");

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const status: "DRAFT" | "SUBMITTED" = submitter?.value === "draft" ? "DRAFT" : "SUBMITTED";
    setSavingIntent(status === "DRAFT" ? "draft" : "submit");
    if (status === "SUBMITTED" && problems.length > 0) {
      setError("Fix the items marked below before submitting.");
      return;
    }
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          // A disabled field isn't in the form data, so a locked fact is sent back exactly as stored.
          meetingPlace: factsLocked ? report?.meetingPlace ?? "" : String(form.get("meetingPlace") ?? ""),
          meetingSchedule: factsLocked ? report?.meetingSchedule ?? "" : String(form.get("meetingSchedule") ?? ""),
          averageAttendance: factsLocked ? report?.averageAttendance ?? null : toCount(String(form.get("averageAttendance") ?? "")),
          pathfinderCount: factsLocked ? report?.pathfinderCount ?? null : toCount(String(form.get("pathfinderCount") ?? "")),
          tltCount: factsLocked ? report?.tltCount ?? null : toCount(String(form.get("tltCount") ?? "")),
          staffCount: factsLocked ? report?.staffCount ?? null : toCount(String(form.get("staffCount") ?? "")),
          investitureDate: factsLocked ? report?.investitureDate ?? "" : String(form.get("investitureDate") ?? ""),
          classLevels,
          points,
          honors: honors.filter((honor) => honor.name.trim() || honor.participants !== null),
          signatureName: String(form.get("signatureName") ?? ""),
          signedOn: String(form.get("signedOn") ?? ""),
          status,
          updatedAt: report?.updatedAt ?? null,
        }),
      });
      const result = await response.json().catch(() => ({})) as SaveResponse;
      if (!response.ok || !result.report) throw new Error(result.message ?? result.issues?.[0]?.message ?? "The report could not be saved.");
      setReport(result.report);
      setDirty(false);
      setCountsRefresh(null);
      // After a return, a save changes what the page shows (the returned notice and the locked state), so load it again.
      if (variant === "staff" || returnedOnly !== undefined || returnedText) router.refresh();
      setNotice(status === "DRAFT" ? savedMessage("Submit it when you are ready.") : `Submitted. ${result.report.totalPoints} points for ${monthLabel}.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The report could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  async function reopen() {
    if (!reopenEndpoint) return;
    if (!(await askConfirm({
      title: `Reopen the ${monthLabel} report`,
      body: <p>It goes back to a draft. You must resubmit it by {dueLabel}. After that date you can&apos;t submit changes.</p>,
      confirmLabel: `Reopen ${monthLabel} report`,
    }))) return;
    setSavingIntent(null);
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(reopenEndpoint, { method: "POST" });
      const result = await response.json().catch(() => ({})) as SaveResponse;
      if (!response.ok || !result.report) throw new Error(result.message ?? "This report could not be reopened.");
      setReport(result.report);
      setNotice("Reopened as a draft.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "This report could not be reopened.");
    } finally {
      setSaving(false);
    }
  }

  async function refreshFromNotes() {
    if (!notesPrefill) return;
    if (!(await askConfirm({
      title: "Replace attendance and honors with meeting-note averages",
      body: <p>{`The attendance counts and honors below are replaced with the averages from ${monthLabel} meeting notes. Anything else you typed stays.`}</p>,
      confirmLabel: "Replace with meeting-note averages",
    }))) return;
    setCountsRefresh({
      averageAttendance: notesPrefill.averageAttendance,
      pathfinderCount: notesPrefill.pathfinderCount,
      tltCount: notesPrefill.tltCount,
      staffCount: notesPrefill.staffCount,
    });
    setHonors(padHonors(notesPrefill.honors));
    setDirty(true);
  }

  const card = variant === "account" ? "public-manage-card" : "panel";
  const eyebrow = variant === "account" ? "public-registration-eyebrow" : "eyebrow";
  // Keyed only on the four counts, so a refresh leaves other typed fields alone.
  const countsKey = countsRefresh ? "refreshed" : "initial";
  const countValue = (field: "averageAttendance" | "pathfinderCount" | "tltCount" | "staffCount", reportValue: number | null | undefined, prefillValue: number | null) => {
    if (countsRefresh) return countsRefresh[field] ?? "";
    if (reportValue !== null && reportValue !== undefined) return reportValue;
    return prefillValue ?? "";
  };

  const renderSummary = (inDialog: boolean) => (
    <div className={`${card} club-report-total${inDialog ? " club-report-total-dialog" : ""}`} aria-live={asDialog && !inDialog ? undefined : "polite"}>
        <div>
          <p className={eyebrow}>{monthLabel}</p>
          <h2>{`${total} points`}</h2>
          <p className="field-help">
            {onTime > 0 ? `Includes ${onTime} for submitting by ${dueLabel}.` : `Submitted after ${dueLabel}, so no on-time points.`}
            {unanswered > 0 && !readOnly ? ` ${unanswered} item${unanswered === 1 ? "" : "s"} not answered yet (counted as 0).` : ""}
          </p>
        </div>
        {report && (
          <span className={`status-chip ${isDraft ? "gold" : "green"}`}>
            {isDraft ? "Draft" : `Submitted${report.submittedAt ? ` (${formatShortDate(report.submittedAt)})` : ""}`}
          </span>
        )}
        {report && !isDraft && report.reviewedAt && (
          <span className="status-chip green" data-report-reviewed="">{`Reviewed (${formatShortDate(report.reviewedAt)})`}</span>
        )}
        {asDialog && !inDialog && (
          <button className="primary-button" data-monthly-report-open="" onClick={() => setOpen(true)} type="button">
            <FileText aria-hidden="true" size={16} /> {readOnly ? "View report" : report ? (isDraft ? "Continue report" : "Edit report") : "Open Monthly Record"}
          </button>
        )}
      </div>
  );

  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const decisions = decisionsByItem(itemDecisions ?? []);
  const returnedText = showReturnedNotice ? returnedNotice(itemDecisions ?? []) : null;

  // A closed report (an Area Coordinator's view, or a club after the due date) is read, not edited: the answers as plain text, no disabled inputs (#996).
  const answerText = (value: number | undefined) => (value === undefined ? "Not answered" : `${value}`);
  const savedHonors = honors.filter((honor) => honor.name.trim() || honor.participants !== null);
  const readOnlyBody = (
    <>
      {renderSummary(asDialog)}
      {returnedText && <ReturnedItemsNotice text={returnedText} />}
      <div className="inline-notice" role="status">
        {readOnlyNote ?? (
          <>
            This report closed on {dueLabel}. You can&apos;t submit changes now
            {changeRequestEmail ? (
              <>
                {" "}— email{" "}
                <a href={`mailto:${changeRequestEmail}`} translate="no">{changeRequestEmail}</a> to request a change.
              </>
            ) : (
              <>. Contact the conference office to request a change.</>
            )}
          </>
        )}
      </div>
      <section className={`${card} club-report-readonly`} data-report-readonly="" aria-labelledby="club-report-readonly-facts">
        <h3 className={eyebrow} id="club-report-readonly-facts">Club facts</h3>
        <dl>
          <div><dt>Meeting place</dt><dd>{report?.meetingPlace || "Not given"}</dd></div>
          <div><dt>Meeting day and time</dt><dd>{report?.meetingSchedule || "Not given"}</dd></div>
          <div><dt>Average attendance</dt><dd>{report?.averageAttendance ?? "Not given"}</dd></div>
          <div><dt>Number of {clubMemberNounPlural(clubKind)}</dt><dd>{report?.pathfinderCount ?? "Not given"}</dd></div>
          <div><dt>Number of TLTs</dt><dd>{report?.tltCount ?? "Not given"}</dd></div>
          <div><dt>Number of staff</dt><dd>{report?.staffCount ?? "Not given"}</dd></div>
          {report?.investitureDate && <div><dt>Investiture date</dt><dd>{report.investitureDate}</dd></div>}
        </dl>
      </section>
      <section className={`${card} club-report-readonly`} data-report-readonly="" aria-labelledby="club-report-readonly-points">
        <h3 className={eyebrow} id="club-report-readonly-points">Points</h3>
        <dl>
          <div><dt>{`Report submitted by ${dueLabel}`}</dt><dd>{onTime}</dd></div>
          {pointItems.map((item) => (
            <div key={item.key}>
              <dt>{item.label}</dt>
              <dd>
                {answerText(points[item.key])}
                {areaReviewTarget
                  ? <AreaItemReviewControls decision={decisions[item.key]} itemKey={item.key} month={areaReviewTarget.month} organizationId={areaReviewTarget.organizationId} version={areaReviewTarget.version} />
                  : decisions[item.key] && <ItemDecisionView decision={decisions[item.key]!} />}
              </dd>
            </div>
          ))}
          <div><dt>Class levels worked on</dt><dd>{classLevels.length > 0 ? classLevels.map((level) => clubClassLevelLabels[level]).join(", ") : "None"}</dd></div>
          <div>
            <dt>Honors worked on</dt>
            <dd>{savedHonors.length > 0 ? <ExactNames names={savedHonors.map((honor) => honor.name)} text={savedHonors.map((honor) => `${honor.name || "Unnamed honor"}${honor.participants === null ? "" : ` (${honor.participants} participating)`}`).join("; ")} /> : "None listed"}</dd>
          </div>
        </dl>
      </section>
      <section className={`${card} club-report-readonly`} data-report-readonly="" aria-labelledby="club-report-readonly-signature">
        <h3 className={eyebrow} id="club-report-readonly-signature">Signature</h3>
        <dl>
          <div><dt>Signed by</dt><dd>{report?.signatureName || "Not signed"}</dd></div>
          <div><dt>Date</dt><dd>{report?.signedOn || "Not given"}</dd></div>
        </dl>
      </section>
    </>
  );

  const formBody = readOnly ? readOnlyBody : (
    <>
      {renderSummary(asDialog)}
      {returnedText && <ReturnedItemsNotice text={returnedText} />}
      {returnedOnlyMode && <div className="inline-notice" data-returned-only-note="" role="status">{RETURNED_ONLY_NOTE}</div>}

      {allowDraft && !isDraft && report && reopenEndpoint && (
        <div className="inline-notice" role="status">
          Submitted. <button className="text-button" disabled={saving} onClick={reopen} type="button">Reopen as draft</button> to change it.
        </div>
      )}
      {notesPrefill && !returnedOnlyMode && (report ? isDraft : notesChanged) && (
        <div className="inline-notice" role="status">
          {notesChanged && "Meeting notes changed after you opened this report. "}
          <button className="text-button" disabled={saving} onClick={refreshFromNotes} type="button">
            <RefreshCw aria-hidden="true" size={14} /> Refresh from meeting notes
          </button>
        </div>
      )}
      {notice && <div className="inline-notice success" data-report-feedback="" ref={feedbackRef} role="status" tabIndex={-1}>{notice}</div>}
      {error && <div className="inline-notice error" data-report-feedback="" ref={errorRef} role="alert" tabIndex={-1}>{error}</div>}

      <fieldset className={`${card} form-stack`} disabled={saving}>
        <legend className={eyebrow}>Club facts</legend>
        <div className="form-grid two-column">
          <label>Meeting place<input disabled={factsLocked} defaultValue={report?.meetingPlace ?? prefill.meetingPlace} maxLength={200} name="meetingPlace" /></label>
          <label>Meeting day and time<input disabled={factsLocked} defaultValue={report?.meetingSchedule ?? prefill.meetingSchedule} maxLength={120} name="meetingSchedule" /></label>
          <label>Average attendance<input disabled={factsLocked} key={`${countsKey}-averageAttendance`} defaultValue={countValue("averageAttendance", report?.averageAttendance, prefill.averageAttendance)} inputMode="numeric" max={999} min={0} name="averageAttendance" type="number" /></label>
          <label>Number of {clubMemberNounPlural(clubKind)}<input disabled={factsLocked} key={`${countsKey}-pathfinderCount`} defaultValue={countValue("pathfinderCount", report?.pathfinderCount, prefill.pathfinderCount)} inputMode="numeric" max={999} min={0} name="pathfinderCount" type="number" /></label>
          <label>Number of TLTs<input disabled={factsLocked} key={`${countsKey}-tltCount`} defaultValue={countValue("tltCount", report?.tltCount, prefill.tltCount)} inputMode="numeric" max={999} min={0} name="tltCount" type="number" /></label>
          <label>Number of staff<input disabled={factsLocked} key={`${countsKey}-staffCount`} defaultValue={countValue("staffCount", report?.staffCount, prefill.staffCount)} inputMode="numeric" max={999} min={0} name="staffCount" type="number" /></label>
          <label>Investiture date (if set)<input disabled={factsLocked} defaultValue={report?.investitureDate ?? ""} name="investitureDate" type="date" /></label>
        </div>
      </fieldset>

      <fieldset className={`${card} form-stack`} disabled={saving}>
        <legend className={eyebrow}>Points</legend>
        <div className="club-report-item club-report-auto">
          <span><strong>{`Report submitted by ${dueLabel}`}</strong><small>Worked out from when you first submit.</small></span>
          <strong>{onTime}</strong>
        </div>
        {pointItems.map((item) => {
          const problem = problemFor(item.key);
          return (
            <Fragment key={item.key}>
            <div className={`club-report-item${problem ? " has-problem" : ""}`}>
              <label htmlFor={`points-${item.key}`}>
                <strong>{item.label}</strong>
                {item.help && <small>{item.help}</small>}
                {problem && <small className="club-report-problem"><CircleAlert aria-hidden="true" size={13} /> {problem}</small>}
              </label>
              <select
                disabled={itemLocked(item.key)}
                id={`points-${item.key}`}
                onChange={(event) => setPoints((current) => {
                  const next = { ...current };
                  if (event.target.value === "") delete next[item.key];
                  else next[item.key] = Number(event.target.value);
                  return next;
                })}
                value={points[item.key] ?? ""}
              >
                <option value="">Choose</option>
                {item.values.map((value) => <option key={value} value={value}>{value}</option>)}
              </select>
            </div>
            {decisions[item.key] && <ItemDecisionView decision={decisions[item.key]!} />}
            </Fragment>
          );
        })}

        <div className="club-report-sub">
          <strong>Class levels worked on</strong>
          <div className="club-report-checks">
            {pathfinderClasses.map((level) => (
              <label className="checkbox-label" key={level}>
                <input
                  checked={classLevels.includes(level)}
                  disabled={classLevelsLocked}
                  onChange={(event) => setClassLevels((current) => (event.target.checked ? [...current, level] : current.filter((item) => item !== level)))}
                  type="checkbox"
                />
                {clubClassLevelLabels[level]}
              </label>
            ))}
          </div>
        </div>

        <div className="club-report-sub">
          <strong>{`Honors worked on (up to ${MAX_HONORS})`}</strong>
          {problemFor("honorsList") && <small className="club-report-problem">{problemFor("honorsList")}</small>}
          {honors.map((honor, index) => (
            <div className="form-grid two-column club-report-honor" key={index}>
              <label>
                Honor {index + 1}
                <input
                  disabled={honorsLocked}
                  maxLength={80}
                  onChange={(event) => setHonors((current) => current.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))}
                  value={honor.name}
                />
              </label>
              <label>
                Number participating
                <input
                  disabled={honorsLocked}
                  inputMode="numeric"
                  max={999}
                  min={0}
                  onChange={(event) => setHonors((current) => current.map((item, i) => (i === index ? { ...item, participants: toCount(event.target.value) } : item)))}
                  type="number"
                  value={honor.participants ?? ""}
                />
              </label>
            </div>
          ))}
        </div>
      </fieldset>

      <fieldset className={`${card} form-stack`} disabled={saving}>
        <legend className={eyebrow}>Signature</legend>
        <div className="form-grid two-column">
          <label>Type your full name<input autoComplete="name" defaultValue={report?.signatureName ?? ""} maxLength={120} minLength={2} name="signatureName" required /></label>
          <label>Date<input defaultValue={report?.signedOn ?? today()} name="signedOn" required type="date" /></label>
        </div>
        <div className="intro-actions">
          {allowDraft && (!report || isDraft) && (
            <SubmitButton className="secondary-button" formNoValidate name="intent" value="draft" icon={<Save aria-hidden="true" size={16} />} disabled={saving} label="Save draft" submitting={saving && savingIntent === "draft"} submittingLabel="Saving…" />
          )}
          <SubmitButton className="primary-button" disabled={saving || problems.length > 0} icon={<Send aria-hidden="true" size={16} />} label={`${allowDraft ? "Submit report" : (report ? "Save changes" : "Save report")} · ${total} points`} name="intent" submitting={saving && savingIntent === "submit"} submittingLabel={allowDraft ? "Submitting…" : "Saving…"} value="submit" />
        </div>
      </fieldset>
    </>
  );

  if (!asDialog) return <>{confirmDialog}<form className="club-report-form" onChange={() => setDirty(true)} onSubmit={save}>{formBody}</form></>;

  return (
    <>
      {confirmDialog}
      {renderSummary(false)}
      <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setOpen(false); }} role="presentation" style={open ? undefined : { display: "none" }}>
        <section aria-labelledby="monthly-report-dialog-title" aria-modal="true" className="modal-card modal-card-wide" ref={dialogRef} role="dialog" tabIndex={-1}>
          <div className="modal-head">
            <div>
              <p className={eyebrow}>{monthLabel}</p>
              <h2 id="monthly-report-dialog-title">Monthly Record</h2>
            </div>
            <button aria-label="Close" className="icon-button modal-close-button" disabled={saving} onClick={() => setOpen(false)} type="button">
              <X aria-hidden="true" size={18} />
            </button>
          </div>
          <form className="club-report-form" onChange={() => setDirty(true)} onSubmit={save}>{formBody}</form>
        </section>
      </div>
    </>
  );
}
