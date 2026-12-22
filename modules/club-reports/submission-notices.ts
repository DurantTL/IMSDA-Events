import "server-only";

import type { Prisma } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { CONFERENCE_TIME_ZONE } from "@/modules/calendar/conference-format";
import { conferenceHour } from "@/modules/club-calendar/domain";
import { parseAlertRecipients } from "@/modules/club-forms/alert-recipients";
import { isOnTime } from "@/modules/club-reports/domain";
import {
  SUBMISSION_NOTICE_HOUR,
  dueThisMorning,
  submissionSummaryEmail,
  type SubmittedRecordLine,
} from "@/modules/club-reports/submission-notices-domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { calendarDateInEventTimeZone } from "@/modules/events/lifecycle";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Tells the conference office which Monthly Records came in: one email each morning to the addresses a Clubs
 * Administrator typed, only on days something was submitted. No addresses (the start) means nothing is queued or sent.
 *
 * A club's submit writes or refreshes that record's one waiting `MonthlyReportNotice` row in the same transaction. The sweep
 * claims the day on the setting row and stamps the listed rows `sentAt` in the transaction that queues the email, so there
 * is at most one summary per conference date and a second or concurrent run queues nothing.
 */

const SETTING_ID = "monthly-report-notices";

export class SubmissionNoticeError extends Error {}

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;

async function savedRecipients(client: Client) {
  const row = await client.monthlyReportNoticeSetting.findUnique({ where: { id: SETTING_ID }, select: { recipients: true } });
  return row?.recipients ?? [];
}

export async function getSubmissionNoticeRecipients() {
  return savedRecipients(getPrisma());
}

/** Inside the club's submit transaction. Nothing is kept while no address is set, so turning it on sends no backlog. */
export async function noteRecordSubmitted(tx: Prisma.TransactionClient, input: { reportId: string; resubmitted: boolean; now: Date }) {
  if ((await savedRecipients(tx)).length === 0) return;
  // A record already waiting is judged by its latest submit; it stays "new" if it was never listed.
  const waiting = await tx.monthlyReportNotice.updateMany({ where: { reportId: input.reportId, sentAt: null }, data: { submittedAt: input.now } });
  if (waiting.count > 0) return;
  await tx.monthlyReportNotice.create({ data: { reportId: input.reportId, resubmitted: input.resubmitted, submittedAt: input.now } });
}

/** The caller has passed `requireClubsAdministration()`. An empty list turns the summary off. The audit holds counts only. */
export async function setSubmissionNoticeRecipients(raw: string, actorUserId: string) {
  return getPrisma().$transaction(async (tx) => {
    const stored = await savedRecipients(tx);
    const parsed = parseAlertRecipients(raw, stored);
    if (!parsed.ok) throw new SubmissionNoticeError(parsed.message);
    await tx.monthlyReportNoticeSetting.upsert({
      where: { id: SETTING_ID },
      update: { recipients: parsed.emails, updatedByUserId: actorUserId },
      create: { id: SETTING_ID, recipients: parsed.emails, updatedByUserId: actorUserId },
    });
    // Also when turning it on: a submit that raced an earlier turn-off must not come back as a backlog.
    if (parsed.emails.length === 0 || stored.length === 0) await tx.monthlyReportNotice.deleteMany({ where: { sentAt: null } });
    await writeAuditLog({
      actorUserId,
      action: "MONTHLY_REPORT_NOTICE_RECIPIENTS_UPDATED",
      entityType: "MonthlyReportNoticeSetting",
      entityId: SETTING_ID,
      summary: parsed.emails.length === 0 ? "Turned off the Monthly Record submission summary." : "Changed who gets the Monthly Record submission summary.",
      metadata: { previousRecipientCount: stored.length, newRecipientCount: parsed.emails.length },
    }, tx);
    return { recipients: parsed.emails };
  });
}

export type SubmissionNoticeResult = {
  status: "NO_RECIPIENTS" | "NOT_DUE" | "EMAIL_NOT_CONFIGURED" | "RAN";
  /** Records listed in the summary this run queued. */
  records: number;
  queued: number;
  delivered: number;
};

export async function sendDueSubmissionSummary(options: { now?: Date } = {}): Promise<SubmissionNoticeResult> {
  const now = options.now ?? new Date();
  const result: SubmissionNoticeResult = { status: "RAN", records: 0, queued: 0, delivered: 0 };
  const prisma = getPrisma();
  if ((await savedRecipients(prisma)).length === 0) return { ...result, status: "NO_RECIPIENTS" };
  if (conferenceHour(now) < SUBMISSION_NOTICE_HOUR) return { ...result, status: "NOT_DUE" };
  if (!isAccountEmailConfigured()) return { ...result, status: "EMAIL_NOT_CONFIGURED" };

  const today = calendarDateInEventTimeZone(now, CONFERENCE_TIME_ZONE);
  const sender = getAccountEmailSender(await loadBranding());
  const baseUrl = getServerEnv().APP_BASE_URL;

  const messageIds = await prisma.$transaction(async (tx) => {
    const recipients = await savedRecipients(tx);
    if (recipients.length === 0) return [];
    const pending = await tx.monthlyReportNotice.findMany({
      // A record reopened since it was submitted waits until the club submits it again.
      where: { sentAt: null, report: { status: "SUBMITTED" } },
      orderBy: [{ submittedAt: "asc" }, { id: "asc" }],
      select: {
        id: true, reportId: true, resubmitted: true, submittedAt: true,
        report: { select: { organizationId: true, reportMonth: true, firstSubmittedAt: true, organization: { select: { name: true } } } },
      },
    });
    const due = pending.filter((row) => dueThisMorning({ date: calendarDateInEventTimeZone(row.submittedAt, CONFERENCE_TIME_ZONE), hour: conferenceHour(row.submittedAt) }, today));
    if (due.length === 0) return [];
    // Claims today. The row lock makes an overlapping run wait, then find the day taken.
    const day = await tx.monthlyReportNoticeSetting.updateMany({
      where: { id: SETTING_ID, OR: [{ lastSummaryDate: null }, { lastSummaryDate: { not: today } }] },
      data: { lastSummaryDate: today },
    });
    if (day.count === 0) return [];
    const claimed = await tx.monthlyReportNotice.updateMany({ where: { id: { in: due.map((row) => row.id) }, sentAt: null }, data: { sentAt: now } });
    // Another run took some of them: roll back and let that run's email stand.
    if (claimed.count !== due.length) throw new Error("Monthly Record submission notices were claimed by another run.");

    const lines = new Map<string, SubmittedRecordLine>();
    for (const row of due) {
      lines.set(row.reportId, {
        organizationId: row.report.organizationId,
        clubName: row.report.organization.name,
        reportMonth: row.report.reportMonth,
        onTime: isOnTime(row.report.reportMonth, row.report.firstSubmittedAt ?? row.submittedAt),
        resubmitted: row.resubmitted,
      });
    }
    result.records = lines.size;
    const content = submissionSummaryEmail({ lines: [...lines.values()], baseUrl });
    const correlationId = randomUUID();
    const ids: string[] = [];
    for (const email of recipients) {
      const message = await tx.messageOutbox.create({
        data: {
          eventId: null,
          templateKey: "MONTHLY_REPORT_SUBMITTED_SUMMARY",
          recipientKind: "ACCOUNT",
          recipientEmail: email,
          recipientName: null,
          senderNameSnapshot: sender.name,
          senderEmailSnapshot: sender.address,
          replyToEmailSnapshot: sender.replyTo,
          subjectSnapshot: content.subject,
          bodyTextSnapshot: content.bodyText,
          metadata: { trigger: "MONTHLY_REPORT_SUBMITTED_SUMMARY", accountEmail: true, realDelivery: true, records: lines.size },
          idempotencyKey: `monthly-report-submitted:${due[0]!.id}:${email}`,
          correlationId,
          status: "PENDING",
        },
        select: { id: true },
      });
      ids.push(message.id);
    }
    await writeAuditLog({
      action: "MONTHLY_REPORT_SUBMITTED_SUMMARY_SENT",
      entityType: "MonthlyReportNoticeSetting",
      entityId: SETTING_ID,
      summary: `Sent the Monthly Record submission summary for ${today}.`,
      metadata: { records: lines.size, recipients: recipients.length },
    }, tx);
    return ids;
  }, { timeout: 30_000, maxWait: 10_000 });

  result.queued = messageIds.length;
  if (messageIds.length > 0) {
    try {
      const delivery = await processAccountEmailQueue({ messageIds, limit: Math.min(messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
      result.delivered = delivery.sentIds.length;
    } catch (error) {
      // What does not go now stays queued for the scheduled sweep.
      logError("The Monthly Record submission summary was queued but could not be delivered immediately", error);
    }
  }
  return result;
}
