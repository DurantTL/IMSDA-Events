import "server-only";

import { randomUUID } from "node:crypto";
import type { MessageTemplateKey, Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { createOpaqueToken, hashOpaqueToken } from "@/modules/access/tokens";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { deliverClubFormSubmittedEmails } from "@/modules/club-forms/submission-alert";
import { AccountEmailNotConfiguredError, getAccountEmailSender } from "@/modules/communications/account-email";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Emails to the parent (#485): "we received it", carrying a private status link, and "not approved". The status link's
 * token is minted when the message is delivered and only its hash is stored; the queued body holds a sentinel.
 */

export const PARENT_SIGNUP_RECEIVED_TEMPLATE_KEY = "PARENT_SIGNUP_RECEIVED" as const;
export const PARENT_SIGNUP_DECLINED_TEMPLATE_KEY = "PARENT_SIGNUP_DECLINED" as const;
export const PARENT_SIGNUP_STATUS_SENTINEL = "{{parent_signup_status_link}}";

export function parentSignupStatusPath(token: string) {
  return `/parent-signup/status/${encodeURIComponent(token)}`;
}

type Client = Pick<Prisma.TransactionClient, "messageOutbox" | "platformSettings">;

async function queue(client: Client, input: { templateKey: MessageTemplateKey; email: string; name: string; subject: string; bodyText: (productName: string) => string; submissionId: string; eventId?: string; idempotencyKey: string }) {
  const branding = await loadBranding(client);
  let from;
  try {
    from = getAccountEmailSender(branding);
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) return null;
    throw error;
  }
  const created = await client.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: input.templateKey,
      recipientKind: "REGISTRANT",
      recipientEmail: input.email,
      recipientName: input.name,
      senderNameSnapshot: from.name,
      senderEmailSnapshot: from.address,
      replyToEmailSnapshot: from.replyTo,
      subjectSnapshot: input.subject,
      bodyTextSnapshot: input.bodyText(branding.productName),
      // Ids only: nothing about the child.
      metadata: { trigger: input.templateKey, submissionId: input.submissionId, ...(input.eventId ? { eventId: input.eventId } : {}), accountEmail: false, realDelivery: true },
      idempotencyKey: input.idempotencyKey,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  return created.id;
}

export function queueParentReceivedEmail(client: Client, input: { eventId?: string; submissionId: string; email: string; name: string; clubName: string; eventName: string; resend?: boolean }) {
  const clubName = neutralizePlaceholders(input.clubName);
  const eventName = neutralizePlaceholders(input.eventName);
  return queue(client, {
    templateKey: PARENT_SIGNUP_RECEIVED_TEMPLATE_KEY,
    email: input.email,
    name: input.name,
    submissionId: input.submissionId,
    eventId: input.eventId,
    idempotencyKey: `parent-signup-received:${input.submissionId}${input.resend ? `:${randomUUID()}` : ""}`,
    subject: `We received your sign-up for ${eventName}`,
    bodyText: (productName) => [
      "Hello,",
      "",
      `${clubName} has your sign-up for ${eventName}. Nothing is final yet: the club's director has to approve it.`,
      "",
      "Check the status or make a change with your private link:",
      "",
      PARENT_SIGNUP_STATUS_SENTINEL,
      "",
      "Please don't forward this email: anyone who has the link can see and change what you sent. If you didn't sign up, you can ignore it.",
      "",
      productName,
    ].join("\n"),
  });
}

/** Whether the child is still going, was taken off, or was never put on by this sign-up. */
export type ChildAttendance = "GOING" | "REMOVED" | "NOT_ADDED";

export const childAttendanceText: Record<ChildAttendance, string> = {
  GOING: "Your child is still signed up for this event, with what was approved before.",
  REMOVED: "Your child has been taken off this event.",
  NOT_ADDED: "This sign-up did not add your child to the event.",
};

export function queueParentDeclinedEmail(client: Client, input: { eventId?: string; submissionId: string; revision: number; email: string; name: string; clubName: string; eventName: string; reason: string; wasApproved: boolean; attendance: ChildAttendance }) {
  const clubName = neutralizePlaceholders(input.clubName);
  const eventName = neutralizePlaceholders(input.eventName);
  const reason = neutralizePlaceholders(input.reason);
  return queue(client, {
    templateKey: PARENT_SIGNUP_DECLINED_TEMPLATE_KEY,
    email: input.email,
    name: input.name,
    submissionId: input.submissionId,
    eventId: input.eventId,
    idempotencyKey: `parent-signup-declined:${input.submissionId}:${input.revision}:${randomUUID()}`,
    subject: `Your sign-up for ${eventName} was not approved`,
    bodyText: (productName) => [
      "Hello,",
      "",
      input.wasApproved
        ? `${clubName} did not approve your change to the sign-up for ${eventName}, or withdrew the approval.`
        : `${clubName} did not approve your sign-up for ${eventName}.`,
      "",
      childAttendanceText[input.attendance],
      ...(reason ? ["", `Reason: ${reason}`] : []),
      "",
      "Contact your club's director if you have questions.",
      "",
      productName,
    ].join("\n"),
  });
}

export async function deliverParentEmails(messageIds: ReadonlyArray<string | null>) {
  try {
    await deliverClubFormSubmittedEmails(messageIds.filter((id): id is string => Boolean(id)));
  } catch (error) {
    logError("A parent sign-up email could not be delivered now.", error);
  }
}

/** Delivery-time preparation: mints the status token, stores only its hash, and swaps the sentinel for the URL. */
export async function prepareParentStatusLinkBodyForDelivery(input: { messageId: string; bodyText: string }) {
  if (!input.bodyText.includes(PARENT_SIGNUP_STATUS_SENTINEL)) return { bodyText: input.bodyText };
  const token = createOpaqueToken();
  const guarded = await getPrisma().clubParentSubmission.updateMany({
    where: { statusMessageId: input.messageId },
    data: { statusTokenHash: hashOpaqueToken(token) },
  });
  if (guarded.count === 0) throw new Error("A parent sign-up status link can't be delivered: the sign-up no longer exists.");
  const url = new URL(parentSignupStatusPath(token), getServerEnv().APP_BASE_URL).toString();
  return { bodyText: input.bodyText.replaceAll(PARENT_SIGNUP_STATUS_SENTINEL, url) };
}
