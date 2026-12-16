import "server-only";

import { randomUUID } from "node:crypto";
import type { AccountTokenPurpose, Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { getPrisma } from "@/lib/prisma";
import { loadBranding } from "@/modules/system-admin/branding";
import { staffActivationDesigned } from "@/modules/communications/designed-invite-emails";
import { escapeHtml } from "@/modules/communications/email-html";
import { loadInviteContacts, type InviteContacts } from "@/modules/communications/invite-contacts";
import { NEUTRAL_ORGANIZATION_NAME, type Branding } from "@/modules/system-admin/branding-domain";
import {
  ACTIVATION_LIFETIME_MINUTES,
  RESET_LIFETIME_MINUTES,
  issueAccountTokenForUser,
  revokeAccountToken,
} from "@/modules/access/auth-service";
import { getEmailAvailability } from "@/integrations/email/provider";

/**
 * Activation and password reset email.
 *
 * These belong to a person rather than to an event, which is why they could not
 * previously use the outbox: every row had to name an event and take its sender
 * identity from that event's settings. They now travel the same path as
 * registration email — backoff, attempt history, provider events, and the
 * scheduled sweep — with `eventId` null and a sender taken from the
 * `ACCOUNT_EMAIL_*` variables.
 *
 * The body carries a sentinel, never a token. The one-time link is minted at
 * delivery, exactly as a private registration link is, so a database read never
 * yields a usable credential and a reset link's thirty minutes start when it is
 * sent rather than when it is queued.
 */

export const ACCOUNT_ACTION_LINK_SENTINEL = "{{account_action_link}}";

export type AccountEmailPurpose = AccountTokenPurpose;

export type AccountEmailSender = {
  name: string;
  address: string;
  replyTo: string | null;
};

export class AccountEmailNotConfiguredError extends Error {
  readonly code = "ACCOUNT_EMAIL_NOT_CONFIGURED";

  constructor(message: string) {
    super(message);
    this.name = "AccountEmailNotConfiguredError";
  }
}

/**
 * Whether an account email can actually leave the building. Production requires
 * both halves at startup; this exists for development, where the honest answer
 * has to be shown to the person who would otherwise wait for an email that is
 * never sent.
 */
export function isAccountEmailConfigured() {
  const env = getServerEnv();
  return Boolean(env.ACCOUNT_EMAIL_SENDER_ADDRESS)
    && getEmailAvailability().deliveryConfigured;
}

/**
 * The account email's sender. The name is `ACCOUNT_EMAIL_SENDER_NAME` when an operator set one; otherwise the central sender name from Platform settings, else the product
 * name, so pass the branding the caller already read for the message body. Called with none, the
 * name is the neutral "Events" rather than any organization's name.
 */
export function getAccountEmailSender(branding?: Pick<Branding, "productName"> & Partial<Pick<Branding, "defaultSenderName">>): AccountEmailSender {
  const env = getServerEnv();
  if (!env.ACCOUNT_EMAIL_SENDER_ADDRESS) {
    throw new AccountEmailNotConfiguredError(
      "Set ACCOUNT_EMAIL_SENDER_ADDRESS before account email can be sent.",
    );
  }
  return {
    name: env.ACCOUNT_EMAIL_SENDER_NAME ?? branding?.defaultSenderName ?? branding?.productName ?? NEUTRAL_ORGANIZATION_NAME,
    address: env.ACCOUNT_EMAIL_SENDER_ADDRESS,
    replyTo: env.ACCOUNT_EMAIL_REPLY_TO ?? null,
  };
}

function describeLifetime(minutes: number) {
  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);
    return `${days} day${days === 1 ? "" : "s"}`;
  }
  if (minutes % 60 === 0) {
    const hours = minutes / 60;
    return `${hours} hour${hours === 1 ? "" : "s"}`;
  }
  return `${minutes} minutes`;
}

export function accountEmailContent(
  purpose: AccountEmailPurpose,
  input: { displayName: string; /** The product's name from Platform settings. */ productName: string; /** The help addresses from Platform settings. */ contacts?: InviteContacts },
) {
  const name = input.displayName.trim() || "there";
  if (purpose === "ACCOUNT_ACTIVATION") {
    // A designed body with the staff overview. The text and the HTML both carry the link sentinel; delivery mints the
    // one-time link and replaces it in both, so no token is ever stored.
    const designed = staffActivationDesigned({
      product: input.productName,
      name,
      contacts: input.contacts,
      linkSentinel: ACCOUNT_ACTION_LINK_SENTINEL,
      lifetime: describeLifetime(ACTIVATION_LIFETIME_MINUTES),
    });
    return {
      templateKey: "ACCOUNT_ACTIVATION" as const,
      subject: `Set up your ${input.productName} account`,
      bodyText: designed.bodyText,
      bodyHtml: designed.bodyHtml as string | null,
    };
  }
  return {
    templateKey: "ACCOUNT_PASSWORD_RESET" as const,
    subject: `Reset your ${input.productName} password`,
    bodyHtml: null as string | null,
    bodyText: [
      `Hello ${name},`,
      "",
      `Someone asked to reset the password for this ${input.productName} account. Choose a new one here:`,
      "",
      ACCOUNT_ACTION_LINK_SENTINEL,
      "",
      `This link works once and expires in ${describeLifetime(RESET_LIFETIME_MINUTES)}.`,
      "",
      "If you did not ask for this, no action is needed — your current password still works and this link can only be used by whoever opens it first.",
      "",
      input.productName,
    ].join("\n"),
  };
}

export type EnqueuedAccountEmail = {
  messageId: string;
  purpose: AccountEmailPurpose;
};

/**
 * Queues one account email. Callers must have established that the account
 * exists and is not disabled — this does not decide who deserves a link.
 */
export async function enqueueAccountEmail(input: {
  userId: string;
  email: string;
  displayName: string;
  purpose: AccountEmailPurpose;
  correlationId?: string;
  requestKey?: string;
}): Promise<EnqueuedAccountEmail> {
  const branding = await loadBranding();
  const sender = getAccountEmailSender(branding);
  const content = accountEmailContent(input.purpose, { displayName: input.displayName, productName: branding.productName, contacts: await loadInviteContacts(getPrisma()) });
  const message = await getPrisma().messageOutbox.create({
    data: {
      eventId: null,
      accountUserId: input.userId,
      templateKey: content.templateKey,
      recipientKind: "ACCOUNT",
      recipientEmail: input.email.trim().toLowerCase(),
      recipientName: input.displayName.trim() || null,
      senderNameSnapshot: sender.name,
      senderEmailSnapshot: sender.address,
      replyToEmailSnapshot: sender.replyTo,
      subjectSnapshot: content.subject,
      bodyTextSnapshot: content.bodyText,
      bodyHtmlSnapshot: content.bodyHtml,
      metadata: {
        trigger: input.purpose === "ACCOUNT_ACTIVATION"
          ? "STAFF_INVITATION"
          : "PASSWORD_RESET_REQUESTED",
        accountEmail: true,
        realDelivery: true,
      } satisfies Prisma.InputJsonValue,
      // One row per request, not per address: a person who asks twice gets two
      // emails, and the newest link retires the previous one when it is minted.
      idempotencyKey: `account:${input.purpose}:${input.requestKey ?? randomUUID()}`,
      correlationId: input.correlationId ?? randomUUID(),
      status: "PENDING",
    },
    select: { id: true },
  });
  return { messageId: message.id, purpose: input.purpose };
}

/**
 * Mints the one-time link at delivery. Mirrors
 * `prepareEmailBodyForDelivery` for private registration links: the token is
 * created when the message is actually sent, and retired again if that attempt
 * fails definitively, so no unusable link is left live.
 */
export async function prepareAccountEmailBodyForDelivery(input: {
  messageId: string;
  accountUserId: string | null;
  templateKey: string;
  bodyText: string;
  bodyHtml?: string | null;
  now: Date;
}) {
  if (
    input.templateKey.startsWith("MODULE_REQUEST_") ||
    input.templateKey === "AREA_REVIEW_ITEMS_RETURNED" ||
    input.templateKey === "AREA_REVIEW_RESUBMITTED" ||
    !input.bodyText.includes(ACCOUNT_ACTION_LINK_SENTINEL)) {
    return { bodyText: input.bodyText, bodyHtml: input.bodyHtml ?? null };
  }
  if (!input.accountUserId) {
    throw new Error("An account message cannot mint a one-time link without an account.");
  }

  const purpose: AccountEmailPurpose = input.templateKey === "ACCOUNT_ACTIVATION"
    ? "ACCOUNT_ACTIVATION"
    : "PASSWORD_RESET";
  const issued = await issueAccountTokenForUser(input.accountUserId, {
    purpose,
    now: input.now,
  });
  const actionUrl = new URL(
    `/reset-password?token=${encodeURIComponent(issued.token)}`,
    getServerEnv().APP_BASE_URL,
  ).toString();

  return {
    bodyText: input.bodyText.replaceAll(ACCOUNT_ACTION_LINK_SENTINEL, actionUrl),
    bodyHtml: input.bodyHtml ? input.bodyHtml.replaceAll(ACCOUNT_ACTION_LINK_SENTINEL, escapeHtml(actionUrl)) : null,
    revokeOnDefinitiveFailure: async () => {
      await revokeAccountToken(issued.token, input.now);
    },
  };
}
