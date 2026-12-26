import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { logError, logInfo } from "@/lib/logger";
import {
  AccountEmailNotConfiguredError,
  getAccountEmailSender,
  isAccountEmailConfigured,
} from "@/modules/communications/account-email";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { recordAlertFeedItem } from "@/modules/notifications/feed";
import { loadBranding } from "@/modules/system-admin/branding";
import type { Branding } from "@/modules/system-admin/branding-domain";
import { getPlatformSettings } from "@/modules/system-admin/platform-settings";

/**
 * Module request email (#741 slice 3). Two messages, both queued in the
 * account slice of the outbox (no event, sender from `ACCOUNT_EMAIL_*`) in the
 * same transaction as the change they announce, then delivered best-effort
 * after it commits:
 *
 * - To the conference office when a request is made. The office address is
 *   the platform settings "Support contact". Blank means no email is queued;
 *   the request still waits in the System management queue.
 * - To the requester when a system administrator decides. The decline
 *   reason goes to the requester in the body only, never into audit metadata.
 *
 * Delivery follows the deployment's account email setup: with no Resend key the
 * rows stay queued and nothing leaves the building (the local state), which is
 * also what tests read.
 */

type Outbox = Pick<Prisma.TransactionClient, "messageOutbox" | "platformSettings">;
type OutboxAndFeed = Pick<Prisma.TransactionClient, "messageOutbox" | "adminAlertFeedItem" | "platformSettings">;

/**
 * Free text (a reason, an event name) goes into a body that delivery scans for
 * `{{...}}` sentinels. Breaking up the braces means nothing a person types can
 * ever look like one. Delivery also skips sentinel handling for these templates.
 */
export function neutralizePlaceholders(value: string): string {
  return value.replaceAll("{{", "{ {").replaceAll("}}", "} }");
}

function link(path: string) {
  try {
    return new URL(path, getServerEnv().APP_BASE_URL).toString();
  } catch {
    return path;
  }
}

function sender(branding: Pick<Branding, "productName" | "defaultSenderName">) {
  try {
    return getAccountEmailSender(branding);
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) return null;
    throw error;
  }
}

export type SubmittedEmailInput = {
  requestId: string;
  eventId?: string;
  moduleTitle: string;
  eventName: string;
  requesterName: string;
  reason: string;
};

/** The office address, read before the transaction opens. Null when none is set. */
export async function conferenceOfficeAddress(): Promise<string | null> {
  const settings = await getPlatformSettings();
  return settings.supportContact?.trim() || null;
}

/**
 * `enabled` is the "Event feature requested" switch (#1016). The caller reads it before its transaction opens; this is
 * called inside one, so apart from the product's name (one keyed read of the settings row, on this client) it reads nothing. Off: the request still waits for review.
 */
export async function queueRequestSubmittedEmail(client: OutboxAndFeed, officeEmail: string | null, rawInput: SubmittedEmailInput, enabled: boolean): Promise<string[]> {
  const input = {
    ...rawInput,
    moduleTitle: neutralizePlaceholders(rawInput.moduleTitle),
    eventName: neutralizePlaceholders(rawInput.eventName),
    requesterName: neutralizePlaceholders(rawInput.requesterName),
    reason: neutralizePlaceholders(rawInput.reason),
  };
  if (!officeEmail) {
    logInfo("A module request was made but no conference office address is set in platform settings.", { requestId: input.requestId });
    return [];
  }
  if (!enabled) return [];
  const branding = await loadBranding(client);
  const from = sender(branding);
  if (!from) return [];
  const { productName } = branding;
  const message = await client.messageOutbox.create({
    data: {
      eventId: null,
      templateKey: "MODULE_REQUEST_SUBMITTED",
      recipientKind: "INTERNAL",
      recipientEmail: officeEmail,
      recipientName: null,
      senderNameSnapshot: from.name,
      senderEmailSnapshot: from.address,
      replyToEmailSnapshot: from.replyTo,
      subjectSnapshot: `Feature request: ${input.moduleTitle} for ${input.eventName}`,
      bodyTextSnapshot: [
        "An event admin asked for a feature to be turned on.",
        "",
        `Event: ${input.eventName}`,
        `Feature: ${input.moduleTitle}`,
        `Requested by: ${input.requesterName}`,
        "",
        "Why:",
        input.reason,
        "",
        "Review it in System management:",
        link("/admin/feature-requests"),
        "",
        productName,
      ].join("\n"),
      metadata: { trigger: "MODULE_REQUEST_SUBMITTED", requestId: input.requestId, ...(input.eventId ? { eventId: input.eventId } : {}), accountEmail: false, realDelivery: true },
      idempotencyKey: `module-request:${input.requestId}:submitted`,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  // The "Event feature requested" feed item (#1033), beside the email in the same transaction. The feature's own
  // title is a fixed label; the reason and the requester's name stay out.
  await recordAlertFeedItem(client, {
    notificationKey: "EVENT_MODULE_REQUESTED",
    occurrenceKey: `module-request:${input.requestId}`,
    summary: `An event admin asked for the ${input.moduleTitle} feature to be turned on.`,
    href: "/admin/feature-requests",
  });
  return [message.id];
}

export type DecidedEmailInput = {
  requestId: string;
  decision: "APPROVED" | "DECLINED";
  moduleTitle: string;
  eventId: string;
  eventName: string;
  requester: { id: string; email: string; displayName: string };
  declineReason?: string;
};

export async function queueRequestDecidedEmail(client: Outbox, rawInput: DecidedEmailInput): Promise<string[]> {
  const input = {
    ...rawInput,
    moduleTitle: neutralizePlaceholders(rawInput.moduleTitle),
    eventName: neutralizePlaceholders(rawInput.eventName),
    declineReason: rawInput.declineReason === undefined ? undefined : neutralizePlaceholders(rawInput.declineReason),
  };
  const branding = await loadBranding(client);
  const from = sender(branding);
  if (!from) return [];
  const { productName } = branding;
  const approved = input.decision === "APPROVED";
  const name = neutralizePlaceholders(input.requester.displayName.trim()) || "there";
  const message = await client.messageOutbox.create({
    data: {
      eventId: null,
      accountUserId: input.requester.id,
      templateKey: "MODULE_REQUEST_DECIDED",
      recipientKind: "ACCOUNT",
      recipientEmail: input.requester.email,
      recipientName: rawInput.requester.displayName.trim() || null,
      senderNameSnapshot: from.name,
      senderEmailSnapshot: from.address,
      replyToEmailSnapshot: from.replyTo,
      subjectSnapshot: approved
        ? `${input.moduleTitle} is now on for ${input.eventName}`
        : `Your request for ${input.moduleTitle} was declined`,
      bodyTextSnapshot: [
        `Hello ${name},`,
        "",
        approved
          ? `Your request for ${input.moduleTitle} on ${input.eventName} was approved. It is on now.`
          : `Your request for ${input.moduleTitle} on ${input.eventName} was declined.`,
        ...(approved ? [] : ["", "Reason:", input.declineReason ?? "", "", "You can ask again from the event's More page if things change."]),
        "",
        link(`/more?event=${encodeURIComponent(input.eventId)}`),
        "",
        productName,
      ].join("\n"),
      metadata: { trigger: "MODULE_REQUEST_DECIDED", requestId: input.requestId, eventId: input.eventId, decision: input.decision, accountEmail: true, realDelivery: true },
      idempotencyKey: `module-request:${input.requestId}:decided`,
      correlationId: randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  return [message.id];
}

/** Best-effort delivery after the transaction commits. Never throws; the sweep retries what fails. */
export async function deliverRequestEmails(messageIds: readonly string[]): Promise<void> {
  if (messageIds.length === 0 || !isAccountEmailConfigured()) return;
  try {
    await processAccountEmailQueue({ messageIds: [...messageIds] });
  } catch (error) {
    logError("A module request email could not be delivered now.", error, { count: messageIds.length });
  }
}
