"use client";

import Link from "next/link";
import { Eye } from "lucide-react";
import { PaidTick, ResendMadeFormButton, RevokeMadeFormLinkButton } from "@/components/club-made-form-actions";
import { cardCell } from "@/components/table-card-labels";
import { emailDeliveryLabel, formatDate } from "@/components/club-forms-lists";
import { madeFormLinkStateLabel, type MadeFormTotal } from "@/modules/club-made-forms/domain";
import type { MadeFormListRow, MadeFormTracking } from "@/modules/club-made-forms/repository";
import styles from "./club-made-form.module.css";

/** The director's club-made form lists (#2098): every form on the Forms tab, and who has answered on one form's page. */

const statusLabel = { DRAFT: "Draft", OPEN: "Sent", CLOSED: "Closed" } as const;

export function MadeFormListTable({ forms, base }: { forms: MadeFormListRow[]; base: string }) {
  return (
    <div className="report-table-wrap">
      <table className="report-table table-cards" role="table">
        <caption className="sr-only">Club-made forms</caption>
        <thead role="rowgroup">
          <tr role="row"><th role="columnheader" scope="col">Form</th><th role="columnheader" scope="col">Status</th><th role="columnheader" scope="col">Answered</th><th role="columnheader" scope="col">Waiting</th><th role="columnheader" scope="col">Link expired</th><th role="columnheader" scope="col"><span className="sr-only">Open</span></th></tr>
        </thead>
        <tbody role="rowgroup">
          {forms.map((form) => (
            <tr key={form.id} role="row">
              <th role="rowheader" scope="row" translate="no">{form.name}</th>
              <td {...cardCell("Status")}>{statusLabel[form.status]}</td>
              <td {...cardCell("Answered")}>{form.counts.ANSWERED}</td>
              <td {...cardCell("Waiting")}>{form.counts.WAITING}</td>
              <td {...cardCell("Link expired")}>{form.counts.EXPIRED}</td>
              <td {...cardCell(null)}><Link className="secondary-button" href={`${base}/made/${form.id}`}><Eye aria-hidden="true" size={13} /> Open<span className="sr-only"> {form.name}</span></Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function MadeFormTrackingTable({ organizationId, formId, members, open }: { organizationId: string; formId: string; members: MadeFormTracking["members"]; open: boolean }) {
  return (
    <div className="report-table-wrap">
      <table className="report-table table-cards" role="table">
        <caption className="sr-only">Who has answered this form</caption>
        <thead role="rowgroup">
          <tr role="row"><th role="columnheader" scope="col">Member</th><th role="columnheader" scope="col">Status</th><th role="columnheader" scope="col">Sent</th><th role="columnheader" scope="col">Answered or expires</th><th role="columnheader" scope="col">Email</th><th role="columnheader" scope="col"><span className="sr-only">Actions</span></th></tr>
        </thead>
        <tbody role="rowgroup">
          {members.map((row) => (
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
          <strong translate="no">{total.label}</strong>
          <small className="field-help">{total.answered} answered</small>
          {total.counts.map((count) => <span className={styles.totalCount} key={count.option}><span translate="no">{count.option}</span><strong>{count.count}</strong></span>)}
        </li>
      ))}
    </ul>
  );
}

/** Each reply's answers, with the Paid tick. */
export function MadeFormReplies({ organizationId, formId, members }: { organizationId: string; formId: string; members: MadeFormTracking["members"] }) {
  const answered = members.filter((member) => member.reply);
  return (
    <div className="form-stack" data-testid="made-form-replies">
      {answered.map((member) => member.reply && (
        <article className={styles.reply} key={member.memberId}>
          <div className={styles.replyHead}>
            <h3 translate="no">{member.name}</h3>
            <PaidTick formId={formId} name={member.name} organizationId={organizationId} paid={member.reply.paid} replyId={member.reply.id} />
          </div>
          <dl className={styles.answerRows}>
            {member.reply.rows.map((row, index) => (
              <div className={styles.answerRow} key={index}>
                <dt>{row.label}</dt>
                <dd translate="no">{row.value}</dd>
              </div>
            ))}
          </dl>
        </article>
      ))}
    </div>
  );
}
