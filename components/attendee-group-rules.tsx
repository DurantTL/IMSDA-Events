"use client";

import { useState } from "react";
import { EditorDialog } from "@/components/editor-dialog";
import { FormErrorSummary } from "@/components/form-error-summary";
import { FormMessage, savedMessage } from "@/components/form-message";
import { ListPager } from "@/components/list-pager";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { useConfirm } from "@/components/use-confirm";
import { fieldMessages, sendJson, useFieldErrors } from "@/components/use-field-errors";
import { useUnsavedChangesGuard } from "@/components/use-unsaved-changes-guard";
import { sortOrderText, sortRows, type SortState } from "@/lib/list-sort";
import { paginate } from "@/lib/pagination";
import { formatPersonName } from "@/lib/person-name";
import { ruleInputSchema, ruleKindText, type AttendeeView, type GroupTypeView, type RuleView, type ViolationView } from "@/modules/attendee-groups/domain";
import styles from "@/components/attendee-groups.module.css";

const PAGE_SIZE = 10;

const PROBLEM_COLUMNS = ["problem", "reason"] as const;
type ProblemColumn = (typeof PROBLEM_COLUMNS)[number];
const PROBLEM_SORT: SortState<ProblemColumn> = { key: "problem", dir: "asc" };
const problemAccessors: Record<ProblemColumn, (row: ViolationView) => string> = {
  problem: (row) => row.text,
  reason: (row) => row.overrideReason ?? "",
};
const problemWords: Record<ProblemColumn, string> = { problem: "problem", reason: "reason given" };

/** What is broken now (#89). Nothing is changed for staff; they move people or remove the rule. */
export function AttendeeGroupProblems({ violations }: { violations: ViolationView[] }) {
  const [page, setPage] = useState(1);
  const sort = useAddressSort(PROBLEM_COLUMNS, PROBLEM_SORT, () => setPage(1), "problem");
  const slice = paginate(sortRows(violations, sort.key, sort.dir, problemAccessors), page, PAGE_SIZE);
  if (violations.length === 0) return null;
  return (
    <section aria-labelledby="attendee-group-problems-heading" className={`panel page-stack ${styles.noPrint}`}>
      <h2 id="attendee-group-problems-heading">Needs attention</h2>
      <p className={styles.muted}>Move people, change the group type or remove the rule to clear these.</p>
      <div className="report-table-wrap">
        <SortOrderNote>{sortOrderText(problemWords[sort.key ?? "problem"], sort.dir)}</SortOrderNote>
        <table className="report-table table-cards" role="table">
          <caption className="sr-only">Rules and limits not met</caption>
          <thead role="rowgroup">
            <tr role="row">
              <SortableHeader active={sort.key === "problem"} direction={sort.dir} label="Problem" onSort={() => sort.toggle("problem")} />
              <SortableHeader active={sort.key === "reason"} direction={sort.dir} label="Reason given" onSort={() => sort.toggle("reason")} />
            </tr>
          </thead>
          <tbody role="rowgroup">
            {slice.items.map((row) => (
              <tr key={row.key} role="row">
                <th role="rowheader" scope="row" translate="no">{row.text}</th>
                <td {...cardCell("Reason given")} translate="no">{row.overrideReason ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListPager label="Problem pages" noun="problems" nounOne="problem" onPage={setPage} slice={slice} />
    </section>
  );
}

/** "Would like to be with" preferences not met. They are wishes, not rules: nothing has to change. */
export function AttendeeGroupPreferences({ preferences }: { preferences: ViolationView[] }) {
  const [page, setPage] = useState(1);
  const slice = paginate(sortRows(preferences, "problem", "asc", problemAccessors), page, PAGE_SIZE);
  if (preferences.length === 0) return null;
  return (
    <section aria-labelledby="attendee-group-preferences-heading" className={`panel page-stack ${styles.noPrint}`}>
      <h2 id="attendee-group-preferences-heading">Preferences not met</h2>
      <p className={styles.muted}>These are wishes, not rules. Move people if you can.</p>
      <ul className={styles.history}>
        {slice.items.map((row) => <li key={row.key} translate="no">{row.text}</li>)}
      </ul>
      <ListPager label="Preference pages" noun="preferences" nounOne="preference" onPage={setPage} slice={slice} />
    </section>
  );
}

const RULE_COLUMNS = ["first", "second", "kind", "where"] as const;
type RuleColumn = (typeof RULE_COLUMNS)[number];
const RULE_SORT: SortState<RuleColumn> = { key: "first", dir: "asc" };
const ruleWords: Record<RuleColumn, string> = { first: "first person", second: "second person", kind: "rule", where: "where it applies" };

/** Keep-together and keep-apart rules for one group type and for every type (#89). The server checks who may remove one. */
export function AttendeeGroupRules({ base, type, types, rules, attendees, canConfigure, onChanged }: {
  base: string;
  type: GroupTypeView;
  types: GroupTypeView[];
  rules: RuleView[];
  attendees: AttendeeView[];
  canConfigure: boolean;
  onChanged: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [page, setPage] = useState(1);
  const sort = useAddressSort(RULE_COLUMNS, RULE_SORT, () => setPage(1), "rule");
  const { confirm, confirmDialog } = useConfirm();
  useUnsavedChangesGuard(dirty);

  const where = (rule: RuleView) => (rule.groupTypeId ? types.find((row) => row.id === rule.groupTypeId)?.name ?? "" : "Every group type");
  const rows = sortRows(rules.filter((rule) => rule.groupTypeId === null || rule.groupTypeId === type.id), sort.key, sort.dir, {
    first: (rule: RuleView) => rule.firstName,
    second: (rule: RuleView) => rule.secondName,
    kind: (rule: RuleView) => ruleKindText(rule.kind),
    where,
  });
  const slice = paginate(rows, page, PAGE_SIZE);

  async function requestClose() {
    if (dirty && !(await confirm({ title: "Discard your changes?", body: "What you chose will be lost.", confirmLabel: "Discard changes", destructive: true }))) return;
    setDirty(false);
    setOpen(false);
  }

  async function saved(brokenIn: string[]) {
    setDirty(false);
    setOpen(false);
    const already = brokenIn.length > 0 ? ` It is already broken in ${brokenIn.join(" and ")}: see Needs attention for that group type.` : "";
    setMessage({ tone: "success", text: savedMessage(`The rule was added.${already}`) });
    await onChanged();
  }

  async function remove(rule: RuleView) {
    const title = rule.kind === "WOULD_LIKE" ? "Remove this preference?" : `Remove the ${ruleKindText(rule.kind).toLowerCase()} rule?`;
    if (!(await confirm({ title, body: `${rule.firstName} and ${rule.secondName}, ${where(rule)}. Nobody is moved.`, confirmLabel: rule.kind === "WOULD_LIKE" ? "Remove preference" : "Remove rule", destructive: true }))) return;
    setBusy(rule.id);
    const result = await sendJson(`${base}/rules/${encodeURIComponent(rule.id)}`, "DELETE", {});
    setMessage("error" in result ? { tone: "error", text: result.error } : { tone: "success", text: savedMessage("The rule was removed.") });
    await onChanged();
    setBusy("");
  }

  return (
    <section aria-labelledby="attendee-group-rules-heading" className="panel page-stack">
      {confirmDialog}
      <h2 id="attendee-group-rules-heading">Keep together, keep apart and preferences: <span translate="no">{type.name}</span></h2>
      <div className={styles.toolbar}>
        <button className="secondary-button" disabled={attendees.length < 2} onClick={() => { setMessage(null); setDirty(false); setOpen(true); }} type="button">Add rule</button>
      </div>
      <FormMessage alwaysMounted message={message?.text ?? ""} tone={message?.tone ?? "success"} />
      {!canConfigure && rows.some((rule) => rule.kind === "KEEP_APART") && <p className={styles.muted}>Only an event administrator can override or remove a keep-apart rule. Ask one if a rule needs to change.</p>}
      {rows.length === 0 ? (
        <p className={styles.muted}>{attendees.length < 2 ? "No rules yet. You can add one once two or more people are registered." : "No rules yet. Choose Add rule to keep two people together or apart, or to note that one would like to be with another."}</p>
      ) : (
        <div className="report-table-wrap">
          <SortOrderNote>{sortOrderText(ruleWords[sort.key ?? "first"], sort.dir)}</SortOrderNote>
          <table className="report-table table-cards" role="table">
            <caption className="sr-only">Keep-together and keep-apart rules and preferences</caption>
            <thead role="rowgroup">
              <tr role="row">
                <SortableHeader active={sort.key === "first"} direction={sort.dir} label="Person" onSort={() => sort.toggle("first")} />
                <SortableHeader active={sort.key === "second"} direction={sort.dir} label="Second person" onSort={() => sort.toggle("second")} />
                <SortableHeader active={sort.key === "kind"} direction={sort.dir} label="Rule" onSort={() => sort.toggle("kind")} />
                <SortableHeader active={sort.key === "where"} direction={sort.dir} label="Applies to" onSort={() => sort.toggle("where")} />
                <th role="columnheader" scope="col"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {slice.items.map((rule) => (
                <tr key={rule.id} role="row">
                  <th role="rowheader" scope="row" translate="no">{rule.firstName}</th>
                  <td {...cardCell("Second person")} translate="no">{rule.secondName}</td>
                  <td {...cardCell("Rule")}>{ruleKindText(rule.kind)}</td>
                  <td {...cardCell("Applies to")} translate="no">{where(rule)}</td>
                  <td {...cardCell(null)}>
                    {(rule.kind !== "KEEP_APART" || canConfigure) && (
                      <div className={styles.actions}>
                        <button aria-label={`Remove ${ruleKindText(rule.kind).toLowerCase()} for ${rule.firstName} and ${rule.secondName}, ${where(rule)}`} className="secondary-button" disabled={busy === rule.id} onClick={() => void remove(rule)} type="button">Remove</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ListPager label="Rule pages" noun="rules" nounOne="rule" onPage={setPage} slice={slice} />
      {open && (
        <EditorDialog className={styles.dialog} closeLabel="Close the rule form" onRequestClose={requestClose} title="Add rule">
          <RuleForm attendees={attendees} base={base} onCancel={requestClose} onDirty={() => setDirty(true)} onSaved={saved} type={type} />
        </EditorDialog>
      )}
    </section>
  );
}

type Field = "attendeeId" | "otherAttendeeId";

function RuleForm({ base, type, attendees, onCancel, onDirty, onSaved }: {
  base: string; type: GroupTypeView; attendees: AttendeeView[]; onCancel: () => void; onDirty: () => void; onSaved: (brokenIn: string[]) => Promise<void>;
}) {
  const [chosen, setChosen] = useState<Record<Field, string>>({ attendeeId: "", otherAttendeeId: "" });
  const [kind, setKind] = useState<RuleView["kind"]>("KEEP_TOGETHER");
  const [scope, setScope] = useState(type.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { summaryRef, summaryItems, ...fields } = useFieldErrors<Field>("attendee-group-rule", { attendeeId: "Person", otherAttendeeId: "Second person" });
  const people = sortRows(attendees, "name", "asc", { name: (attendee: AttendeeView) => [attendee.lastName, attendee.firstName].join(" ") });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    const input = { ...chosen, kind, groupTypeId: scope === "" ? null : scope };
    const parsed = ruleInputSchema.safeParse(input);
    const issues = fieldMessages<Field>(parsed.success ? [] : parsed.error.issues);
    if (chosen.attendeeId && chosen.attendeeId === chosen.otherAttendeeId) issues.otherAttendeeId = "Choose a different second person.";
    if (!fields.report(issues)) return;
    setBusy(true);
    const result = await sendJson<{ brokenIn: string[] }>(`${base}/rules`, "POST", input);
    setBusy(false);
    if ("error" in result) { setError(result.error); return; }
    await onSaved(result.data.brokenIn);
  }

  const person = (key: Field, label: string) => (
    <label className={styles.field}>{label}
      <select {...fields.props(key)} onChange={(event) => { fields.changed(key); setChosen((current) => ({ ...current, [key]: event.target.value })); onDirty(); }} required value={chosen[key]}>
        <option value="">Choose a person</option>
        {people.map((attendee) => <option key={attendee.id} translate="no" value={attendee.id}>{formatPersonName(attendee, "sorted")} ({attendee.confirmationCode})</option>)}
      </select>
      {fields.message(key)}
    </label>
  );

  return (
    <form className={styles.form} noValidate onSubmit={submit}>
      {summaryItems.length > 0 && <FormErrorSummary items={summaryItems} ref={summaryRef} />}
      {person("attendeeId", "Person")}
      {person("otherAttendeeId", "Second person")}
      <label className={styles.field}>Rule
        <select onChange={(event) => { setKind(event.target.value as typeof kind); onDirty(); }} value={kind}>
          <option value="KEEP_TOGETHER">{ruleKindText("KEEP_TOGETHER")}</option>
          <option value="KEEP_APART">{ruleKindText("KEEP_APART")}</option>
          <option value="WOULD_LIKE">{ruleKindText("WOULD_LIKE")}</option>
        </select>
      </label>
      <label className={styles.field}>Applies to
        <select onChange={(event) => { setScope(event.target.value); onDirty(); }} value={scope}>
          <option value={type.id}>{type.name} only</option>
          <option value="">Every group type</option>
        </select>
      </label>
      <p className={styles.muted}>Would like to be with is a wish: it never stops anyone being added, and Fill groups tries to meet it. Only an event administrator can override or remove a keep-apart rule.</p>
      <div className={styles.actions}>
        <button className="primary-button" disabled={busy} type="submit">{busy ? "Saving…" : "Save rule"}</button>
        <button className="secondary-button" disabled={busy} onClick={onCancel} type="button">Cancel</button>
      </div>
      <FormMessage message={error} tone="error" />
    </form>
  );
}
