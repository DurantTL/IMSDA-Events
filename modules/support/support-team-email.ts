import "server-only";

import { randomUUID } from "node:crypto";
import { getServerEnv } from "@/lib/env";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import type { SupportTeam } from "@/modules/support/problem-report-domain";
import { supportAssignedEmailContent } from "@/modules/support/problem-report-copy-content";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Email the people who hold the role a request is for. Nothing is sent for SYSTEM (the IT webhook covers it). What the public
 * form causes is held to one email per person per team per hour, so it cannot flood an inbox; a system administrator
 * passing one on (`passed`) is told once per request per hour. Best-effort: never throws.
 */
export async function notifySupportTeam(input: { team: SupportTeam; reportId: string; reference: string; passed?: boolean; now?: Date }): Promise<void> {
  if (input.team === "SYSTEM") return;
  try {
    if (!isAccountEmailConfigured()) return;
    const where = { revokedAt: null, user: { accountStatus: "ACTIVE" as const } };
    const select = { userId: true, user: { select: { email: true } } } as const;
    const holders = input.team === "YOUTH"
      ? await getPrisma().youthAdministratorGrant.findMany({ where, select })
      : await getPrisma().clubsAdministratorGrant.findMany({ where, select });
    if (holders.length === 0) return;
    const branding = await loadBranding();
    const sender = getAccountEmailSender(branding);
    const link = new URL("/admin/problem-reports", getServerEnv().APP_BASE_URL).toString();
    const content = supportAssignedEmailContent({ reference: input.reference, productName: branding.productName, link });
    const hour = (input.now ?? new Date()).toISOString().slice(0, 13);
    const ids: string[] = [];
    for (const holder of holders) {
      const idempotencyKey = `support-assigned:${input.passed ? `${input.reportId}:` : ""}${input.team}:${holder.userId}:${hour}`;
      try {
        if (await getPrisma().messageOutbox.findUnique({ where: { idempotencyKey }, select: { id: true } })) continue;
        const message = await getPrisma().messageOutbox.create({
          data: {
            eventId: null,
            templateKey: "SUPPORT_REQUEST_ASSIGNED",
            recipientKind: "ACCOUNT",
            recipientEmail: holder.user.email.trim().toLowerCase(),
            recipientName: null,
            senderNameSnapshot: sender.name,
            senderEmailSnapshot: sender.address,
            replyToEmailSnapshot: sender.replyTo,
            subjectSnapshot: content.subject,
            bodyTextSnapshot: content.bodyText,
            bodyHtmlSnapshot: content.bodyHtml,
            metadata: { trigger: "SUPPORT_REQUEST_ASSIGNED", reportId: input.reportId, accountEmail: true, realDelivery: true },
            idempotencyKey,
            correlationId: randomUUID(),
            status: "PENDING",
          },
          select: { id: true },
        });
        ids.push(message.id);
      } catch (error) {
        // Two sends at once can race for one key; the others still get theirs.
        logError("A support team member could not be emailed", error, { reference: input.reference });
      }
    }
    if (ids.length > 0) await processAccountEmailQueue({ messageIds: ids, limit: ids.length });
  } catch (error) {
    logError("A support team could not be emailed", error, { reference: input.reference });
  }
}
