import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getServerEnv } from "@/lib/env";
import { logError } from "@/lib/logger";
import { getPrisma } from "@/lib/prisma";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { neutralizePlaceholders } from "@/modules/club-applications/email";
import { parseAlertRecipients } from "@/modules/club-forms/alert-recipients";
import { viewerAuditFields, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { deliverClubFormSubmittedEmails } from "@/modules/club-forms/submission-alert";
import { AccountEmailNotConfiguredError, getAccountEmailSender } from "@/modules/communications/account-email";
import { madeFormsLeaderOnly } from "@/modules/club-made-forms/access";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * "A family answered" email for a club-made form (#2099), the #1017 pattern: one email per address the director listed,
 * queued after the reply has committed and never able to undo it. The email says only that someone answered a named form
 * for a named club, and links to the sign-in page for the answers. It carries no answer, no question text, no family or
 * member name and no family email: those can hold private details, so the director signs in to read them.
 */

export const CLUB_MADE_FORM_REPLY_TEMPLATE_KEY = "CLUB_MADE_FORM_REPLY";

type Client = Pick<Prisma.TransactionClient, "messageOutbox" | "clubMadeForm" | "organization" | "platformSettings">;

export type MadeFormReplyAlertInput = { replyId: string; formId: string; organizationId: string; submittedAt: Date };

export function madeFormAnswersPath(organizationId: string, formId: string) {
  return `/account/clubs/${encodeURIComponent(organizationId)}/forms/made/${encodeURIComponent(formId)}`;
}

function answersLink(organizationId: string, formId: string) {
  const path = madeFormAnswersPath(organizationId, formId);
  try {
    return new URL(path, getServerEnv().APP_BASE_URL).toString();
  } catch {
    return path;
  }
}

/** What the email says. It takes the two names, the product name and a link only, so there is nowhere for an answer to get in. */
export function clubMadeFormReplyContent(input: { formName: string; clubName: string; productName: string; link: string }) {
  const formName = neutralizePlaceholders(input.formName);
  const clubName = neutralizePlaceholders(input.clubName);
  return {
    subject: `New reply to "${formName}" (${clubName})`,
    bodyText: [
      `Someone answered "${formName}" for ${clubName}.`,
      "",
      "Open the answers (sign-in required):",
      input.link,
      "",
      "The answers are not in this email.",
      "",
      input.productName,
    ].join("\n"),
  };
}

/** Queues one email per listed address. Returns the new message ids, to deliver after commit. A retry adds nothing twice. */
export async function queueMadeFormReplyAlertEmails(client: Client, input: MadeFormReplyAlertInput): Promise<string[]> {
  const form = await client.clubMadeForm.findFirst({ where: { id: input.formId, organizationId: input.organizationId }, select: { name: true, replyAlertEmails: true } });
  const recipients = [...new Set((form?.replyAlertEmails ?? []).map((email) => email.trim().toLowerCase()).filter(Boolean))];
  if (!form || recipients.length === 0) return [];
  const branding = await loadBranding(client);
  let from;
  try {
    from = getAccountEmailSender(branding);
  } catch (error) {
    if (error instanceof AccountEmailNotConfiguredError) return [];
    throw error;
  }
  const organization = await client.organization.findUnique({ where: { id: input.organizationId }, select: { name: true } });
  const content = clubMadeFormReplyContent({ formName: form.name, clubName: organization?.name ?? "your club", productName: branding.productName, link: answersLink(input.organizationId, input.formId) });
  const keyFor = (email: string) => `club-made-form-reply:${input.replyId}:${email}`;
  const already = await client.messageOutbox.findMany({ where: { idempotencyKey: { in: recipients.map(keyFor) } }, select: { idempotencyKey: true } });
  const done = new Set(already.map((row) => row.idempotencyKey));
  const ids: string[] = [];
  for (const email of recipients) {
    if (done.has(keyFor(email))) continue;
    const created = await client.messageOutbox.create({
      data: {
        eventId: null,
        templateKey: CLUB_MADE_FORM_REPLY_TEMPLATE_KEY,
        recipientKind: "INTERNAL",
        recipientEmail: email,
        recipientName: null,
        senderNameSnapshot: from.name,
        senderEmailSnapshot: from.address,
        replyToEmailSnapshot: from.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        // Ids only: no answer, no member.
        metadata: { trigger: CLUB_MADE_FORM_REPLY_TEMPLATE_KEY, formId: input.formId, replyId: input.replyId, accountEmail: false, realDelivery: true },
        idempotencyKey: keyFor(email),
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    ids.push(created.id);
  }
  return ids;
}

/**
 * Queues and delivers the alert once the reply has committed. Never throws: any failure is logged with the reply's ids
 * only, never an address or an answer, and the reply stands whatever happens.
 */
export async function sendMadeFormReplyAlert(input: MadeFormReplyAlertInput): Promise<void> {
  try {
    const ids = await getPrisma().$transaction((tx) => queueMadeFormReplyAlertEmails(tx, input));
    await deliverClubFormSubmittedEmails(ids);
  } catch (error) {
    logError("A club-made form reply alert could not be queued; the reply was saved.", error, { replyId: input.replyId, formId: input.formId });
  }
}

/** The addresses told about replies to this form. Director and deputy only; another club's form is "not found". */
export async function getMadeFormReplyAlertEmails(viewer: ClubFormsViewer, organizationId: string, formId: string): Promise<string[]> {
  madeFormsLeaderOnly(viewer, organizationId);
  const form = await getPrisma().clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { replyAlertEmails: true } });
  if (!form) throw new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found.");
  return form.replyAlertEmails;
}

/**
 * Saves the form's reply-alert addresses on their own, outside the draft cycle: any status, even a closed form. Up to ten,
 * validated, lower-cased and de-duplicated; an address already saved is not re-checked, so an old one never blocks a save.
 * The audit row holds the count only.
 */
export async function setMadeFormReplyAlertEmails(viewer: ClubFormsViewer, organizationId: string, formId: string, raw: string | string[]) {
  const leader = madeFormsLeaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const form = await tx.clubMadeForm.findFirst({ where: { id: formId, organizationId }, select: { id: true, replyAlertEmails: true } });
    if (!form) throw new ClubFormError("MADE_FORM_NOT_FOUND", "That form could not be found.");
    const parsed = parseAlertRecipients(raw, form.replyAlertEmails);
    if (!parsed.ok) throw new ClubFormError("VALIDATION_FAILED", parsed.message, [{ key: "emails", message: parsed.message }]);
    await tx.clubMadeForm.update({ where: { id: form.id }, data: { replyAlertEmails: parsed.emails } });
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_MADE_FORM_REPLY_ALERTS_CHANGED",
      entityType: "ClubMadeForm",
      entityId: form.id,
      summary: "Changed who is emailed when a club-made form is answered.",
      metadata: { ...who.metadata, organizationId, addressCount: parsed.emails.length },
    }, tx);
    return { emails: parsed.emails };
  });
}
