import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { AccountEmailNotConfiguredError, getAccountEmailSender } from "@/modules/communications/account-email";
import { loadBranding } from "@/modules/system-admin/branding";
import { YOUTH_PARENT_LINK_DAYS } from "@/modules/youth-accounts/domain";

/**
 * The email that asks a parent to approve a youth account. The link's token is minted when the message is delivered and
 * only its hash is stored; the queued body holds a sentinel.
 */

export const YOUTH_PARENT_APPROVAL_TEMPLATE_KEY = "YOUTH_PARENT_APPROVAL" as const;
export const YOUTH_PARENT_LINK_SENTINEL = "{{youth_parent_approval_link}}";

export function youthApprovalPath(token: string) {
  return `/youth-approval/${encodeURIComponent(token)}`;
}

/** Whether the parent was actually sent this message. A missing row counts as sent. */
export async function parentMessageDelivered(client: Pick<Prisma.TransactionClient, "messageOutbox">, messageId: string | null) {
  if (!messageId) return true;
  const message = await client.messageOutbox.findUnique({ where: { id: messageId }, select: { status: true } });
  return !message || message.status === "SENT" || message.status === "CAPTURED";
}

/** Queues the email and points the account at it, so only the newest message's link works. */
export async function queueYouthParentEmail(
  client: Pick<Prisma.TransactionClient, "messageOutbox" | "platformSettings" | "youthAccount">,
  input: { youthAccountId: string; parentEmail: string; youthName: string; clubName: string; purpose?: "club-chat" },
) {
  const branding = await loadBranding(client);
  let from;
  try {
    from = getAccountEmailSender(branding);
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) return null;
    throw error;
  }
  const youthName = neutralizePlaceholders(input.youthName);
  const clubName = neutralizePlaceholders(input.clubName);
  const created = await client.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: YOUTH_PARENT_APPROVAL_TEMPLATE_KEY,
      recipientKind: "REGISTRANT",
      recipientEmail: input.parentEmail,
      recipientName: "Parent or guardian",
      senderNameSnapshot: from.name,
      senderEmailSnapshot: from.address,
      replyToEmailSnapshot: from.replyTo,
      subjectSnapshot: input.purpose === "club-chat" ? "Club group chat: your permission" : "Please approve your child's account",
      bodyTextSnapshot: (input.purpose === "club-chat" ? [
        "Hello,",
        "",
        `${youthName} of ${clubName} is asking for your permission to use club group chat.`,
        "",
        "Nothing changes unless you allow it. Read what it means, then allow it or not, with your private link:",
        "",
        YOUTH_PARENT_LINK_SENTINEL,
        "",
        "Keep this email: the same link lets you read your child's groups, withdraw permission and switch the account off.",
        "Earlier links no longer work. Please don't forward it.",
        "",
        branding.productName,
      ] : [
        "Hello,",
        "",
        `${youthName} of ${clubName} is making their own account, and gave your address as their parent or guardian.`,
        "",
        "The account can't be used unless you approve it. Approve or decline it with your private link:",
        "",
        YOUTH_PARENT_LINK_SENTINEL,
        "",
        `The link works for ${YOUTH_PARENT_LINK_DAYS} days. After you approve, keep this email: the same link switches the account off.`,
        "Please don't forward it. If you don't know this person, choose Decline or ignore this email.",
        "",
        branding.productName,
      ]).join("\n"),
      // Ids only: nothing about the child.
      metadata: { trigger: YOUTH_PARENT_APPROVAL_TEMPLATE_KEY, youthAccountId: input.youthAccountId, accountEmail: false, realDelivery: true },
      idempotencyKey: `youth-parent-approval:${input.youthAccountId}:${randomUUID()}`,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  // Normally every earlier link stops working now. For a club chat email to the same address, the last delivered link
  // keeps working until the new message has been sent.
  let previousTokenHash: string | null = null;
  if (input.purpose === "club-chat") {
    const current = await client.youthAccount.findUnique({
      where: { id: input.youthAccountId },
      select: { tokenHash: true, previousTokenHash: true, parentMessageId: true },
    });
    previousTokenHash = current && await parentMessageDelivered(client, current.parentMessageId)
      ? current.tokenHash ?? current.previousTokenHash
      : current?.previousTokenHash ?? null;
  }
  await client.youthAccount.update({
    where: { id: input.youthAccountId },
    data: { parentMessageId: created.id, tokenHash: null, previousTokenHash, linkExpiresAt: null },
  });
  return created.id;
}

/** Delivery-time preparation: mints the parent's token, stores only its hash, and swaps the sentinel for the URL. */
export async function prepareYouthParentLinkBodyForDelivery(input: { messageId: string; bodyText: string }) {
  if (!input.bodyText.includes(YOUTH_PARENT_LINK_SENTINEL)) return { bodyText: input.bodyText };
  const token = createOpaqueToken();
  const guarded = await getPrisma().youthAccount.updateMany({
    where: { parentMessageId: input.messageId },
    data: { tokenHash: hashOpaqueToken(token), linkExpiresAt: new Date(Date.now() + YOUTH_PARENT_LINK_DAYS * 86_400_000) },
  });
  if (guarded.count === 0) throw new Error("A parent approval link can't be delivered: a newer one replaced it or the account is gone.");
  const url = new URL(youthApprovalPath(token), getServerEnv().APP_BASE_URL).toString();
  return { bodyText: input.bodyText.replaceAll(YOUTH_PARENT_LINK_SENTINEL, url) };
}
