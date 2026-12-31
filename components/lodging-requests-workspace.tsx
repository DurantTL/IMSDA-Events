"use client";

import { ExportLink } from "@/components/export-link";
import { StaffPageHeader } from "@/components/staff-page-header";
import labels from "@/components/lodging-labels.module.css";
import { cardCell } from "@/components/table-card-labels";
import { lodgingNightsLine } from "@/modules/lodging/lodging-views-model";
import { SubmitButton } from "@/components/submit-button";
import { useState, type FormEvent } from "react";
import { useEditedForms } from "@/components/use-edited-forms";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { describeRate, lodgingCategories, lodgingCategoryLabels } from "@/modules/lodging/domain";
import { savedMessage } from "@/components/form-message";
import { useTableSort, type ColumnSpec } from "@/components/use-table-sort";
import {
  CHURCH_SHARE_AUTOMATIC,
  type ChurchShareFact,
  chargeChangeSentence,
  fullBehaviors,
  lodgingRuleKindLabels,
  lodgingRuleKinds,
  reviewKindLabels,
} from "@/modules/lodging/preferences-domain";
import type { StaffLodgingRequestView, StaffLodgingRequestsView } from "@/modules/lodging/preferences-service";

type ChargeResult = { priceNeedsReview?: boolean; belowMinimumAfter?: boolean; churchShare?: ChurchShareFact; churchCorrectionCents?: number; chargeDeltaCents?: number; registrantDeltaCents?: number; sponsorDeltaCents?: number; originallyChargedCents?: number; requestNowCostsCents?: number; promo?: { code: string; coversLodging: boolean; sponsored: boolean } | null };
type Reply = { requests?: StaffLodgingRequestsView; result?: ChargeResult };
type Run = (action: () => Promise<Reply>, success: string) => Promise<boolean>;

async function call(url: string, method: string, body: unknown): Promise<Reply> {
  const response = await fetch(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.message ?? "That could not be saved.");
  return json;
}

const formatRate = describeRate;

// The requests table sorts from its headers (#1458); the keys on these objects are the whitelist. The two accessibility columns
// are on the whitelist only for staff the server sent them to (VIEW_SENSITIVE_DATA), so no address can order rows by a column
// the viewer cannot see. The lodging types table is a short fixed list in the event's set order.
type LodgingRequest = StaffLodgingRequestView;
type RequestColumn = "registration" | "type" | "nights" | "people" | "rooms" | "ground" | "accessible" | "private" | "household" | "version";
export const REQUEST_SORT_PLAIN: Omit<Record<RequestColumn, ColumnSpec<LodgingRequest>>, "ground" | "accessible"> = {
  registration: { value: (request: LodgingRequest) => request.registration, label: "registration" },
  type: { value: (request: LodgingRequest) => (request.category ? lodgingCategoryLabels[request.category] : "No preference"), label: "type" },
  nights: { value: (request: LodgingRequest) => request.firstNight, label: "first night", kind: "date" },
  people: { value: (request: LodgingRequest) => request.partySize, label: "people", kind: "number" },
  rooms: { value: (request: LodgingRequest) => (request.category ? request.roomCount : null), label: "rooms", kind: "number" },
  private: { value: (request: LodgingRequest) => request.privateRoomRequested, label: "private room" },
  household: { value: (request: LodgingRequest) => request.householdPreference, label: "household" },
  version: { value: (request: LodgingRequest) => request.version, label: "version", kind: "number" },
};
export const REQUEST_SORT_SENSITIVE: Record<RequestColumn, ColumnSpec<LodgingRequest>> = {
  ...REQUEST_SORT_PLAIN,
  ground: { value: (request) => request.groundFloorNeeded, label: "ground floor" },
  accessible: { value: (request) => request.accessibleRoomNeeded, label: "accessible room" },
};

/**
 * Staff review of lodging requests (#199): settings, the review queue, what each registration asked for, and the
 * keep-together and keep-apart rules. This screen assigns nobody; rooms are assigned on the Lodging assignments page. The accessibility columns
 * appear only when the server sent them, which it does for staff holding VIEW_SENSITIVE_DATA.
 */
export function LodgingRequestsWorkspace({ initialView, canConfigure, canExport }: {
  initialView: StaffLodgingRequestsView;
  canConfigure: boolean;
  canExport: boolean;
}) {
  const [view, setView] = useState(initialView);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [chargeChange, setChargeChange] = useState<ChargeResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAcknowledged, setShowAcknowledged] = useState(false);
  const base = `/api/events/${view.eventId}/lodging`;

  // Typed work in the settings, review-queue, rule and end-rule forms: any field off its starting value. A save, or a form
  // leaving the page, clears it; a failed save keeps what was typed (#1468).
  const edits = useEditedForms();
  useUnsavedChangesGuard(edits.dirty);

  const run: Run = async (action, success) => {
    setBusy(true); setError(""); setNotice(""); setChargeChange(null);
    try {
      const result = await action();
      // The settings route sends the staff view only to someone who may read it; otherwise keep what is on screen.
      if (result.requests) setView(result.requests);
      setNotice(success);
      if (result.result?.priceNeedsReview || result.result?.churchShare) setChargeChange(result.result);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That could not be saved.");
      return false;
    } finally { setBusy(false); }
  };

  // Two views of one sort (same address params): the full spec only drives the table for staff who may see the accessibility columns.
  const plainSort = useTableSort(view.requests, REQUEST_SORT_PLAIN, "requests");
  const fullSort = useTableSort(view.requests, REQUEST_SORT_SENSITIVE, "requests");
  const requestSort = view.canSeeSensitive ? fullSort : plainSort;
  const queue = view.queue.filter((item) => showAcknowledged || !item.acknowledged);
  const activeRules = view.rules.filter((rule) => !rule.ended);

  return <div className="settings-stack">
    <StaffPageHeader
      actions={canExport ? <li><ExportLink href={`/api/events/${view.eventId}/exports/lodging-requests`}>Download requests (CSV)</ExportLink></li> : undefined}
      description="What guests asked for. A request is a preference, never an assignment: nobody is placed here. Roommate requests count as mutual only when both sides ask or staff approve, and no contact details are shown."
    />
    <p className={labels.context}><span>{lodgingNightsLine(view.nights)}</span><span>Requests only: nobody is assigned here.</span></p>
    {error ? <p className="form-error" role="alert">{error}</p> : null}
    {notice ? <p className="usage-note" role="status">{notice}</p> : null}
    {chargeChange !== null ? <p className="form-error" role="status" data-testid="charge-change">
      {chargeChangeSentence(chargeChange)}{" "}
      {chargeChange.priceNeedsReview ? <>Record the registrant&apos;s difference as an adjustment in{" "}
      <a href={`/finance?event=${encodeURIComponent(view.eventId)}`}>Payments</a>; nothing is charged or refunded automatically.</> : "Nothing is charged or refunded automatically."}
    </p> : null}

    <section className="panel" aria-labelledby="lodging-settings">
      <h3 id="lodging-settings">Preference settings</h3>
      {canConfigure ? <form ref={edits.gone("settings")} onChange={edits.track("settings")} onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const deadline = String(form.get("deadline") ?? "").trim();
        void run(() => call(`${base}/settings`, "PATCH", {
          collectsPreferences: form.get("collects") === "on",
          preferencesDeadline: deadline === "" ? null : deadline,
          fullBehavior: form.get("fullBehavior"),
        }), savedMessage()).then((ok) => { if (ok) edits.clear("settings"); });
      }}>
        <label><input type="checkbox" name="collects" defaultChecked={view.settings.collectsPreferences} /> Registrants choose a lodging type (turn off for club events, where staff assign)</label>
        <label>Last day to change <input type="date" name="deadline" defaultValue={view.settings.preferencesDeadline ?? ""} /></label>
        <p className="field-hint">Blank follows the registration close date. Right now registrants can change their choice through {view.settings.effectiveDeadline}{view.settings.deadlinePassed ? " (passed)" : ""}.</p>
        <label className={labels.fit}>When a type is full <select name="fullBehavior" defaultValue={view.settings.fullBehavior}>
          {fullBehaviors.map((value) => <option key={value} value={value}>{value === "SHOW_FULL" ? "Show \"Full\"" : "Show \"Full\" and let guests join a lodging waitlist"}</option>)}
        </select></label>
        <SubmitButton label="Save settings" submitting={busy} submittingLabel="Saving…" />
      </form> : <p>{view.settings.collectsPreferences ? "Registrants choose a lodging type" : "Registrants do not choose lodging (staff assign)"}; changes close after {view.settings.effectiveDeadline}; a full type shows {view.settings.fullBehavior === "WAITLIST" ? "\"Full\" and guests can join a lodging waitlist" : "\"Full\""}. Event administrators change these.</p>}
      <div className="table-wrap"><table className="report-table report-table-auto table-cards table-cards-tablet" role="table">
        <caption>Lodging types offered</caption>
        <thead role="rowgroup"><tr role="row"><th role="columnheader" scope="col">Type</th><th role="columnheader" scope="col">Units in service</th><th role="columnheader" scope="col">Asking (rooms or people)</th><th role="columnheader" scope="col">Rate</th></tr></thead>
        <tbody role="rowgroup">{view.offered.map((row) => <tr key={row.category} role="row"><th role="rowheader" scope="row">{row.label}{row.fill ? <> <span className={labels.state}>({row.fill})</span></> : null}</th><td {...cardCell("Units in service")}>{row.unitsInService}</td><td {...cardCell("Asking")}>{row.requested} {row.inRooms ? (row.requested === 1 ? "room" : "rooms") : (row.requested === 1 ? "person" : "people")}</td><td {...cardCell("Rate")}>{row.rate ? formatRate(row.rate) : "Included or free"}</td></tr>)}</tbody>
      </table></div>
    </section>

    <section className="panel" aria-labelledby="lodging-queue">
      <h3 id="lodging-queue">Needs a look ({view.queue.filter((item) => !item.acknowledged).length})</h3>
      <label><input type="checkbox" checked={showAcknowledged} onChange={(event) => setShowAcknowledged(event.target.checked)} /> Show items already acknowledged</label>
      {queue.length === 0 ? <p>Nothing needs review.</p> : <ul>{queue.map((item) => <li key={`${item.key}:${item.fingerprint}`}>
        {item.acknowledged ? <strong>Acknowledged:</strong> : <span className="status-chip purple">To review</span>} <strong>{reviewKindLabels[item.kind]}</strong>{item.sensitive ? " (restricted)" : ""}
        <p>{item.title}. {item.detail}</p>
        {item.roommateRequestId && !item.acknowledged ? <form ref={edits.gone(`roommate:${item.key}`)} onChange={edits.track(`roommate:${item.key}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const formElement = event.currentTarget;
          const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
          const reason = String(new FormData(formElement).get("reason") ?? "");
          void run(() => call(`${base}/roommates`, "POST", { action: submitter?.value ?? "decline", requestId: item.roommateRequestId, reason, ...(submitter?.value === "approve" ? {} : { emailReason: true }) }), "Roommate request updated.").then((ok) => {
            if (ok) { formElement.reset(); edits.clear(`roommate:${item.key}`); }
          });
        }}>
          <label>Reason <input name="reason" required maxLength={300} /></label>
          <span className="field-hint">If you decline, this is emailed to the person who asked. No medical details.</span>
          <button type="submit" className="secondary-button" value="approve" disabled={busy || item.kind !== "ONE_SIDED_ROOMMATE"}>Approve as mutual</button>
          <button type="submit" className="secondary-button" value="decline" disabled={busy}>Decline</button>
        </form> : null}
        {!item.acknowledged ? <form ref={edits.gone(`ack:${item.key}`)} onChange={edits.track(`ack:${item.key}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const formElement = event.currentTarget;
          // A restricted item keeps no typed note.
          const note = item.sensitive ? "Acknowledged" : String(new FormData(formElement).get("note") ?? "");
          void run(() => call(`${base}/requests`, "POST", { action: "acknowledge", itemKey: item.key, fingerprint: item.fingerprint, note }), "Acknowledged.").then((ok) => {
            if (ok) { formElement.reset(); edits.clear(`ack:${item.key}`); }
          });
        }}>
          {item.sensitive ? null : <><label>Note <input name="note" required maxLength={300} /></label><span className="field-hint">No medical details.</span></>}
          <button type="submit" className="secondary-button" disabled={busy}>Acknowledge</button>
        </form> : null}
      </li>)}</ul>}
    </section>

    <section className="panel" aria-labelledby="lodging-requests-table">
      <h3 id="lodging-requests-table">Requests ({view.requests.length})</h3>
      {view.requests.length === 0 ? <p>No one has asked for lodging yet.</p> : <div className="table-wrap">{requestSort.note}<table className={`report-table report-table-auto table-cards table-cards-max ${labels.requestsTable}`} role="table">
        <thead role="rowgroup"><tr role="row">
          {requestSort.header("registration", "Registration")}{requestSort.header("type", "Type")}{requestSort.header("nights", "Nights")}{requestSort.header("people", "People")}{requestSort.header("rooms", "Rooms")}
          {view.canSeeSensitive ? fullSort.header("ground", "Ground floor") : null}{view.canSeeSensitive ? fullSort.header("accessible", "Accessible room") : null}
          {requestSort.header("private", "Private room")}{requestSort.header("household", "Household")}<th role="columnheader" scope="col">Roommates</th>{requestSort.header("version", "Version")}<th role="columnheader" scope="col"><span className="sr-only">Change</span></th>
        </tr></thead>
        <tbody role="rowgroup">{requestSort.rows.map((request) => <RequestRow key={request.requestId} request={request} view={view} base={base} busy={busy} run={run} />)}</tbody>
      </table></div>}
    </section>

    <section className="panel" aria-labelledby="lodging-rules">
      <h3 id="lodging-rules">Keep together, split and keep apart</h3>
      <p>Everyone on one registration is kept together by default. A minor is kept with their declared responsible adult automatically. Staff rules below add to that; each keeps who made it, why, and when it applied.</p>
      {view.derivedGroups.length > 0 ? <ul>{view.derivedGroups.map((group, index) => <li key={index}>{group.minor} is kept with {group.adult} (responsible adult, system rule, since {group.since.slice(0, 10)}).</li>)}</ul> : null}
      {activeRules.length === 0 ? <p>No staff rules.</p> : <ul>{activeRules.map((rule) => <li key={rule.id}>
        <strong>{lodgingRuleKindLabels[rule.kind]}</strong>: {rule.personA}{rule.personB ? ` and ${rule.personB}` : ""}
        {rule.effectiveFrom || rule.effectiveUntil ? ` (${rule.effectiveFrom ?? "start"} to ${rule.effectiveUntil ?? "end"})` : ""}. Reason: {rule.reason}. Added {rule.createdAt.slice(0, 10)}.
        <form ref={edits.gone(`end:${rule.id}`)} onChange={edits.track(`end:${rule.id}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          const formElement = event.currentTarget;
          const reason = String(new FormData(formElement).get("reason") ?? "");
          void run(() => call(`${base}/rules`, "POST", { action: "end", ruleId: rule.id, reason }), "Rule ended.").then((ok) => {
            if (ok) { formElement.reset(); edits.clear(`end:${rule.id}`); }
          });
        }}>
          <label>Reason for ending <input name="reason" required maxLength={300} /></label>
          <span className="field-hint">No medical details.</span>
          <button type="submit" className="secondary-button" disabled={busy}>End rule</button>
        </form>
      </li>)}</ul>}
      {view.rules.some((rule) => rule.ended) ? <details>
        <summary>Ended rules ({view.rules.filter((rule) => rule.ended).length})</summary>
        <ul>{view.rules.filter((rule) => rule.ended).map((rule) => <li key={rule.id}>{lodgingRuleKindLabels[rule.kind]}: {rule.personA}{rule.personB ? ` and ${rule.personB}` : ""}. Reason: {rule.reason}. Ended: {rule.endReason}.</li>)}</ul>
      </details> : null}
      <form onChange={edits.track("addRule")} onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const formElement = event.currentTarget;
        const form = new FormData(formElement);
        const text = (name: string) => { const value = String(form.get(name) ?? "").trim(); return value === "" ? null : value; };
        const kind = String(form.get("kind"));
        void run(() => call(`${base}/rules`, "POST", {
          action: "create",
          rule: { kind, personAId: text("personAId"), personBId: kind === "SPLIT_HOUSEHOLD" ? null : text("personBId"), reason: text("reason") ?? "", effectiveFrom: text("effectiveFrom"), effectiveUntil: text("effectiveUntil") },
        }), "Rule added.").then((ok) => {
          if (ok) { formElement.reset(); edits.clear("addRule"); }
        });
      }}>
        <label className={labels.fit}>Rule <select name="kind">{lodgingRuleKinds.map((kind) => <option key={kind} value={kind}>{lodgingRuleKindLabels[kind]}</option>)}</select></label>
        <label className={labels.fit}>Person <select name="personAId" required>{view.people.map((person) => <option key={person.personId} value={person.personId}>{person.name} ({person.registration})</option>)}</select></label>
        <label className={labels.fit}>Other person (not for a split) <select name="personBId"><option value="">None</option>{view.people.map((person) => <option key={person.personId} value={person.personId}>{person.name} ({person.registration})</option>)}</select></label>
        <label>First night <input type="date" name="effectiveFrom" /></label>
        <label>Last night <input type="date" name="effectiveUntil" /></label>
        <label>Reason <input name="reason" required maxLength={300} /></label>
        <span className="field-hint">No medical details.</span>
        <button className="primary-button" type="submit" disabled={busy || view.people.length === 0}>Add rule</button>
      </form>
    </section>
  </div>;
}

function RequestRow({ request, view, base, busy, run }: { request: StaffLodgingRequestView; view: StaffLodgingRequestsView; base: string; busy: boolean; run: Run }) {
  const [open, setOpen] = useState(false);
  // Typed work in this request's change form and roommate-withdraw reasons: any field off its starting value. A save, closing the
  // details, or a form leaving the page clears it; a failed save keeps what was typed (#1468).
  const edits = useEditedForms();
  useUnsavedChangesGuard(edits.dirty);
  const mutual = request.roommates.filter((row) => row.direction === "OUT" && row.status === "MUTUAL").length;
  const waiting = request.roommates.filter((row) => row.direction === "OUT" && row.status === "ONE_SIDED").length;
  return <>
    <tr role="row">
      <th role="rowheader" scope="row">{request.registration}{request.afterDeadline ? " (changed after the deadline)" : ""}</th>
      <td {...cardCell("Type")}>{request.category ? lodgingCategoryLabels[request.category] : "No preference"}</td>
      <td {...cardCell("Nights")}>{request.firstNight ? `${request.firstNight} to ${request.lastNight}` : "Whole event"}</td>
      <td {...cardCell("People")}>{request.partySize}</td>
      <td {...cardCell("Rooms")}>{request.category ? request.roomCount : "—"}{request.bringsExtraBedding ? " (bringing sleeping bags or air mattresses)" : ""}</td>
      {view.canSeeSensitive ? <td {...cardCell("Ground floor")}>{request.groundFloorNeeded ? "Yes" : "No"}</td> : null}
      {view.canSeeSensitive ? <td {...cardCell("Accessible room")}>{request.accessibleRoomNeeded ? "Yes" : "No"}</td> : null}
      <td {...cardCell("Private room")}>{request.privateRoomRequested ? "Yes" : "No"}</td>
      <td {...cardCell("Household")}>{request.householdPreference === "TOGETHER" ? "Together" : "Flexible"}</td>
      <td {...cardCell("Roommates")}>{mutual} mutual, {waiting} waiting</td>
      <td {...cardCell("Version")}>{request.version}</td>
      <td {...cardCell(null)}><button type="button" className={`secondary-button ${labels.nowrap}`} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Close" : "Details"}<span className="sr-only"> for {request.registration}</span></button></td>
    </tr>
    {open ? <tr role="row"><td colSpan={view.canSeeSensitive ? 12 : 10} role="cell">
      <h4>History ({request.history.length} version{request.history.length === 1 ? "" : "s"})</h4>
      <ul>{request.history.map((entry) => <li key={entry.version}>Version {entry.version}, {entry.at.slice(0, 10)}, by {entry.source.toLowerCase().replace("_", " ")}: {entry.category ? lodgingCategoryLabels[entry.category] : "no preference"}{entry.reason ? `. Reason: ${entry.reason}` : ""}{entry.afterDeadline ? " (after the deadline)" : ""}</li>)}</ul>
      {request.roommates.length > 0 ? <>
        <h4>Roommate requests</h4>
        <ul>{request.roommates.map((row) => <li key={row.id}>{row.direction === "OUT" ? "Asked to room with" : "Asked for by"} {row.other}{row.fromPerson || row.targetPerson ? ` (${[row.fromPerson, row.targetPerson].filter(Boolean).join(" and ")})` : ""}: {row.status === "MUTUAL" ? `mutual (${(row.basis ?? "").toLowerCase().replaceAll("_", " ")})` : row.status === "ONE_SIDED" ? "waiting for the other side" : row.status.toLowerCase()}.
          {row.status === "ONE_SIDED" || row.status === "MUTUAL" ? <form ref={edits.gone(`withdraw:${row.id}`)} onChange={edits.track(`withdraw:${row.id}`)} onSubmit={(event: FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            const formElement = event.currentTarget;
            const reason = String(new FormData(formElement).get("reason") ?? "");
            void run(() => call(`${base}/roommates`, "POST", { action: "withdraw", requestId: row.id, reason, emailReason: true }), "Roommate request withdrawn.").then((ok) => {
              if (ok) { formElement.reset(); edits.clear(`withdraw:${row.id}`); }
            });
          }}>
            <label>Reason <input name="reason" required maxLength={300} /></label>
            <span className="field-hint">Emailed to the person who asked. No medical details.</span>
            <button type="submit" className="secondary-button" disabled={busy}>Withdraw</button>
          </form> : null}
        </li>)}</ul>
      </> : null}
      {request.churchSponsored ? <p role="note" className="usage-note"><strong>Church-sponsored registration.</strong> {CHURCH_SHARE_AUTOMATIC} Record only the registrant&apos;s share in Payments.</p> : null}
      <h4>Change this request (staff)</h4>
      <form className={labels.stack} ref={edits.gone("change")} onChange={edits.track("change")} onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        const formElement = event.currentTarget;
        const form = new FormData(formElement);
        const text = (name: string) => { const value = String(form.get(name) ?? "").trim(); return value === "" ? null : value; };
        void run(() => call(`${base}/requests/${request.registrationId}`, "PUT", {
          category: text("category"),
          firstNight: text("firstNight"),
          lastNight: text("lastNight"),
          partySize: Number(form.get("partySize")),
          ...(Number(form.get("roomCount")) ? { roomCount: Number(form.get("roomCount")) } : {}),
          privateRoomRequested: form.get("privateRoomRequested") === "on",
          householdPreference: form.get("householdPreference"),
          ...(view.canSeeSensitive ? { groundFloorNeeded: form.get("groundFloorNeeded") === "on", accessibleRoomNeeded: form.get("accessibleRoomNeeded") === "on" } : {}),
          reason: text("reason") ?? "",
        }), savedMessage()).then((ok) => {
          if (ok) {
            // The saved values become the form's defaults when the view refreshes; only the typed reason is cleared here.
            const reason = formElement.elements.namedItem("reason");
            if (reason instanceof HTMLInputElement) reason.value = "";
            edits.clear("change");
          }
        });
      }}>
        <label className={labels.fit}>Type <select name="category" defaultValue={request.category ?? ""}><option value="">No preference</option>{lodgingCategories.map((category) => <option key={category} value={category}>{lodgingCategoryLabels[category]}</option>)}</select></label>
        <label>First night <input type="date" name="firstNight" defaultValue={request.firstNight ?? ""} /></label>
        <label>Last night <input type="date" name="lastNight" defaultValue={request.lastNight ?? ""} /></label>
        <label>People <input type="number" name="partySize" min={1} max={100} defaultValue={request.partySize} required /></label>
        <label>Rooms <input type="number" name="roomCount" min={1} max={100} defaultValue={request.roomCount} /></label>
        {request.openChange ? <p className="field-hint" role="note">The registrant asked for: {request.openChange.category ? lodgingCategoryLabels[request.openChange.category] : "no preference"}, {request.openChange.partySize} {request.openChange.partySize === 1 ? "person" : "people"}{request.openChange.category ? `, ${request.openChange.roomCount} ${request.openChange.roomCount === 1 ? "room" : "rooms"}` : ""}{request.openChange.bringsExtraBedding ? ", bringing sleeping bags or air mattresses" : ""}. The fields below start from the current request.</p> : null}
        <label><input type="checkbox" name="privateRoomRequested" defaultChecked={request.privateRoomRequested} /> Private room</label>
        <label>Household <select name="householdPreference" defaultValue={request.householdPreference}><option value="TOGETHER">Together</option><option value="FLEXIBLE">Flexible</option></select></label>
        {view.canSeeSensitive ? <>
          <label><input type="checkbox" name="groundFloorNeeded" defaultChecked={request.groundFloorNeeded} /> Ground floor needed</label>
          <label><input type="checkbox" name="accessibleRoomNeeded" defaultChecked={request.accessibleRoomNeeded} /> Accessible room needed</label>
        </> : null}
        <label>Reason <input name="reason" required maxLength={300} /></label>
        <span className="field-hint">No medical details.</span>
        <SubmitButton label="Save change" submitting={busy} submittingLabel="Saving…" />
      </form>
    </td></tr> : null}
  </>;
}
