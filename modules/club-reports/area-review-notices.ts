import "server-only";

import type { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { areaReviewEnabledFor } from "@/modules/club-reports/area-review";
import {
  RESUBMIT_NOTICE_TEMPLATE_KEY,
  RETURN_NOTICE_DELAY_MS,
  RETURN_NOTICE_TEMPLATE_KEY,
  coordinatorRecordUrl,
  resubmittedEmail,
  resubmittedIdempotencyKey,
  returnedItemsEmail,
  returnedItemsIdempotencyKey,
  returnedRecordsUrl,
  type ReturnedItem,
} from "@/modules/club-reports/area-review-notices-domain";
import { pointItems, type PointItemKey } from "@/modules/club-reports/domain";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { areaClubWhere } from "@/modules/organizations/area-coordinator-ministries-domain";
import { coordinatorMinistriesForAccount } from "@/modules/organizations/area-coordinators";
import { directorGrantIsActive } from "@/modules/organizations/director-grants-domain";
import { loadBranding } from "@/modules/system-admin/branding";
import { randomUUID } from "node:crypto";

/**
 * The two notices of Area Coordinator review (#1701). One transactional email per action, never bulk mail:
 *
 * - Returned items go to the club's active director and deputy. The coordinator saves one item at a time, so the email
 *   waits `RETURN_NOTICE_DELAY_MS` in the outbox; items returned (or changed back to OK) in that window update the one
 *   waiting email instead of sending another, and a resubmission in that window cancels it.
 * - A resubmission after a return goes to the Area Coordinator(s) who returned items, listing the item names only.
 *
 * Both only happen while the conference switch is on for the record's club year. A failure to queue or deliver is
 * logged and never reaches the caller, so it cannot block a review or a save. Delivery goes through the account email
 * adapter, which skips suppressed (bounced or complained) addresses. The audit entries hold ids and counts, never a note.
 */

type Client = Prisma.TransactionClient | ReturnType<typeof getPrisma>;

const itemOrder = pointItems.map((item) => item.key as string);

function pendingFor(reportId: string, templateKey: string) {
  return { templateKey, status: "PENDING" as const, metadata: { path: ["reportId"], equals: reportId } };
}

/** Cancels the waiting returned-items emails for a record, in the caller's transaction: the items were resubmitted first. */
export async function cancelPendingReturnNotices(tx: Client, reportId: string) {
  const result = await tx.messageOutbox.updateMany({
    where: pendingFor(reportId, RETURN_NOTICE_TEMPLATE_KEY) as Prisma.MessageOutboxWhereInput,
    data: { status: "CANCELLED" },
  });
  return result.count;
}

/**
 * After the coordinator's decision on one item was saved (`changed`), queue or refresh the director's email. Never throws.
 * `outcome` is the decision just saved: only a return starts an email; an OK only refreshes or cancels a waiting one.
 */
export async function noteItemDecision(input: { reportId: string; outcome: "OK" | "RETURNED"; now?: Date }) {
  try {
    if (!isAccountEmailConfigured()) return;
    const now = input.now ?? new Date();
    const sender = getAccountEmailSender(await loadBranding());
    const baseUrl = getServerEnv().APP_BASE_URL;
    await getPrisma().$transaction(async (tx) => {
      // Serialises with another decision on the same record, so two saves cannot each queue their own email.
      await tx.$queryRaw`SELECT "id" FROM "ClubMonthlyReport" WHERE "id" = ${input.reportId} FOR UPDATE`;
      const report = await tx.clubMonthlyReport.findUnique({
        where: { id: input.reportId },
        select: { id: true, organizationId: true, reportMonth: true, clubYear: true, organization: { select: { name: true } } },
      });
      if (!report || !(await areaReviewEnabledFor(tx, report.clubYear))) return;
      const rows = await tx.clubMonthlyReportItemReview.findMany({
        where: { reportId: report.id, supersededAt: null, outcome: "RETURNED" },
        select: { itemKey: true, note: true },
      });
      const items: ReturnedItem[] = rows
        .map((row) => ({ itemKey: row.itemKey as PointItemKey, note: row.note }))
        .sort((a, b) => itemOrder.indexOf(a.itemKey) - itemOrder.indexOf(b.itemKey));

      const grants = await tx.clubDirectorGrant.findMany({
        where: {
          organizationId: report.organizationId,
          role: { in: ["DIRECTOR", "DEPUTY"] },
          revokedAt: null,
          effectiveFrom: { lte: now },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
          attendeeAccount: { disabledAt: null, status: "ACTIVE" },
        },
        select: { role: true, effectiveFrom: true, effectiveTo: true, revokedAt: true, attendeeAccount: { select: { displayName: true, email: true } } },
      });
      const recipients = new Map<string, string>();
      for (const grant of grants) {
        if (!directorGrantIsActive(grant, now)) continue;
        const email = grant.attendeeAccount.email.trim().toLowerCase();
        if (email && !recipients.has(email)) recipients.set(email, grant.attendeeAccount.displayName);
      }

      // A waiting email for someone who is no longer a director or deputy is stale: cancel it.
      await tx.messageOutbox.updateMany({
        where: { ...pendingFor(report.id, RETURN_NOTICE_TEMPLATE_KEY), recipientEmail: { notIn: [...recipients.keys()] } } as Prisma.MessageOutboxWhereInput,
        data: { status: "CANCELLED" },
      });

      let queued = 0;
      for (const [email, name] of recipients) {
        const waiting = await tx.messageOutbox.findFirst({
          where: { ...pendingFor(report.id, RETURN_NOTICE_TEMPLATE_KEY), recipientEmail: email } as Prisma.MessageOutboxWhereInput,
          select: { id: true },
        });
        if (items.length === 0) {
          if (waiting) await tx.messageOutbox.updateMany({ where: { id: waiting.id, status: "PENDING" }, data: { status: "CANCELLED" } });
          continue;
        }
        const content = returnedItemsEmail({ directorName: name, clubName: report.organization.name, reportMonth: report.reportMonth, items, recordsUrl: returnedRecordsUrl(baseUrl, report.organizationId) });
        if (waiting) {
          const updated = await tx.messageOutbox.updateMany({
            where: { id: waiting.id, status: "PENDING" },
            data: { subjectSnapshot: content.subject, bodyTextSnapshot: content.bodyText },
          });
          if (updated.count > 0) continue;
        }
        if (input.outcome !== "RETURNED") continue;
        await tx.messageOutbox.create({
          data: {
            eventId: null,
            templateKey: RETURN_NOTICE_TEMPLATE_KEY,
            recipientKind: "ACCOUNT",
            recipientEmail: email,
            recipientName: name.trim() || null,
            senderNameSnapshot: sender.name,
            senderEmailSnapshot: sender.address,
            replyToEmailSnapshot: sender.replyTo,
            subjectSnapshot: content.subject,
            bodyTextSnapshot: content.bodyText,
            metadata: { trigger: RETURN_NOTICE_TEMPLATE_KEY, accountEmail: true, realDelivery: true, reportId: report.id, reportMonth: report.reportMonth },
            idempotencyKey: returnedItemsIdempotencyKey(report.id, email, now),
            correlationId: randomUUID(),
            status: "PENDING",
            availableAt: new Date(now.getTime() + RETURN_NOTICE_DELAY_MS),
          },
        });
        queued += 1;
      }
      if (queued > 0) {
        await writeAuditLog({
          action: "AREA_REVIEW_RETURN_NOTICE_QUEUED",
          entityType: "ClubMonthlyReport",
          entityId: report.id,
          summary: `Queued one email to the club's director and deputy about returned Monthly Record items.`,
          metadata: { organizationId: report.organizationId, reportMonth: report.reportMonth, reportId: report.id, recipients: queued, returnedItems: items.length },
        }, tx);
      }
    });
  } catch (error) {
    logError("The returned-items email could not be queued", error, { reportId: input.reportId });
  }
}

export type ReturnedBeforeResubmit = { reportId: string; reportMonth: string; organizationId: string; itemKeys: PointItemKey[]; coordinatorAccountIds: string[] };

/**
 * Read inside the save's transaction, before the current decisions are superseded: which coordinators returned which
 * items. Null when the switch is off or nothing is returned. Also cancels a returned-items email still waiting.
 */
export async function takeReturnedBeforeResubmit(tx: Prisma.TransactionClient, report: { id: string; organizationId: string; reportMonth: string; clubYear: string }): Promise<ReturnedBeforeResubmit | null> {
  if (!(await areaReviewEnabledFor(tx, report.clubYear))) return null;
  const rows = await tx.clubMonthlyReportItemReview.findMany({
    where: { reportId: report.id, supersededAt: null, outcome: "RETURNED" },
    select: { itemKey: true, reviewedByAccountId: true },
  });
  if (rows.length === 0) return null;
  await cancelPendingReturnNotices(tx, report.id);
  const itemKeys = rows.map((row) => row.itemKey as PointItemKey).sort((a, b) => itemOrder.indexOf(a) - itemOrder.indexOf(b));
  return {
    reportId: report.id,
    reportMonth: report.reportMonth,
    organizationId: report.organizationId,
    itemKeys,
    coordinatorAccountIds: [...new Set(rows.map((row) => row.reviewedByAccountId).filter((id): id is string => Boolean(id)))],
  };
}

/** After the club's resubmission committed: one email to each coordinator who returned items. Never throws. */
export async function notifyResubmitted(returned: ReturnedBeforeResubmit | null, now = new Date()) {
  if (!returned || returned.coordinatorAccountIds.length === 0) return;
  try {
    if (!isAccountEmailConfigured()) return;
    const prisma = getPrisma();
    const sender = getAccountEmailSender(await loadBranding());
    const baseUrl = getServerEnv().APP_BASE_URL;
    const club = await prisma.organization.findUnique({ where: { id: returned.organizationId }, select: { name: true } });
    if (!club) return;
    const messageIds: string[] = [];
    for (const accountId of returned.coordinatorAccountIds) {
      try {
        const account = await prisma.attendeeAccount.findFirst({
          where: { id: accountId, disabledAt: null, status: "ACTIVE" },
          select: { displayName: true, email: true },
        });
        const email = account?.email.trim().toLowerCase();
        if (!account || !email) continue;
        // Still a coordinator of this club's ministry today; a revoked grant is not emailed.
        const ministries = await coordinatorMinistriesForAccount(accountId, now, prisma);
        if (ministries.length === 0) continue;
        const stillCovers = await prisma.organization.findFirst({ where: { id: returned.organizationId, ...areaClubWhere(ministries) }, select: { id: true } });
        if (!stillCovers) continue;
        const content = resubmittedEmail({
          coordinatorName: account.displayName,
          clubName: club.name,
          reportMonth: returned.reportMonth,
          itemKeys: returned.itemKeys,
          reviewUrl: coordinatorRecordUrl(baseUrl, returned.organizationId, returned.reportMonth),
        });
        const message = await prisma.messageOutbox.create({
          data: {
            eventId: null,
            templateKey: RESUBMIT_NOTICE_TEMPLATE_KEY,
            recipientKind: "ACCOUNT",
            recipientEmail: email,
            recipientName: account.displayName.trim() || null,
            senderNameSnapshot: sender.name,
            senderEmailSnapshot: sender.address,
            replyToEmailSnapshot: sender.replyTo,
            subjectSnapshot: content.subject,
            bodyTextSnapshot: content.bodyText,
            metadata: { trigger: RESUBMIT_NOTICE_TEMPLATE_KEY, accountEmail: true, realDelivery: true, reportId: returned.reportId, reportMonth: returned.reportMonth },
            idempotencyKey: resubmittedIdempotencyKey(returned.reportId, accountId, now),
            correlationId: randomUUID(),
            status: "PENDING",
          },
          select: { id: true },
        });
        messageIds.push(message.id);
      } catch (error) {
        logError("A resubmission email to an Area Coordinator could not be queued", error, { reportId: returned.reportId });
      }
    }
    if (messageIds.length === 0) return;
    await writeAuditLog({
      action: "AREA_REVIEW_RESUBMIT_NOTICE_QUEUED",
      entityType: "ClubMonthlyReport",
      entityId: returned.reportId,
      summary: "Queued an email to the Area Coordinator who returned Monthly Record items, because the club submitted again.",
      metadata: { organizationId: returned.organizationId, reportMonth: returned.reportMonth, reportId: returned.reportId, recipients: messageIds.length, returnedItems: returned.itemKeys.length },
    });
    try {
      await processAccountEmailQueue({ messageIds, limit: messageIds.length });
    } catch (error) {
      // Queued is what matters; the scheduled sweep delivers it.
      logError("A resubmission email was queued but not delivered immediately", error, { reportId: returned.reportId });
    }
  } catch (error) {
    logError("The resubmission email could not be queued", error, { reportId: returned.reportId });
  }
}
