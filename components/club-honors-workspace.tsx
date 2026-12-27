"use client";

import { ExactNames } from "@/components/exact-value";
import { ExportLink } from "@/components/export-link";
import { ClubSetupHelp } from "@/components/role-setup-help";
import { SubmitButton } from "@/components/submit-button";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { sortByName, sortOrderText, sortRows, type SortKind, type SortState } from "@/lib/list-sort";
import Link from "next/link";
import { useMemo, useRef, useState } from "react";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { SearchResultStatus, useClientSearch } from "@/components/search-as-you-type";
import { Download, ListPlus, Plus, Search, UsersRound, X } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { formatPersonName } from "@/lib/person-name";
import styles from "@/components/club-honors-workspace.module.css";
import { HonorCombobox } from "@/components/honor-combobox";
import { HonorRequirementProgress } from "@/components/honor-requirement-progress";
import { HonorsSummaryCell, MemberHonorsViewDialog } from "@/components/honors-summary";
import { useAccessibleDialog } from "@/components/use-accessible-dialog";
import { bulkScopeSummary } from "@/lib/confirmation-copy";
import { adventurerClassLevels, anyClassLabel, anyClubClassLevels, rosterClassLevelLabels } from "@/modules/club-rosters/domain";
import { cardCell } from "@/components/table-card-labels";
import {
  type ClubHonorsRow,
  type MemberHonorEntryRecord,
  bulkHonorButtonState,
  bulkHonorPayload,
  clubHonorsEmptyCopy,
  clubHonorsEmptyState,
  filterClubHonorsRows,
  filterRowsByPersonName,
  memberHonorStatusLabels,
  visibleHonorHistory,
} from "@/modules/honors/member-honor-domain";
import { filterPeopleByWordPrefix } from "@/modules/honors/honor-search";

const HONORS_SORT_COLUMNS = ["name", "class", "honors"] as const;
type HonorsSortColumn = typeof HONORS_SORT_COLUMNS[number];
const HONORS_DEFAULT_SORT: SortState<HonorsSortColumn> = { key: "name", dir: "asc" };
const honorsSortLabels: Record<HonorsSortColumn, { label: string; kind: SortKind }> = {
  name: { label: "last name", kind: "text" }, class: { label: "current class", kind: "text" }, honors: { label: "number of honors", kind: "number" },
};

type HonorOption = { id: string; code: string; name: string; catalogNumber?: string | null; approvalAuthority?: string | null; kind?: "STANDARD" | "REGIONAL" | "CUSTOM" | null };

type HistoryResponse = {
  firstName: string;
  lastName: string;
  current: ReturnType<typeof filterClubHonorsRows>[number]["honors"];
  history: MemberHonorEntryRecord[];
  message?: string;
  issues?: Array<{ message?: string }>;
  /** Set by a removal: patch requests not yet ordered that went with the entry. */
  withdrawnRequests?: number;
};

/**
 * A club's Honors page (#486): filter by honor, status, and current class
 * (the roster's own class-level column); select several people, or every person a filter shows, and
 * mark one honor in one action; open one person for their full history and a
 * single-member edit. Area Coordinators get this same view with `readOnly`
 * (their own mechanism, not a club role, so no edit endpoint is ever called).
 * `canVoid` shows the Void action to a director or deputy (the server checks
 * again); `staff` is the conference staff's read-only view with a Void action
 * on every entry, through the staff endpoints (#591).
 */
export function ClubHonorsWorkspace({
  organizationId,
  clubYear,
  initialRows,
  honorOptions,
  readOnly = false,
  canVoid = false,
  canSignOff = false,
  canArchive = false,
  staff = false,
  initialHonorFilter = "",
  initialStatusFilter = "",
  honorPageBase,
  requirementTracking = false,
}: {
  organizationId: string;
  clubYear: string;
  initialRows: ClubHonorsRow[];
  honorOptions: HonorOption[];
  readOnly?: boolean;
  canVoid?: boolean;
  /** A director or deputy may mark an honor complete from its requirements (the server checks again); a registrar sees a note instead. */
  canSignOff?: boolean;
  /** The club's own director or deputy may open the past-member archive (ADR 0025). */
  canArchive?: boolean;
  staff?: boolean;
  /** Start with the honor or status filter already chosen (the page's own filters, preset). */
  initialHonorFilter?: string;
  initialStatusFilter?: "" | "IN_PROGRESS" | "COMPLETED";
  /** Where an honor's requirements page lives (`<base>/<honorId>`, #2054); its name in a member's history links there. */
  honorPageBase?: string;
  /** The club has switched Requirement tracking on (#1689): an in-progress honor offers a Requirements button. Never for staff or an Area Coordinator. */
  requirementTracking?: boolean;
}) {
  const [rows, setRows] = useState(initialRows);
  const [honorFilter, setHonorFilter] = useState(initialHonorFilter);
  const [statusFilter, setStatusFilter] = useState<string>(initialStatusFilter);
  const [unitFilter, setUnitFilter] = useState("");
  // A club with Adventurer classes on its rows (#841) filters by the classes it actually has; others as before.
  const classFilterOptions: Array<[string, string]> = rows.some((row) => (adventurerClassLevels as string[]).includes(row.classLevel ?? ""))
    ? anyClubClassLevels.filter((level) => rows.some((row) => row.classLevel === level)).map((level) => [level, anyClassLabel(level)])
    : Object.entries(rosterClassLevelLabels);
  const nameSearchBox = useClientSearch();
  const nameSearch = nameSearchBox.term;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const memberSearchBox = useClientSearch();
  const memberSearch = memberSearchBox.term;
  const [singleHonorId, setSingleHonorId] = useState("");
  const [bulkHonorId, setBulkHonorId] = useState("");
  const [bulkStatus, setBulkStatus] = useState<"IN_PROGRESS" | "COMPLETED">("IN_PROGRESS");
  const [bulkDate, setBulkDate] = useState("");
  const [bulkNote, setBulkNote] = useState("");
  const [saving, setSaving] = useState(false);
  // The bulk record shows its count and scope first and applies only on confirm (#743).
  const [confirmingBulk, setConfirmingBulk] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [removeNoticeName, setRemoveNoticeName] = useState("");
  // The "View" dialog (#1012) lists the person's honors, read from the rows already on the page.
  const [viewing, setViewing] = useState<string | null>(null);
  const viewingRow = viewing ? rows.find((row) => row.memberId === viewing) ?? null : null;
  // A filter narrows a row's honors; the summary and the dialog always describe the whole person.
  const honorsByMember = useMemo(() => new Map(rows.map((row) => [row.memberId, row.honors])), [rows]);
  const fullHonors = (row: ClubHonorsRow) => honorsByMember.get(row.memberId) ?? row.honors;
  const chosenHonor = honorFilter ? honorOptions.find((honor) => honor.id === honorFilter) : undefined;
  const [historyFor, setHistoryFor] = useState<ClubHonorsRow | null>(null);
  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [historyError, setHistoryError] = useState("");
  const historyRequest = useRef(0);
  const [voidTarget, setVoidTarget] = useState<MemberHonorEntryRecord | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [requirementsFor, setRequirementsFor] = useState<{ honorId: string; honorName: string } | null>(null);
  const [voidError, setVoidError] = useState("");
  // Remove (#2163): a mistaken entry with no certificate is deleted after a confirm.
  const [removeTarget, setRemoveTarget] = useState<MemberHonorEntryRecord | null>(null);
  const [removeError, setRemoveError] = useState("");
  const [removing, setRemoving] = useState(false);
  // Typed values in the single-record form: the honor combobox is controlled, the rest are uncontrolled, so a change event marks it (#1468).
  const [singleEdited, setSingleEdited] = useState(false);
  const closeHistory = () => { historyRequest.current += 1; setHistoryFor(null); setRequirementsFor(null); setSingleEdited(false); };
  const dialogRef = useAccessibleDialog<HTMLElement>(Boolean(historyFor) && !voidTarget && !removeTarget && !requirementsFor, closeHistory);
  // Filters, search and ticked members are not unsaved work; typed record fields are (#1468).
  const unsavedHonors =
    (bulkOpen && (bulkHonorId !== "" || bulkDate !== "" || bulkNote.trim() !== "")) ||
    (Boolean(historyFor) && (singleHonorId !== "" || singleEdited)) ||
    (Boolean(voidTarget) && voidReason.trim() !== "");
  useUnsavedChangesGuard(unsavedHonors, "You have honors you have not recorded yet. Leave this page and discard them?");
  const closeBulk = () => { setBulkOpen(false); setConfirmingBulk(false); };
  const bulkDialogRef = useAccessibleDialog<HTMLElement>(bulkOpen && !confirmingBulk, closeBulk);
  const closeVoid = () => { setVoidTarget(null); setVoidReason(""); };
  const voidDialogRef = useAccessibleDialog<HTMLElement>(Boolean(voidTarget), closeVoid);

  const base = staff
    ? `/api/admin/organizations/${encodeURIComponent(organizationId)}`
    : `/api/attendee/clubs/${encodeURIComponent(organizationId)}`;
  // Staff may be looking at another club year (#819); the reload must ask for the same one.
  const listUrl = staff ? `${base}/honors?year=${encodeURIComponent(clubYear)}` : `${base}/honors`;
  // The order lives in the address (`?sort=&dir=`, #1458); name A to Z unless the address says otherwise.
  const honorsSort = useAddressSort(HONORS_SORT_COLUMNS, HONORS_DEFAULT_SORT);
  const visible = useMemo(() => {
    const byName = sortByName(filterRowsByPersonName(filterClubHonorsRows(rows, {
      honorId: honorFilter || undefined,
      status: (statusFilter || undefined) as "IN_PROGRESS" | "COMPLETED" | undefined,
      classLevel: unitFilter || undefined,
    }), nameSearch), honorsSort.key === "name" || honorsSort.key === null ? honorsSort.dir : "asc");
    if (honorsSort.key === null || honorsSort.key === "name") return byName;
    return sortRows(byName, honorsSort.key, honorsSort.dir, {
      class: (row) => (anyClassLabel(row.classLevel) || null),
      honors: (row) => (honorsByMember.get(row.memberId) ?? row.honors).length,
    });
  }, [rows, honorFilter, statusFilter, unitFilter, nameSearch, honorsSort.key, honorsSort.dir, honorsByMember]);

  const emptyState = clubHonorsEmptyState(rows, visible);
  const bulkState = bulkHonorButtonState(selected.size, Boolean(bulkHonorId));
  const bulkHonorName = honorOptions.find((honor) => honor.id === bulkHonorId)?.name ?? "";
  const selectedNames = rows.filter((row) => selected.has(row.memberId)).map((row) => `${row.firstName} ${row.lastName}`);

  function toggle(memberId: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(memberId)) next.delete(memberId); else next.add(memberId);
      return next;
    });
  }

  // The popup's member list: everyone on the roster, by name, narrowed by its own search.
  const bulkMembers = useMemo(
    () => sortByName(filterPeopleByWordPrefix(rows, memberSearch), "asc"),
    [rows, memberSearch],
  );

  function selectAllListed() {
    setSelected((prev) => new Set([...prev, ...bulkMembers.map((row) => row.memberId)]));
  }

  function openBulk() {
    setError("");
    setNotice("");
    setBulkOpen(true);
  }

  async function applyBulk() {
    if (!bulkHonorId || selected.size === 0) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${base}/honors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bulkHonorPayload({
          memberIds: selected,
          honorId: bulkHonorId,
          status: bulkStatus,
          completionDate: bulkDate,
          note: bulkNote,
        })),
      });
      const result = await response.json().catch(() => ({})) as { rows?: ClubHonorsRow[]; message?: string; issues?: Array<{ message?: string }> };
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "Honors could not be recorded.");
      if (result.rows) setRows(result.rows);
      setNotice(`Recorded for ${selected.size} ${selected.size === 1 ? "person" : "people"}.`);
      setSelected(new Set());
      setBulkNote("");
      setBulkHonorId("");
      setBulkStatus("IN_PROGRESS");
      setBulkDate("");
      memberSearchBox.setValue("");
      setConfirmingBulk(false);
      setBulkOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Honors could not be recorded.");
    } finally {
      setSaving(false);
    }
  }

  // Every history reload goes through here. Only the latest request may update
  // the dialog, so a slow reply for one member never lands in another's history.
  async function loadHistory(memberId: string, request: number) {
    setHistory(null);
    setHistoryError("");
    try {
      const response = await fetch(`${base}/roster/${encodeURIComponent(memberId)}/honors`, { cache: "no-store" });
      const result = await response.json().catch(() => ({})) as HistoryResponse;
      if (request !== historyRequest.current) return;
      if (!response.ok) {
        setHistoryError(result.message ?? "Honor history could not be loaded.");
      } else if (!Array.isArray(result.history)) {
        setHistoryError("Honor history could not be loaded.");
      } else {
        setHistory(result);
      }
    } catch {
      if (request !== historyRequest.current) return;
      setHistoryError("Honor history could not be loaded. Check your connection and try again.");
    }
  }

  async function openHistory(row: ClubHonorsRow) {
    const request = ++historyRequest.current;
    setSingleHonorId("");
    setSingleEdited(false);
    setHistoryFor(row);
    await loadHistory(row.memberId, request);
  }

  async function recordSingle(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!historyFor) return;
    const formElement = event.currentTarget;
    const request = historyRequest.current;
    const form = new FormData(formElement);
    const status = String(form.get("status") ?? "IN_PROGRESS");
    setSaving(true);
    setError("");
    try {
      const response = await fetch(`${base}/roster/${encodeURIComponent(historyFor.memberId)}/honors`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          honorId: String(form.get("honorId") ?? ""),
          status,
          completionDate: status === "COMPLETED" ? String(form.get("completionDate") ?? "") : "",
          note: String(form.get("note") ?? ""),
        }),
      });
      const result = await response.json().catch(() => ({})) as HistoryResponse;
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "That honor could not be recorded.");
      if (request === historyRequest.current) {
        setHistory(result);
        setHistoryError("");
      }
      const refreshed = await fetch(listUrl, { cache: "no-store" });
      const refreshedBody = await refreshed.json().catch(() => ({})) as { rows?: ClubHonorsRow[] };
      if (refreshedBody.rows) setRows(refreshedBody.rows);
      formElement.reset();
      setSingleHonorId("");
      setSingleEdited(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That honor could not be recorded.");
    } finally {
      setSaving(false);
    }
  }

  async function confirmRemove() {
    if (!historyFor || !removeTarget) return;
    const memberId = historyFor.memberId;
    const request = historyRequest.current;
    const target = removeTarget;
    setRemoving(true);
    setRemoveError("");
    try {
      const removeUrl = staff
        ? `/api/admin/honor-entries/${encodeURIComponent(target.id)}`
        : `${base}/roster/${encodeURIComponent(memberId)}/honors/${encodeURIComponent(target.id)}`;
      const response = await fetch(removeUrl, { method: "DELETE" });
      const result = await response.json().catch(() => ({})) as HistoryResponse;
      if (!response.ok) throw new Error(result.message ?? "That entry could not be removed.");
      // The entry is gone; whatever happens to the reloads below, it stays removed.
      setRemoveTarget(null);
      if (staff) {
        if (request === historyRequest.current) await loadHistory(memberId, request);
      } else if (request === historyRequest.current) {
        setHistory(result);
        setHistoryError("");
      }
      const refreshed = await fetch(listUrl, { cache: "no-store" });
      const refreshedBody = await refreshed.json().catch(() => ({})) as { rows?: ClubHonorsRow[] };
      if (refreshedBody.rows) setRows(refreshedBody.rows);
      const withdrawn = result.withdrawnRequests ?? 0;
      setRemoveNoticeName(target.honorName);
      setNotice(`Removed ${target.honorName}.${withdrawn > 0 ? " Its patch request was taken off the club's order list." : ""}`);
    } catch (caught) {
      setRemoveError(caught instanceof Error ? caught.message : "That entry could not be removed.");
    } finally {
      setRemoving(false);
    }
  }

  async function submitVoid(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!historyFor || !voidTarget) return;
    const memberId = historyFor.memberId;
    const request = historyRequest.current;
    setSaving(true);
    setVoidError("");
    try {
      const voidUrl = staff
        ? `/api/admin/honor-entries/${encodeURIComponent(voidTarget.id)}/void`
        : `${base}/roster/${encodeURIComponent(historyFor.memberId)}/honors/${encodeURIComponent(voidTarget.id)}/void`;
      const response = await fetch(voidUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: voidReason }),
      });
      const result = await response.json().catch(() => ({})) as HistoryResponse;
      if (!response.ok) throw new Error(result.message ?? result.issues?.[0]?.message ?? "That entry could not be voided.");
      // The void is done; whatever happens to the history reload below, the
      // entry stays voided.
      closeVoid();
      setVoidError("");
      if (staff) {
        // The staff void answers with no history; load it again.
        if (request === historyRequest.current) await loadHistory(memberId, request);
      } else if (request === historyRequest.current) {
        setHistory(result);
        setHistoryError("");
      }
      const refreshed = await fetch(listUrl, { cache: "no-store" });
      const refreshedBody = await refreshed.json().catch(() => ({})) as { rows?: ClubHonorsRow[] };
      if (refreshedBody.rows) setRows(refreshedBody.rows);
      setNotice("Entry voided. It is kept in the audit record.");
    } catch (caught) {
      setVoidError(caught instanceof Error ? caught.message : "That entry could not be voided.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="club-roster-stack">
      {notice && <div className="inline-notice success" role="status"><ExactNames names={[removeNoticeName]} text={notice} /></div>}
      {error && <div className="inline-notice error" role="alert">{error}</div>}

      <section className="public-manage-card" aria-labelledby="club-honors-heading">
        <div className="public-manage-card-heading club-roster-heading">
          <div>
            <p className="public-registration-eyebrow">{`Club year ${clubYear}`}</p>
            <h2 id="club-honors-heading">Honors</h2>
          </div>
          {!staff && (
            <div className="report-actions" role="group" aria-label="Export honors">
              <ExportLink className="secondary-button" href={`${base}/exports/honors`}>
                <Download aria-hidden="true" size={14} /> Download CSV
              </ExportLink>
              {!readOnly && (
                <Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(organizationId)}/exports/honors`}>
                  Print report
                </Link>
              )}
              {!readOnly && (
                <Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(organizationId)}/honors/import`}>
                  Import a spreadsheet
                </Link>
              )}
              {!readOnly && canArchive && (
                <Link className="secondary-button" href={`/account/clubs/${encodeURIComponent(organizationId)}/honors/archive`}>
                  Past members
                </Link>
              )}
            </div>
          )}
        </div>

        {!readOnly && emptyState !== "NO_MEMBERS" && (
          <p className="honor-multi-add-jump">
            <button aria-haspopup="dialog" className="secondary-button" onClick={openBulk} type="button">
              <ListPlus aria-hidden="true" size={14} /> Add honors to several members
            </button>
          </p>
        )}

        <div className="club-roster-tools">
          <label className="honor-name-search">
            Find a person
            <span className="honor-name-search-field">
              <Search aria-hidden="true" size={14} />
              <input
                autoComplete="off"
                {...nameSearchBox.inputProps}
                placeholder="Search by name"
                type="search"
              />
            </span>
          </label>
          <HonorCombobox allLabel="All honors" label="Honor" onChange={setHonorFilter} options={honorOptions} value={honorFilter} />
          <label>
            Status
            <select onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">All statuses</option>
              {Object.entries(memberHonorStatusLabels).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Current class
            <select onChange={(event) => setUnitFilter(event.target.value)} value={unitFilter}>
              <option value="">All classes</option>
              {classFilterOptions.map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
        </div>

        <SearchResultStatus message={nameSearch.trim() === "" || visible.length === 0 ? "" : `${visible.length} of ${rows.length} ${rows.length === 1 ? "person" : "people"} shown.`} />
        {emptyState === "NO_MEMBERS" || emptyState === "NO_MATCH" ? (
          <>
            <p className="public-manage-empty" role="status"><UsersRound size={17} aria-hidden="true" /> {clubHonorsEmptyCopy[emptyState]}</p>
            {emptyState === "NO_MEMBERS" && !readOnly && !staff && <ClubSetupHelp base={`/account/clubs/${organizationId}`} context="honors" id="honors-no-members" />}
          </>
        ) : (
          <div className="report-table-wrap card-box">
            <SortOrderNote>{sortOrderText(honorsSortLabels[honorsSort.key ?? "name"].label, honorsSort.dir, honorsSortLabels[honorsSort.key ?? "name"].kind)}</SortOrderNote>
            <table aria-labelledby="club-honors-heading" className="report-table table-cards table-cards-corner table-cards-compact honors-table" data-fit-width role="table">
              <thead role="rowgroup">
                <tr role="row">
                  <SortableHeader active={honorsSort.key === "name" || honorsSort.key === null} className="honors-col-name" direction={honorsSort.dir} label="Name" onSort={() => honorsSort.toggle("name")} />
                  <SortableHeader active={honorsSort.key === "class"} className="honors-col-class" direction={honorsSort.dir} label="Current class" onSort={() => honorsSort.toggle("class")} />
                  <SortableHeader active={honorsSort.key === "honors"} className="honors-col-honors" direction={honorsSort.dir} label="Honors" onSort={() => honorsSort.toggle("honors", "desc")} />
                  <th className={readOnly ? "honors-col-add is-view-only" : "honors-col-add"} role="columnheader" scope="col"><span className="sr-only">{readOnly ? "View honor history" : "Edit honors and history"}</span></th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {visible.map((row) => (
                  <tr key={row.memberId} role="row">
                    <th role="rowheader" scope="row"><strong translate="no">{row.lastName}, {row.firstName}</strong></th>
                    <td {...cardCell("Current class")}>{anyClassLabel(row.classLevel) || "—"}</td>
                    <td {...cardCell("Honors")} className="honors-col-honors" data-label-long="">
                      <HonorsSummaryCell honorFilter={chosenHonor ? { id: chosenHonor.id, name: chosenHonor.name } : null} honors={fullHonors(row)} onView={() => setViewing(row.memberId)} person={`${row.firstName} ${row.lastName}`} statusFilter={(statusFilter || null) as "IN_PROGRESS" | "COMPLETED" | null} />
                    </td>
                    <td {...cardCell(null)}>
                      <button aria-label={`${readOnly ? "View history for" : "Edit honors for"} ${row.firstName} ${row.lastName}`} className="secondary-button honor-add-button" onClick={() => openHistory(row)} type="button">
                        {readOnly ? "View history" : <><Plus aria-hidden="true" size={13} /> Edit</>}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {emptyState === "NO_HONORS" && (
          <p className="public-manage-empty" role="status">
            <UsersRound size={17} aria-hidden="true" /> {readOnly ? "No honors recorded yet." : clubHonorsEmptyCopy.NO_HONORS}
          </p>
        )}

      </section>

      {viewingRow && (
        <MemberHonorsViewDialog honors={viewingRow.honors} onClose={() => setViewing(null)} person={`${viewingRow.firstName} ${viewingRow.lastName}`} />
      )}

      {bulkOpen && !readOnly && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !confirmingBulk) closeBulk(); }} role="presentation">
          <section aria-labelledby="honor-bulk-title" aria-modal="true" className="modal-card honor-bulk-dialog" ref={bulkDialogRef} role="dialog" tabIndex={-1}>
            <div className="modal-head">
              <div>
                <p className="public-registration-eyebrow">Several members</p>
                <h2 id="honor-bulk-title">Add honors to several members</h2>
              </div>
              <button aria-label="Close" className="icon-button modal-close-button" onClick={closeBulk} type="button"><X aria-hidden="true" size={18} /></button>
            </div>
            <div className="form-stack">
              {error && !confirmingBulk && <div className="inline-notice error" role="alert">{error}</div>}
              <div className="form-grid two-column">
                <HonorCombobox label="Honor" onChange={setBulkHonorId} options={honorOptions} value={bulkHonorId} />
                <label>
                  Status
                  <select onChange={(event) => setBulkStatus(event.target.value as "IN_PROGRESS" | "COMPLETED")} value={bulkStatus}>
                    {Object.entries(memberHonorStatusLabels).map(([value, label]) => (
                      <option key={value} value={value}>{label}</option>
                    ))}
                  </select>
                </label>
                {bulkStatus === "COMPLETED" && (
                  <label>
                    Completion date (optional)
                    <input onChange={(event) => setBulkDate(event.target.value)} type="date" value={bulkDate} />
                  </label>
                )}
                <label>
                  Note (optional)
                  <input aria-describedby="honor-note-help" maxLength={500} onChange={(event) => setBulkNote(event.target.value)} value={bulkNote} />
                  <small className="field-help" id="honor-note-help">Notes stay with the member&apos;s history, including in future clubs. No health details.</small>
                </label>
              </div>
              <fieldset className="honor-bulk-members">
                <legend>Members</legend>
                <div className="honor-bulk-members-tools">
                  <label className="honor-name-search">
                    <span className="sr-only">Search members by name</span>
                    <span className="honor-name-search-field">
                      <Search aria-hidden="true" size={14} />
                      <input
                        autoComplete="off"
                        {...memberSearchBox.inputProps}
                        placeholder="Search members by name"
                        type="search"
                      />
                    </span>
                  </label>
                  <button className="text-button" disabled={bulkMembers.length === 0} onClick={selectAllListed} type="button">Select all</button>
                  <button className="text-button" disabled={selected.size === 0} onClick={() => setSelected(new Set())} type="button">Clear</button>
                </div>
                <SearchResultStatus message={memberSearch.trim() === "" ? "" : `${bulkMembers.length} ${bulkMembers.length === 1 ? "member" : "members"} listed.`} />
                <ul className="honor-bulk-member-list">
                  {bulkMembers.map((row) => (
                    <li key={row.memberId}>
                      <label className="checkbox-hit">
                        <input checked={selected.has(row.memberId)} onChange={() => toggle(row.memberId)} type="checkbox" />
                        <span>
                          <strong translate="no">{row.lastName}, {row.firstName}</strong>
                          <small>{anyClassLabel(row.classLevel) || "No class"}</small>
                        </span>
                      </label>
                    </li>
                  ))}
                  {bulkMembers.length === 0 && <li className="field-help">No member matches that search.</li>}
                </ul>
              </fieldset>
              <div className="form-actions honor-bulk-submit">
                <button className="secondary-button" onClick={closeBulk} type="button">Close</button>
                <button
                  aria-describedby={bulkState.disabledReason ? "honor-bulk-reason" : undefined}
                  className="primary-button"
                  disabled={saving || Boolean(bulkState.disabledReason)}
                  onClick={() => { setError(""); setConfirmingBulk(true); }}
                  type="button"
                >
                  {bulkState.label}
                </button>
              </div>
              {bulkState.disabledReason && <small className="field-help" id="honor-bulk-reason">{bulkState.disabledReason}</small>}
            </div>
          </section>
        </div>
      )}
      <ConfirmDialog
        busy={saving}
        busyLabel="Recording…"
        confirmLabel={<>Record {bulkHonorName ? <span translate="no">{bulkHonorName}</span> : "honor"}</>}
        error={confirmingBulk ? error : ""}
        onCancel={() => setConfirmingBulk(false)}
        onConfirm={() => void applyBulk()}
        open={confirmingBulk}
        title={<>Record {bulkHonorName ? <span translate="no">{bulkHonorName}</span> : "this honor"} for {bulkScopeSummary({ count: selected.size, singular: "person", plural: "people" })}?</>}
      >
        <p className="confirm-scope">
          <strong>{bulkScopeSummary({ count: selected.size, singular: "person", plural: "people", scope: `the ${clubYear} roster` })}</strong>
          {selectedNames.length > 0 && <>: {selectedNames.slice(0, 5).join(", ")}{selectedNames.length > 5 ? `, and ${selectedNames.length - 5} more` : ""}</>}.
        </p>
        <p>Each will be marked <strong>{memberHonorStatusLabels[bulkStatus]}</strong>{bulkStatus === "COMPLETED" && bulkDate ? ` on ${bulkDate}` : ""}.{bulkStatus === "COMPLETED" ? " An in-progress entry for the same honor is replaced; it is kept in the audit record." : ""} Nothing is recorded until you confirm; a wrong entry can be voided afterwards.</p>
      </ConfirmDialog>

      {historyFor && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeHistory(); }} role="presentation">
          <section aria-labelledby="honor-history-title" aria-modal="true" className="modal-card" ref={dialogRef} role="dialog" tabIndex={-1}>
            <div className="modal-head">
              <div>
                <p className="public-registration-eyebrow">Honor history</p>
                <h2 id="honor-history-title" translate="no">{historyFor.firstName} {historyFor.lastName}</h2>
              </div>
              <button aria-label="Close" className="icon-button modal-close-button" onClick={closeHistory} type="button"><X aria-hidden="true" size={18} /></button>
            </div>
            {historyError ? (
              <div className="form-stack">
                <p className="form-error" role="alert">{historyError}</p>
                <button className="secondary-button" onClick={() => { dialogRef.current?.focus(); void loadHistory(historyFor.memberId, ++historyRequest.current); }} type="button">Retry</button>
              </div>
            ) : !history ? (
              <p className="public-manage-empty" role="status">Loading history…</p>
            ) : visibleHonorHistory(history.history).length === 0 ? (
              <p className="public-manage-empty">No honors recorded yet.</p>
            ) : (
              <ul className="public-manage-club-list">
                {visibleHonorHistory(history.history).map((entry) => (
                  <li key={entry.id}>
                    <span>
                      <strong translate="no">{honorPageBase ? <Link href={`${honorPageBase}/${encodeURIComponent(entry.honorId)}`}>{entry.honorName}</Link> : entry.honorName}</strong>
                      <small>
                        {memberHonorStatusLabels[entry.status]}{entry.completionDate ? ` · ${entry.completionDate}` : ""}
                        {" · "}{entry.recordedByName}, {entry.recordedAtOrganizationName}
                        {entry.note ? ` · ${entry.note}` : ""}
                      </small>
                    </span>
                    <div className={styles.entryActions}>
                      {requirementTracking && !readOnly && !staff && entry.status === "IN_PROGRESS" && (
                        <button
                          aria-haspopup="dialog"
                          aria-label={`Requirements for ${entry.honorName}`}
                          className="secondary-button"
                          onClick={() => setRequirementsFor({ honorId: entry.honorId, honorName: entry.honorName })}
                          type="button"
                        >
                          Requirements
                        </button>
                      )}
                      {(staff || (!readOnly && canVoid && entry.recordedAtOrganizationId === organizationId)) && (
                        <button
                          aria-label={`Void ${entry.honorName} entry`}
                          className="honor-void-button"
                          onClick={() => { setVoidError(""); setVoidReason(""); setVoidTarget(entry); }}
                          type="button"
                        >
                          Void
                        </button>
                      )}
                      {entry.removable && (staff || (!readOnly && canVoid && entry.recordedAtOrganizationId === organizationId)) && (
                        <button
                          aria-label={`Remove ${entry.honorName} entry`}
                          className="honor-void-button"
                          onClick={() => { setRemoveError(""); setRemoveTarget(entry); }}
                          type="button"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && (
              <form className="form-stack" key={historyFor.memberId} onChange={() => setSingleEdited(true)} onSubmit={recordSingle}>
                <div className="form-grid two-column">
                  <HonorCombobox label="Honor" name="honorId" onChange={setSingleHonorId} options={honorOptions} required value={singleHonorId} />
                  <label>
                    Status
                    <select defaultValue="IN_PROGRESS" name="status">
                      {Object.entries(memberHonorStatusLabels).map(([value, label]) => (
                        <option key={value} value={value}>{label}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Completion date (optional)
                    <input name="completionDate" type="date" />
                  </label>
                  <label>
                    Note (optional)
                    <input aria-describedby="honor-member-note-help" maxLength={500} name="note" />
                    <small className="field-help" id="honor-member-note-help">Notes stay with the member&apos;s history, including in future clubs. No health details.</small>
                  </label>
                </div>
                <div className="form-actions">
                  <button className="secondary-button" onClick={closeHistory} type="button">Close</button>
                  <SubmitButton className="primary-button" label="Record" submitting={saving} submittingLabel="Recording…" />
                </div>
              </form>
            )}
          </section>
        </div>
      )}

      {historyFor && requirementsFor && requirementTracking && !readOnly && !staff && (
        <HonorRequirementProgress
          base={base}
          honorId={requirementsFor.honorId}
          canSignOff={canSignOff}
          honorName={requirementsFor.honorName}
          memberId={historyFor.memberId}
          memberName={formatPersonName(historyFor)}
          onChanged={() => {
            // The honor was marked complete: reload this person's history and the page's rows.
            const memberId = historyFor.memberId;
            void loadHistory(memberId, ++historyRequest.current);
            void fetch(listUrl, { cache: "no-store" }).then((response) => response.json()).then((body: { rows?: ClubHonorsRow[] }) => { if (body.rows) setRows(body.rows); }).catch(() => undefined);
          }}
          onClose={() => setRequirementsFor(null)}
        />
      )}

      <ConfirmDialog
        busy={removing}
        busyLabel="Removing…"
        confirmLabel={<>Remove {removeTarget ? <span translate="no">{removeTarget.honorName}</span> : "honor"}</>}
        destructive
        error={removeError}
        onCancel={() => setRemoveTarget(null)}
        onConfirm={() => void confirmRemove()}
        open={Boolean(removeTarget) && Boolean(historyFor)}
        title={<>Remove {removeTarget ? <span translate="no">{removeTarget.honorName}</span> : "this honor"} from <span translate="no">{historyFor ? formatPersonName(historyFor) : ""}</span>&apos;s honors?</>}
      >
        <p>
          The <span translate="no">{removeTarget?.honorName}</span> entry is taken out of this person&apos;s record and kept only in the staff audit log, with who
          removed it and when.
          {removeTarget?.status === "COMPLETED" && " If no other completion remains, a patch request for it that is not yet ordered is withdrawn from the club's order list."}
          {" "}Use Void instead to keep the entry on record.
        </p>
      </ConfirmDialog>

      {historyFor && voidTarget && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) closeVoid(); }} role="presentation">
          <section aria-labelledby="honor-void-title" aria-modal="true" className="modal-card" ref={voidDialogRef} role="dialog" tabIndex={-1}>
            <div className="modal-head">
              <div>
                <p className="public-registration-eyebrow">Void honor entry</p>
                <h2 id="honor-void-title"><span translate="no">{voidTarget.honorName}</span> · {memberHonorStatusLabels[voidTarget.status]}</h2>
              </div>
              <button aria-label="Close" className="icon-button modal-close-button" onClick={closeVoid} type="button"><X aria-hidden="true" size={18} /></button>
            </div>
            <form className="form-stack" onSubmit={submitVoid}>
              <p>
                The entry leaves the list. It is kept in the audit record with your name, the date and this reason. It no longer counts
                toward the member&apos;s current honors, awards or reports. A void can&apos;t be undone; to restore it, record a new entry.
              </p>
              {voidTarget.status === "COMPLETED" && (
                <p>
                  Voiding a completion does <strong>not</strong> bring back an in-progress entry it replaced. If this honor is still in
                  progress, record <strong>In progress</strong> again afterwards.
                </p>
              )}
              {voidError && <div className="inline-notice error" role="alert">{voidError}</div>}
              <label>
                Reason (required)
                <textarea maxLength={500} minLength={3} onChange={(event) => setVoidReason(event.target.value)} required rows={3} value={voidReason} />
                <small className="field-help">3 to 500 characters. No health details.</small>
              </label>
              <div className="form-actions">
                <button className="secondary-button" onClick={closeVoid} type="button">Cancel</button>
                <SubmitButton className="primary-button" disabled={voidReason.trim().length < 3} label="Void entry" submitting={saving} submittingLabel="Voiding…" />
              </div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}
