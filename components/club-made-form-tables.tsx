"use client";

import Link from "next/link";
import { Eye } from "lucide-react";
import { CopyMadeFormButton } from "@/components/club-made-form-extras";
import { DeleteMadeFormReplyButton, PaidTick, ResendMadeFormButton, RevokeMadeFormLinkButton } from "@/components/club-made-form-actions";
import { SortOrderNote, SortableHeader, useAddressSort } from "@/components/list-sort";
import { cardCell } from "@/components/table-card-labels";
import { sortOrderText, sortRows, type SortKind, type SortState, type SortValue } from "@/lib/list-sort";
import { emailDeliveryLabel, formatDate } from "@/components/club-forms-lists";
import { madeFormLinkStateLabel, madeFormPaidByCard, madeFormPaymentLabel, type MadeFormTotal } from "@/modules/club-made-forms/domain";
import { formatCents } from "@/modules/payments/format-cents";
import type { MadeFormListRow, MadeFormTracking } from "@/modules/club-made-forms/repository";
import styles from "./club-made-form.module.css";

/** The director's club-made form lists (#2098): every form on the Forms tab, and who has answered on one form's page. */

const statusLabel = { DRAFT: "Draft", OPEN: "Sent", CLOSED: "Closed" } as const;

const LIST_COLUMNS = ["form", "status", "answered", "waiting", "expired"] as const;
type ListColumn = typeof LIST_COLUMNS[number];
const NO_LIST_SORT: SortState<ListColumn> = { key: null, dir: "asc" };
const listAccessors: Record<ListColumn, (row: MadeFormListRow) => SortValue> = {
  form: (row) => row.name,
  status: (row) => row.status,
  answered: (row) => row.counts.ANSWERED,
  waiting: (row) => row.counts.WAITING,
  expired: (row) => row.counts.EXPIRED,
};
const LIST_LABELS: Record<ListColumn, { label: string; kind: SortKind }> = {
  form: { label: "form name", kind: "text" }, status: { label: "form status", kind: "text" }, answered: { label: "answered count", kind: "number" }, waiting: { label: "waiting count", kind: "number" }, expired: { label: "expired count", kind: "number" },
};

export function MadeFormListTable({ forms, base, organizationId, sortPrefix = "madeforms" }: { forms: MadeFormListRow[]; base: string; organizationId: string; sortPrefix?: string }) {
  const sort = useAddressSort(LIST_COLUMNS, NO_LIST_SORT, undefined, sortPrefix);
  const rows = sort.key ? sortRows(forms, sort.key, sort.dir, listAccessors) : forms;
  return (
    <div className="report-table-wrap">
      {sort.key && <SortOrderNote>{sortOrderText(LIST_LABELS[sort.key].label, sort.dir, LIST_LABELS[sort.key].kind)}</SortOrderNote>}
      <table className="report-table table-cards" role="table">
        <caption className="sr-only">Club-made forms</caption>
        <thead role="rowgroup">
          <tr role="row"><SortableHeader active={sort.key === "form"} direction={sort.dir} label="Form" onSort={() => sort.toggle("form")} /><SortableHeader active={sort.key === "status"} direction={sort.dir} label="Status" onSort={() => sort.toggle("status")} /><SortableHeader active={sort.key === "answered"} direction={sort.dir} label="Answered" onSort={() => sort.toggle("answered")} /><SortableHeader active={sort.key === "waiting"} direction={sort.dir} label="Waiting" onSort={() => sort.toggle("waiting")} /><SortableHeader active={sort.key === "expired"} direction={sort.dir} label="Link expired" onSort={() => sort.toggle("expired")} /><th role="columnheader" scope="col"><span className="sr-only">Open</span></th></tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((form) => (
            <tr key={form.id} role="row">
              <th role="rowheader" scope="row">{form.name}</th>
              <td {...cardCell("Status")}>{statusLabel[form.status]}</td>
              <td {...cardCell("Answered")}>{form.counts.ANSWERED}</td>
              <td {...cardCell("Waiting")}>{form.counts.WAITING}</td>
              <td {...cardCell("Link expired")}>{form.counts.EXPIRED}</td>
              <td {...cardCell(null)}>
                <div className={styles.actions}>
                  <Link className="secondary-button" href={`${base}/made/${form.id}`}><Eye aria-hidden="true" size={13} /> Open<span className="sr-only"> {form.name}</span></Link>
                  <CopyMadeFormButton formId={form.id} formName={form.name} formsHref={base} organizationId={organizationId} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const TRACK_COLUMNS = ["name", "state", "sent", "when"] as const;
type TrackColumn = typeof TRACK_COLUMNS[number];
const NO_TRACK_SORT: SortState<TrackColumn> = { key: null, dir: "asc" };
type TrackRow = MadeFormTracking["members"][number];
const trackAccessors: Record<TrackColumn, (row: TrackRow) => SortValue> = {
  name: (row) => row.name,
  state: (row) => madeFormLinkStateLabel[row.state],
  sent: (row) => row.sentAt,
  when: (row) => row.answeredAt ?? row.withdrawnAt ?? row.expiresAt,
};
const TRACK_LABELS: Record<TrackColumn, { label: string; kind: SortKind }> = {
  name: { label: "member", kind: "text" }, state: { label: "answer status", kind: "text" }, sent: { label: "date sent", kind: "date" }, when: { label: "answered or expires date", kind: "date" },
};

export function MadeFormTrackingTable({ organizationId, formId, members, open }: { organizationId: string; formId: string; members: MadeFormTracking["members"]; open: boolean }) {
  const sort = useAddressSort(TRACK_COLUMNS, NO_TRACK_SORT, undefined, "madeanswers");
  const rows = sort.key ? sortRows(members, sort.key, sort.dir, trackAccessors) : members;
  return (
    <div className="report-table-wrap">
      {sort.key && <SortOrderNote>{sortOrderText(TRACK_LABELS[sort.key].label, sort.dir, TRACK_LABELS[sort.key].kind)}</SortOrderNote>}
      <table className="report-table table-cards" role="table">
        <caption className="sr-only">Who has answered this form</caption>
        <thead role="rowgroup">
          <tr role="row"><SortableHeader active={sort.key === "name"} direction={sort.dir} label="Member" onSort={() => sort.toggle("name")} /><SortableHeader active={sort.key === "state"} direction={sort.dir} label="Status" onSort={() => sort.toggle("state")} /><SortableHeader active={sort.key === "sent"} direction={sort.dir} label="Sent" onSort={() => sort.toggle("sent")} /><SortableHeader active={sort.key === "when"} direction={sort.dir} label="Answered or expires" onSort={() => sort.toggle("when")} /><th role="columnheader" scope="col">Email</th><th role="columnheader" scope="col"><span className="sr-only">Actions</span></th></tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((row) => (
            <tr key={row.memberId} role="row">
              <th role="rowheader" scope="row" translate="no">{row.name}</th>
              <td {...cardCell("Status")}>{madeFormLinkStateLabel[row.state]}</td>
              <td {...cardCell("Sent")}>{formatDate(row.sentAt)}</td>
              <td {...cardCell("Answered or expires")}>{row.state === "ANSWERED" ? `Answered ${formatDate(row.answeredAt)}` : row.withdrawnAt ? `Withdrawn ${formatDate(row.withdrawnAt)}` : row.state === "EXPIRED" ? `Expired ${formatDate(row.expiresAt)}` : `Expires ${formatDate(row.expiresAt)}`}</td>
              <td {...cardCell("Email")}>{emailDeliveryLabel[row.delivery]}</td>
              <td {...cardCell(null)}>
                <div className={styles.actions}>
                  {open && row.state !== "ANSWERED" && <ResendMadeFormButton formId={formId} memberId={row.memberId} name={row.name} organizationId={organizationId} />}
                  {open && row.canRevoke && <RevokeMadeFormLinkButton formId={formId} linkId={row.linkId} name={row.name} organizationId={organizationId} />}
                  {row.reply && !madeFormPaidByCard(row.reply.payment) && <DeleteMadeFormReplyButton formId={formId} markedPaid={row.reply.paidAt !== null} name={row.name} organizationId={organizationId} replyId={row.reply.id} />}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Totals for each yes/no and choice question. */
export function MadeFormTotals({ totals }: { totals: MadeFormTotal[] }) {
  return (
    <ul className={styles.totals} data-testid="made-form-totals">
      {totals.map((total) => (
        <li className={styles.totalBlock} key={total.key}>
          <strong>{total.label}</strong>
          <small className="field-help">{total.answered} answered</small>
          {total.counts.map((count) => <span className={styles.totalCount} key={count.option}><span>{count.option}</span><strong>{count.count}</strong></span>)}
        </li>
      ))}
    </ul>
  );
}

/**
 * Each reply's answers, with the Paid tick. On a form with a fee (#2100) each reply also says what was owed and how it stands:
 * paid by card (and refunded, if the club refunded it), paid by hand or unpaid. A reply paid by card has no tick: the money is
 * in the club's account, and a refund is made there. A form with no fee shows exactly what it showed before.
 */
export function MadeFormReplies({ organizationId, formId, members, hasFee = false }: { organizationId: string; formId: string; members: MadeFormTracking["members"]; hasFee?: boolean }) {
  const answered = members.filter((member) => member.reply);
  return (
    <div className="form-stack" data-testid="made-form-replies">
      {answered.map((member) => member.reply && (
        <article className={styles.reply} key={member.memberId}>
          <div className={styles.replyHead}>
            <h3 translate="no">{member.name}</h3>
            {hasFee && (
              <small className="field-help" data-testid="made-form-payment">
                {member.reply.feeCents === 0 ? "Nothing owed" : <>{member.reply.feeCents !== null && `${formatCents(member.reply.feeCents)} owed. `}{madeFormPaymentLabel[member.reply.payment]}</>}
              </small>
            )}
            {!(hasFee && (madeFormPaidByCard(member.reply.payment) || member.reply.feeCents === 0)) && (
              <PaidTick closesCardCharge={member.reply.payment === "CARD_PENDING"} formId={formId} name={member.name} organizationId={organizationId} paid={member.reply.paidAt !== null} replyId={member.reply.id} />
            )}
            {!madeFormPaidByCard(member.reply.payment) && <DeleteMadeFormReplyButton formId={formId} markedPaid={member.reply.paidAt !== null} name={member.name} organizationId={organizationId} replyId={member.reply.id} />}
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
  );
}
