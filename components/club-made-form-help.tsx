"use client";

import { LifeBuoy, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { EditorDialog } from "@/components/editor-dialog";
import { announceClubForms } from "@/components/club-forms-status";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { SubmitButton } from "@/components/submit-button";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { sortOrderText, sortRows, type SortKind, type SortState, type SortValue } from "@/lib/list-sort";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { helpGrantStateLabel, madeFormHelperKindLabel } from "@/modules/club-made-forms/help-domain";
import type { MadeFormHelpGrantRow, MadeFormHelpLogRow, MadeFormHelpPanel } from "@/modules/club-made-forms/help-access";
import styles from "./club-made-form.module.css";

/** Ask for help with a club-made form's answers (#2099): give one person read access for a time, remove it, and read the log. */

const UNTIL_REMOVED = "until-removed";
const DAY_CHOICES = [1, 3, 7, 14, 21, 30];

const apiBase = (organizationId: string, formId: string) => `/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/made/${encodeURIComponent(formId)}/help`;
const formatWhen = (value: string) => formatInConferenceTime(value, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
const formatDay = (value: string) => formatInConferenceTime(value, { month: "short", day: "numeric", year: "numeric" });

function endText(grant: MadeFormHelpGrantRow) {
  if (grant.state === "REMOVED") return grant.removedAt ? `Removed ${formatDay(grant.removedAt)}` : "Removed";
  if (!grant.expiresAt) return "Until you remove it";
  return grant.state === "ENDED" ? `Ended ${formatDay(grant.expiresAt)}` : `Ends ${formatDay(grant.expiresAt)}`;
}

const GRANT_COLUMNS = ["name", "role", "state", "given"] as const;
type GrantColumn = typeof GRANT_COLUMNS[number];
const NO_GRANT_SORT: SortState<GrantColumn> = { key: null, dir: "asc" };
const grantAccessors: Record<GrantColumn, (row: MadeFormHelpGrantRow) => SortValue> = {
  name: (row) => row.name, role: (row) => madeFormHelperKindLabel[row.helperKind], state: (row) => helpGrantStateLabel[row.state], given: (row) => row.givenAt,
};
const GRANT_LABELS: Record<GrantColumn, { label: string; kind: SortKind }> = {
  name: { label: "person", kind: "text" }, role: { label: "role", kind: "text" }, state: { label: "access status", kind: "text" }, given: { label: "date given", kind: "date" },
};

const LOG_COLUMNS = ["at", "who", "what"] as const;
type LogColumn = typeof LOG_COLUMNS[number];
const NO_LOG_SORT: SortState<LogColumn> = { key: null, dir: "asc" };
const logAccessors: Record<LogColumn, (row: MadeFormHelpLogRow) => SortValue> = { at: (row) => row.at, who: (row) => row.who, what: (row) => row.what };
const LOG_LABELS: Record<LogColumn, { label: string; kind: SortKind }> = {
  at: { label: "date and time", kind: "date" }, who: { label: "person", kind: "text" }, what: { label: "action", kind: "text" },
};

export function MadeFormHelpSection({ organizationId, formId, panel }: { organizationId: string; formId: string; panel: MadeFormHelpPanel }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [removingId, setRemovingId] = useState<string | null>(null);
  const { confirm: askConfirm, confirmDialog } = useConfirm();
  const grantSort = useAddressSort(GRANT_COLUMNS, NO_GRANT_SORT, undefined, "madehelp");
  const logSort = useAddressSort(LOG_COLUMNS, NO_LOG_SORT, undefined, "madehelplog");
  const grants = grantSort.key ? sortRows(panel.grants, grantSort.key, grantSort.dir, grantAccessors) : panel.grants;
  const log = logSort.key ? sortRows(panel.log, logSort.key, logSort.dir, logAccessors) : panel.log;

  async function remove(grant: MadeFormHelpGrantRow) {
    if (!(await askConfirm({
      title: `Remove access for ${grant.name}`,
      body: <p>They will not be able to open this form&apos;s answers any more, starting now. You can give access again later.</p>,
      confirmLabel: "Remove access",
      destructive: true,
    }))) return;
    setRemovingId(grant.id);
    setRemoveError("");
    try {
      const response = await fetch(`${apiBase(organizationId, formId)}/${encodeURIComponent(grant.id)}`, { method: "DELETE" });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { message?: string };
        setRemoveError(result.message ?? "Access could not be removed.");
        return;
      }
      announceClubForms("Access removed.");
      router.refresh();
    } catch {
      setRemoveError("Access could not be removed. Check your connection and try again.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <div className="form-stack">
      {confirmDialog}
      <div className={styles.helpTools}>
        {panel.canGive
          ? <button className="secondary-button" disabled={panel.hasActive} onClick={() => setOpen(true)} type="button"><LifeBuoy aria-hidden="true" size={14} /> Ask for help</button>
          : <p className="field-help">Send the form first. There are no answers to share yet.</p>}
        {panel.hasActive && <small className="field-help">Someone has access now. Remove it to choose another person.</small>}
      </div>
      {open && <GiveHelpDialog formId={formId} onClose={() => setOpen(false)} organizationId={organizationId} panel={panel} />}
      {removeError && <div className="inline-notice error" role="alert">{removeError}</div>}

      {panel.grants.length === 0 ? <p className="field-help">Nobody outside your club has access to this form.</p> : (
        <div className="report-table-wrap">
          {grantSort.key && <SortOrderNote>{sortOrderText(GRANT_LABELS[grantSort.key].label, grantSort.dir, GRANT_LABELS[grantSort.key].kind)}</SortOrderNote>}
          <table className="report-table table-cards" role="table">
            <caption className="sr-only">People given access to this form</caption>
            <thead role="rowgroup">
              <tr role="row"><SortableHeader active={grantSort.key === "name"} direction={grantSort.dir} label="Person" onSort={() => grantSort.toggle("name")} /><SortableHeader active={grantSort.key === "role"} direction={grantSort.dir} label="Role" onSort={() => grantSort.toggle("role")} /><SortableHeader active={grantSort.key === "state"} direction={grantSort.dir} label="Access" onSort={() => grantSort.toggle("state")} /><SortableHeader active={grantSort.key === "given"} direction={grantSort.dir} label="Given" onSort={() => grantSort.toggle("given")} /><th role="columnheader" scope="col"><span className="sr-only">Actions</span></th></tr>
            </thead>
            <tbody role="rowgroup">
              {grants.map((grant) => (
                <tr key={grant.id} role="row">
                  <th role="rowheader" scope="row" translate="no">{grant.name}</th>
                  <td {...cardCell("Role")}>{madeFormHelperKindLabel[grant.helperKind]}</td>
                  <td {...cardCell("Access")}>{helpGrantStateLabel[grant.state]}: {endText(grant)}</td>
                  <td {...cardCell("Given")}>{formatDay(grant.givenAt)}</td>
                  <td {...cardCell(null)}>
                    {grant.state !== "REMOVED" && (
                      <button className="secondary-button" disabled={removingId === grant.id} onClick={() => void remove(grant)} type="button">
                        <Trash2 aria-hidden="true" size={13} /> {removingId === grant.id ? "Removing…" : "Remove access"}<span className="sr-only"> for {grant.name}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3>Access log</h3>
      <p className="field-help">Who gave, removed or used access to this form, and when. It never shows answers.</p>
      {panel.log.length === 0 ? <p className="field-help">Nothing yet.</p> : (
        <div className="report-table-wrap">
          {logSort.key && <SortOrderNote>{sortOrderText(LOG_LABELS[logSort.key].label, logSort.dir, LOG_LABELS[logSort.key].kind)}</SortOrderNote>}
          <table className="report-table table-cards" data-testid="made-form-help-log" role="table">
            <caption className="sr-only">Access log for this form</caption>
            <thead role="rowgroup">
              <tr role="row"><SortableHeader active={logSort.key === "at"} direction={logSort.dir} label="When" onSort={() => logSort.toggle("at")} /><SortableHeader active={logSort.key === "who"} direction={logSort.dir} label="Who" onSort={() => logSort.toggle("who")} /><SortableHeader active={logSort.key === "what"} direction={logSort.dir} label="What" onSort={() => logSort.toggle("what")} /></tr>
            </thead>
            <tbody role="rowgroup">
              {log.map((row) => (
                <tr key={row.id} role="row">
                  <th role="rowheader" scope="row">{formatWhen(row.at)}</th>
                  <td {...cardCell("Who")}><span translate="no">{row.who}</span></td>
                  <td {...cardCell("What")}>{row.what}{row.helper ? <> for <span translate="no">{row.helper}</span></> : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function GiveHelpDialog({ organizationId, formId, panel, onClose }: { organizationId: string; formId: string; panel: MadeFormHelpPanel; onClose: () => void }) {
  const router = useRouter();
  const [person, setPerson] = useState("");
  const [days, setDays] = useState(String(panel.defaultDays));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useUnsavedChangesGuard(person !== "" && !saving, "You have not given access yet. Leave this page and discard it?");

  async function give(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [helperKind, helperId] = [person.slice(0, person.indexOf(":")), person.slice(person.indexOf(":") + 1)];
    setSaving(true);
    setError("");
    try {
      const response = await fetch(apiBase(organizationId, formId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ helperKind, helperId, days: days === UNTIL_REMOVED ? null : Number(days) }),
      });
      const result = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) {
        setError(result.message ?? "Access could not be given.");
        return;
      }
      announceClubForms("Access given.");
      onClose();
      router.refresh();
    } catch {
      setError("Access could not be given. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  const none = panel.coordinators.length === 0 && panel.staff.length === 0;
  return (
    <EditorDialog closeLabel="Close the ask for help form" eyebrow="Club-made form" onRequestClose={onClose} title="Ask for help">
      <form className={styles.dialogForm} noValidate onSubmit={give}>
        <p className="field-help">Pick one person. They can read this one form&apos;s answers, and nothing else of your club&apos;s, until the time you choose ends or you remove it. They cannot change anything.</p>
        {none ? <p className="field-help">There is nobody to ask yet.</p> : (
          <>
            <label>Who can help
              <select onChange={(event) => setPerson(event.target.value)} required value={person}>
                <option value="">Choose a person</option>
                {panel.coordinators.length > 0 && (
                  <optgroup label="Your Area Coordinators">
                    {panel.coordinators.map((coordinator) => <option key={coordinator.id} value={`AREA_COORDINATOR:${coordinator.id}`}>{coordinator.name}</option>)}
                  </optgroup>
                )}
                {panel.staff.length > 0 && (
                  <optgroup label="Conference staff">
                    {panel.staff.map((member) => <option key={member.id} value={`STAFF:${member.id}`}>{member.name}{member.jobTitle ? `, ${member.jobTitle}` : ""}</option>)}
                  </optgroup>
                )}
              </select>
            </label>
            <label>Access lasts
              <select onChange={(event) => setDays(event.target.value)} value={days}>
                {DAY_CHOICES.filter((choice) => choice <= panel.maxDays).map((choice) => <option key={choice} value={String(choice)}>{choice === 1 ? "1 day" : `${choice} days`}</option>)}
                <option value={UNTIL_REMOVED}>Until I remove it</option>
              </select>
            </label>
          </>
        )}
        {error && <div className="inline-notice error" role="alert">{error}</div>}
        <div className="intro-actions">
          <SubmitButton className="primary-button" disabled={none || person === ""} label="Give access" submitting={saving} submittingLabel="Giving access…" />
          <button className="secondary-button" onClick={onClose} type="button">Cancel</button>
        </div>
      </form>
    </EditorDialog>
  );
}
