import "server-only";

import { randomUUID } from "node:crypto";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { escapeHtml } from "@/modules/communications/email-html";
import { AccountEmailNotConfiguredError, getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { EMAIL_PALETTE } from "@/modules/communications/email-layout";
import { loadBranding } from "@/modules/system-admin/branding";
import type { BlockBuilderActor } from "@/modules/content-blocks/access";
import { checkBlockDocument } from "@/modules/content-blocks/block-send-check";
import { loadBlockEmailContext } from "@/modules/content-blocks/draft-preview";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { getDraft, STAFF_DRAFT_SCOPE, type DraftScope } from "@/modules/content-blocks/drafts";
import { renderBlockEmailBody } from "@/modules/content-blocks/email-render";

export const TEST_SEND_ACTION = "MESSAGE_DRAFT_TEST_SENT";
/** One person may send this many tests an hour. A test goes to their own address only, so this is a courtesy limit. */
export const TEST_SENDS_PER_HOUR = 10;

const TEST_NOTE = "This is a test of a saved email draft, sent to you only. When an email goes to real people, each one also gets their own unsubscribe link and the reason they got it.";

/**
 * Sends the saved copy of a draft to the signed-in staff member's own address, and nowhere else. The address comes from
 * the signed-in account, never from the request, and there is no way to name another. The message goes through the
 * outbox, so the provider, sender and address suppression are the same as real mail; if the address is suppressed it
 * is not sent. A draft with Send Check errors is not sent. The subject starts with "[Test]".
 */
export async function sendDraftTest(actor: BlockBuilderActor, draftId: string) {
  return sendScopedDraftTest(STAFF_DRAFT_SCOPE, { kind: "user", id: actor.id, email: actor.email, displayName: actor.displayName }, draftId);
}

/** Who a test goes to: the signed-in person's own address, taken from their account, never from a request. */
export type DraftTester = { kind: "user" | "account"; id: string; email: string; displayName: string };

/**
 * The same test send for any scope (#2190). The draft is looked up inside the scope, so a club's leader can test only
 * their own club's drafts and staff only staff drafts. The hourly limit counts this person's tests whichever scope.
 */
export async function sendScopedDraftTest(scope: DraftScope, actor: DraftTester, draftId: string) {
  const draft = await getDraft(scope, draftId);
  if (!draft) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  if (!isAccountEmailConfigured()) {
    throw new MessageDraftError("EMAIL_NOT_CONFIGURED", "Email sending is not set up on this site yet, so a test cannot be sent. Ask a system administrator to set it up.");
  }
  const context = await loadBlockEmailContext({ subject: draft.subject, preheader: draft.preheader });
  const errors = checkBlockDocument(draft.document, context).filter((issue) => issue.level === "error");
  if (errors.length > 0) {
    throw new MessageDraftError("NOT_READY", `Fix the Send Check errors first. ${errors[0].message}`);
  }
  const prisma = getPrisma();
  // Counted from the outbox itself, so a test that was queued always counts, whether or not its audit entry was written.
  const recent = await prisma.messageOutbox.count({
    where: {
      templateKey: "BLOCK_EMAIL_TEST",
      metadata: { path: [actor.kind === "user" ? "testedByUserId" : "testedByAccountId"], equals: actor.id },
      createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
    },
  });
  if (recent >= TEST_SENDS_PER_HOUR) {
    throw new MessageDraftError("TEST_LIMIT", `You have sent ${TEST_SENDS_PER_HOUR} tests in the last hour. Try again later.`);
  }

  const { bodyHtml, bodyText, footerLines } = renderBlockEmailBody(draft.document, context);
  const P = EMAIL_PALETTE.light;
  const note = `<p class="em-muted" style="margin:0 0 16px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:${P.muted};">${escapeHtml(TEST_NOTE)}</p>`;
  const footer = footerLines.map((line) => `<p class="em-muted" style="margin:0 0 8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:${P.muted};">${escapeHtml(line)}</p>`).join("");
  const text = [TEST_NOTE, bodyText, ...(footerLines.length ? ["--", ...footerLines] : [])].filter(Boolean).join("\n\n");

  const branding = await loadBranding();
  const sender = getAccountEmailSender(branding);
  const to = actor.email.trim().toLowerCase();
  const message = await prisma.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: "BLOCK_EMAIL_TEST",
      recipientKind: "TEST",
      recipientEmail: to,
      recipientName: actor.displayName,
      senderNameSnapshot: sender.name,
      senderEmailSnapshot: sender.address,
      replyToEmailSnapshot: sender.replyTo,
      subjectSnapshot: `[Test] ${draft.subject.trim()}`.slice(0, 220),
      bodyTextSnapshot: text,
      bodyHtmlSnapshot: `${note}${bodyHtml}${footer}`,
      preheaderSnapshot: draft.preheader.trim() || null,
      metadata: {
        trigger: "BLOCK_EMAIL_TEST", draftId, realDelivery: true,
        ...(actor.kind === "user" ? { testedByUserId: actor.id } : { testedByAccountId: actor.id }),
        ...(scope.organizationId ? { organizationId: scope.organizationId } : {}),
      },
      idempotencyKey: `block-test:${randomUUID()}`,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  await writeAuditLog({
    ...(actor.kind === "user" ? { actorUserId: actor.id } : {}), action: TEST_SEND_ACTION, entityType: "MessageDraft", entityId: draftId,
    summary: "Sent a test of a block email draft to the sender's own address.",
    metadata: {
      messageId: message.id, blocks: draft.document.blocks.length,
      ...(actor.kind === "account" ? { actorAttendeeAccountId: actor.id } : {}),
      ...(scope.organizationId ? { organizationId: scope.organizationId } : {}),
    },
  });
  try {
    await processAccountEmailQueue({ messageIds: [message.id], limit: 1 });
  } catch (error) {
    // Queued is what matters; the outbox sweep tries again.
    if (!(error instanceof AccountEmailNotConfiguredError)) logError("A block email test could not be delivered now.", error);
  }
  return { messageId: message.id };
}
