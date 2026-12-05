import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { formatPersonName } from "@/lib/person-name";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { sanitizeClubFormAnswers, validateClubFormAnswers } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { assertAnswersSize } from "@/modules/club-forms/submissions";
import { MADE_FORM_CONFIRMATION, madeFormDefinition, readStoredMadeForm } from "@/modules/club-made-forms/domain";
import { sendMadeFormReplyAlert } from "@/modules/club-made-forms/reply-alert";
import { todayDateValue } from "@/modules/forms/definition";

/**
 * The parent's side of a club-made form (#2098): no account, only the private token. Every link that can't be used
 * (unknown, expired, used, withdrawn, a draft or closed form, an inactive club) gets the same answer, so nothing says why.
 * The page shows the club's name, the form, the club's note and the child's name from the roster, and nothing else.
 */

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;
const unavailable = () => new ClubFormError("LINK_UNAVAILABLE", "This private link is invalid or no longer active.");

const linkSelect = {
  id: true,
  status: true,
  expiresAt: true,
  organizationId: true,
  formId: true,
  rosterMemberId: true,
  rosterMember: { select: { status: true, person: { select: { firstName: true, lastName: true } } } },
  organization: { select: { name: true, isActive: true, type: true } },
  form: { select: { id: true, organizationId: true, name: true, note: true, questions: true, status: true } },
} satisfies Prisma.ClubMadeFormLinkSelect;

async function findUsableLink(token: string, now: Date) {
  if (!TOKEN_PATTERN.test(token)) throw unavailable();
  const link = await getPrisma().clubMadeFormLink.findUnique({ where: { tokenHash: hashOpaqueToken(token) }, select: linkSelect });
  if (
    !link
    || link.status !== "OPEN"
    || link.expiresAt <= now
    || link.form.status !== "OPEN"
    // The form, the link and the club must all agree, so a link can only ever open its own club's form.
    || link.form.id !== link.formId
    || link.form.organizationId !== link.organizationId
    // The child must still be an active member of this club.
    || !link.rosterMember
    || link.rosterMember.status !== "ACTIVE"
    || !link.organization.isActive
    || link.organization.type !== "CLUB"
  ) {
    throw unavailable();
  }
  const form = readStoredMadeForm(link.form);
  if (!form) throw unavailable();
  return { link, form };
}

export async function resolveMadeFormLinkForFill(token: string, now = new Date()) {
  const { link, form } = await findUsableLink(token, now);
  return {
    clubName: link.organization.name,
    formName: form.name,
    note: form.note,
    childName: link.rosterMember?.person ? formatPersonName(link.rosterMember.person) : "",
    today: todayDateValue(now),
    definition: madeFormDefinition(form),
  };
}

export type PublicMadeForm = Awaited<ReturnType<typeof resolveMadeFormLinkForFill>>;

/**
 * Submits the answers behind a link, exactly once. The link is spent by a guarded update inside the same transaction
 * that creates the reply, so two requests with one link can't both succeed, and a form closed in between spends nothing.
 */
export async function submitMadeFormViaLink(token: string, rawAnswers: Record<string, unknown>, now = new Date()) {
  assertAnswersSize(rawAnswers);
  const { link, form } = await findUsableLink(token, now);
  const definition = madeFormDefinition(form);
  // Only the form's own questions are kept: a hand-made request can't add a key.
  const answers = sanitizeClubFormAnswers(definition, rawAnswers);
  const issues = validateClubFormAnswers(definition, answers);
  if (issues.length > 0) throw new ClubFormError("VALIDATION_FAILED", issues[0].message, issues);
  const replyId = randomUUID();
  const tokenHash = hashOpaqueToken(token);
  await getPrisma().$transaction(async (tx) => {
    const spent = await tx.clubMadeFormLink.updateMany({
      where: { id: link.id, tokenHash, status: "OPEN", expiresAt: { gt: now } },
      data: { status: "USED", usedAt: now },
    });
    if (spent.count === 0) throw unavailable();
    await tx.clubMadeFormReply.create({
      data: {
        id: replyId,
        formId: link.formId,
        organizationId: link.organizationId,
        linkId: link.id,
        rosterMemberId: link.rosterMemberId,
        answers: answers as Prisma.InputJsonValue,
        submittedAt: now,
      },
    });
    // Ids only: no answer text.
    await writeAuditLog({
      action: "CLUB_MADE_FORM_REPLY_SUBMITTED",
      entityType: "ClubMadeFormReply",
      entityId: replyId,
      summary: "A club-made form was answered through a private link.",
      metadata: { organizationId: link.organizationId, formId: link.formId, linkId: link.id },
    }, tx);
  });
  // After the commit, and never able to undo the reply: the "someone answered" email carries no answer (#2099).
  await sendMadeFormReplyAlert({ replyId, formId: link.formId, organizationId: link.organizationId, submittedAt: now });
  return { confirmationMessage: MADE_FORM_CONFIRMATION };
}
