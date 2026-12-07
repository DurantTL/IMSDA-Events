"use client";

import Link from "next/link";
import { Eye } from "lucide-react";
import { MadeFormTotals } from "@/components/club-made-form-tables";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { formatDate } from "@/components/club-forms-lists";
import { sortOrderText, sortRows, type SortKind, type SortState, type SortValue } from "@/lib/list-sort";
import { madeFormLinkStateLabel, madeFormPaymentLabel } from "@/modules/club-made-forms/domain";
import { formatCents } from "@/modules/payments/format-cents";
import type { SharedFormRow } from "@/modules/club-made-forms/help-access";
import type { MadeFormTracking } from "@/modules/club-made-forms/repository";
import styles from "./club-made-form.module.css";

/** What a helper sees (#2099): the forms a club shared with them, and one form's answers, read only. */

const LIST_COLUMNS = ["club", "form", "shared", "ends"] as const;
type ListColumn = typeof LIST_COLUMNS[number];
const NO_LIST_SORT: SortState<ListColumn> = { key: null, dir: "asc" };
const listAccessors: Record<ListColumn, (row: SharedFormRow) => SortValue> = {
  club: (row) => row.clubName, form: (row) => row.formName, shared: (row) => row.sharedOn, ends: (row) => row.endsAt ?? "9999-12-31",
};
const LIST_LABELS: Record<ListColumn, { label: string; kind: SortKind }> = {
  club: { label: "club", kind: "text" }, form: { label: "form name", kind: "text" }, shared: { label: "date shared", kind: "date" }, ends: { label: "access end date", kind: "date" },
};

export function SharedFormsTable({ forms, base }: { forms: SharedFormRow[]; base: string }) {
  const sort = useAddressSort(LIST_COLUMNS, NO_LIST_SORT, undefined, "shared");
  const rows = sort.key ? sortRows(forms, sort.key, sort.dir, listAccessors) : forms;
  return (
    <div className="report-table-wrap">
      {sort.key && <SortOrderNote>{sortOrderText(LIST_LABELS[sort.key].label, sort.dir, LIST_LABELS[sort.key].kind)}</SortOrderNote>}
      <table className="report-table table-cards" role="table">
        <caption className="sr-only">Forms shared with you</caption>
        <thead role="rowgroup">
          <tr role="row"><SortableHeader active={sort.key === "club"} direction={sort.dir} label="Shared by" onSort={() => sort.toggle("club")} /><SortableHeader active={sort.key === "form"} direction={sort.dir} label="Form" onSort={() => sort.toggle("form")} /><SortableHeader active={sort.key === "shared"} direction={sort.dir} label="Shared on" onSort={() => sort.toggle("shared")} /><SortableHeader active={sort.key === "ends"} direction={sort.dir} label="Access ends" onSort={() => sort.toggle("ends")} /><th role="columnheader" scope="col"><span className="sr-only">Open</span></th></tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={row.formId} role="row">
              <th role="rowheader" scope="row" translate="no">{row.clubName}</th>
              <td {...cardCell("Form")}>{row.formName}</td>
              <td {...cardCell("Shared on")}>{formatDate(row.sharedOn)}</td>
              <td {...cardCell("Access ends")}>{row.endsAt ? formatDate(row.endsAt) : "When the club removes it"}</td>
              <td {...cardCell(null)}><Link className="secondary-button" href={`${base}/${encodeURIComponent(row.formId)}`}><Eye aria-hidden="true" size={13} /> Open<span className="sr-only"> {row.formName} from {row.clubName}</span></Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const MEMBER_COLUMNS = ["name", "state", "when"] as const;
type MemberColumn = typeof MEMBER_COLUMNS[number];
const NO_MEMBER_SORT: SortState<MemberColumn> = { key: null, dir: "asc" };
type MemberRow = MadeFormTracking["members"][number];
const memberAccessors: Record<MemberColumn, (row: MemberRow) => SortValue> = {
  name: (row) => row.name, state: (row) => madeFormLinkStateLabel[row.state], when: (row) => row.answeredAt ?? row.expiresAt,
};
const MEMBER_LABELS: Record<MemberColumn, { label: string; kind: SortKind }> = {
  name: { label: "member", kind: "text" }, state: { label: "answer status", kind: "text" }, when: { label: "answered or expires date", kind: "date" },
};

/** The answers page without any control: who answered, totals and each reply. Nothing here changes a record. */
export function SharedFormAnswers({ tracking }: { tracking: MadeFormTracking }) {
  const sort = useAddressSort(MEMBER_COLUMNS, NO_MEMBER_SORT, undefined, "sharedanswers");
  const rows = sort.key ? sortRows(tracking.members, sort.key, sort.dir, memberAccessors) : tracking.members;
  const answered = tracking.members.filter((member) => member.reply);
  return (
    <>
      <section aria-labelledby="shared-form-who-heading" className="public-manage-card">
        <h2 id="shared-form-who-heading">Who has answered</h2>
        <p className="field-help" data-testid="shared-form-counts">{tracking.counts.ANSWERED} answered, {tracking.counts.WAITING} waiting, {tracking.counts.EXPIRED} link expired.</p>
        {tracking.members.length === 0 ? <p className="field-help">Nothing sent yet.</p> : (
          <div className="report-table-wrap">
            {sort.key && <SortOrderNote>{sortOrderText(MEMBER_LABELS[sort.key].label, sort.dir, MEMBER_LABELS[sort.key].kind)}</SortOrderNote>}
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Who has answered this form</caption>
              <thead role="rowgroup">
                <tr role="row"><SortableHeader active={sort.key === "name"} direction={sort.dir} label="Member" onSort={() => sort.toggle("name")} /><SortableHeader active={sort.key === "state"} direction={sort.dir} label="Status" onSort={() => sort.toggle("state")} /><SortableHeader active={sort.key === "when"} direction={sort.dir} label="Answered or expires" onSort={() => sort.toggle("when")} /></tr>
              </thead>
              <tbody role="rowgroup">
                {rows.map((row) => (
                  <tr key={row.memberId} role="row">
                    <th role="rowheader" scope="row" translate="no">{row.name}</th>
                    <td {...cardCell("Status")}>{madeFormLinkStateLabel[row.state]}</td>
                    <td {...cardCell("Answered or expires")}>{row.state === "ANSWERED" ? `Answered ${formatDate(row.answeredAt)}` : row.withdrawnAt ? `Withdrawn ${formatDate(row.withdrawnAt)}` : row.state === "EXPIRED" ? `Expired ${formatDate(row.expiresAt)}` : `Expires ${formatDate(row.expiresAt)}`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {tracking.totals.length > 0 && tracking.counts.ANSWERED > 0 && (
        <section aria-labelledby="shared-form-totals-heading" className="public-manage-card">
          <h2 id="shared-form-totals-heading">Totals</h2>
          <MadeFormTotals totals={tracking.totals} />
        </section>
      )}
      {answered.length > 0 && (
        <section aria-labelledby="shared-form-replies-heading" className="public-manage-card">
          <h2 id="shared-form-replies-heading">Answers</h2>
          <div className="form-stack" data-testid="shared-form-replies">
            {answered.map((member) => member.reply && (
              <article className={styles.reply} key={member.memberId}>
                <div className={styles.replyHead}>
                  <h3 translate="no">{member.name}</h3>
                  <small className="field-help">{tracking.fee ? `${member.reply.feeCents !== null ? `${formatCents(member.reply.feeCents)} owed. ` : ""}${madeFormPaymentLabel[member.reply.payment]}` : member.reply.paid ? "Marked paid by the club" : "Not marked paid"}</small>
                </div>
                <dl className={styles.answerRows}>
                  {member.reply.rows.map((row, index) => (
                    <div className={styles.answerRow} key={index}>
                      <dt>{row.label}</dt>
                      <dd>{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </article>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
