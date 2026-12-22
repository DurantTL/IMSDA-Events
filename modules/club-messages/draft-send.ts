import "server-only";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { logError } from "@/lib/logger";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { EMAIL_DELIVERY_BATCH_SIZE } from "@/modules/communications/delivery-timing";
import { processAccountEmailQueue } from "@/modules/communications/email-delivery";
import { escapeHtml } from "@/modules/communications/email-html";
import { EMAIL_PALETTE } from "@/modules/communications/email-layout";
import { resolveClubMessageAudience, type ClubMessageAudienceResult } from "@/modules/club-messages/audience";
import { CLUB_MESSAGE_TEMPLATE_KEY, canSendClubMessages, displayLeftOutCount, type ClubMessageAudience, type ClubMessageRecipient } from "@/modules/club-messages/domain";
import type { ClubDraftSendInput } from "@/modules/club-messages/draft-send-schemas";
import { clubMessagesAvailable, loadSender, type ClubMessageActor } from "@/modules/club-messages/repository";
import { checkBlockDocument, type BlockCheckIssue } from "@/modules/content-blocks/block-send-check";
import { loadBlockEmailContext } from "@/modules/content-blocks/draft-preview";
import { MessageDraftError } from "@/modules/content-blocks/draft-errors";
import { getDraft, toSendableDocument, type DraftScope } from "@/modules/content-blocks/drafts";
import { renderBlockEmailBody } from "@/modules/content-blocks/email-render";
import type { ClubCapabilities } from "@/modules/organizations/director-grants-domain";
import { loadBranding } from "@/modules/system-admin/branding";

/**
 * Sending a club's saved block email draft to its people (#2190, step 5). This is the only place a block email goes to
 * real recipients, and it is the human-gated step: nothing is queued until the person has seen the exact count and
 * confirmed it.
 *
 * - Who: the club's director or deputy (or staff acting as the director), with the roster's guardians unlock, only while
 *   Club messages is on. The route checks this; it is checked again here, so a hidden button is never the only guard.
 * - What: the draft's saved copy, through `toSendableDocument` (the strict schema) and the Send Check, which must have no
 *   errors. A draft is never sent from the request body.
 * - To whom: the club's active roster, resolved on the server by `resolveClubMessageAudience` (parents or guardians of
 *   youth, club staff and adults, with the same opt-out and address-suppression rules as every club message). The count
 *   is computed again inside the send; when it is not the count the person confirmed, nothing is sent and the new count
 *   is returned. No address or name ever leaves the server.
 * - How: ordinary outbox rows (template CLUB_MESSAGE, one per address) in one transaction with the send record, so the
 *   delivery worker applies suppression, opt-outs and the unsubscribe link right before each provider call.
 * - Once: the draft row is locked for the transaction and a draft with any send record is refused, so a double press, or two
 *   requests at once, queue one set of emails. A repeat of the same request id returns the first result.
 *
 * A block email is not held to the plain club message's one-a-day limit (Caleb, Dec 9: no limits for directors).
 *
 * Staff send (#2248): the same two cores serve a staff draft sent to chosen clubs' rosters (`staff-draft-send.ts`).
 * A `DraftSendTarget` names where the draft lives (`draftScope`: one club's drafts, or the staff drafts) and whose
 * rosters it goes to (`organizationIds`; a club's own send and an Area Coordinator's always name one). The staff caller
 * checks who may email which club before it gets here. The audience is resolved one club at a time by
 * `resolveClubMessageAudience`, so each club's opt-outs apply, then joined: an address on several chosen clubs gets one
 * email, under the first of those clubs that may send to it. The send is all clubs in one transaction, with one send
 * record and one audit row per club. A staff draft that was sent is locked, and staff copy it to send it again.
 */

/** Where a draft lives and whose rosters it goes to. For a club's own send both are the same one club. */
export type DraftSendTarget = { draftScope: DraftScope; organizationIds: string[] };

export type DraftSendPreview = {
  /** People the email will reach. A count only. */
  recipientCount: number;
  /** The same people by group, so the sender sees who they are without a list. */
  groups: { parents: number; staff: number };
  /** Shown only from 3 up, else 0, so a small number cannot point at one person. */
  leftOutCount: number;
  issues: BlockCheckIssue[];
  hasErrors: boolean;
  alreadySent: boolean;
  subject: string;
  /** The chosen clubs that have nobody this email would reach. */
  emptyClubIds: string[];
};

export type DraftSendResult = { sendId: string; recipientCount: number; leftOutCount: number; replayed: boolean };

/**
 * The chosen clubs' audiences joined into one list with each address once. Clubs are taken in id order, so the same
 * choice always gives the same answer. Server side only.
 */
async function resolveClubsAudience(
  client: Parameters<typeof resolveClubMessageAudience>[0], organizationIds: string[], audience: ClubMessageAudience, now: Date,
) {
  const clubs: { organizationId: string; recipients: ClubMessageRecipient[]; skipped: number; parents: number; staff: number }[] = [];
  const taken = new Set<string>();
  const skipped = new Set<string>();
  const resolvedByClub: { organizationId: string; resolved: ClubMessageAudienceResult }[] = [];
  for (const organizationId of [...organizationIds].sort()) {
    resolvedByClub.push({ organizationId, resolved: await resolveClubMessageAudience(client, organizationId, audience, now) });
  }
  const parentEmails = new Set(resolvedByClub.flatMap(({ resolved }) => resolved.parentEmails));
  for (const { organizationId, resolved } of resolvedByClub) {
    const recipients = resolved.recipients.filter((recipient) => !taken.has(recipient.email));
    for (const recipient of recipients) taken.add(recipient.email);
    const parents = recipients.filter((recipient) => parentEmails.has(recipient.email)).length;
    clubs.push({ organizationId, recipients, skipped: 0, parents, staff: recipients.length - parents });
  }
  // Someone one club may not email but another may is reached, so they are not counted as left out.
  resolvedByClub.forEach(({ resolved }, index) => {
    for (const email of resolved.skippedEmails) {
      if (taken.has(email) || skipped.has(email)) continue;
      skipped.add(email);
      clubs[index].skipped += 1;
    }
  });
  return {
    clubs,
    recipientCount: taken.size,
    skipped: skipped.size,
    groups: { parents: clubs.reduce((sum, club) => sum + club.parents, 0), staff: clubs.reduce((sum, club) => sum + club.staff, 0) },
    // A club whose people are all reached through another chosen club is not empty.
    emptyClubIds: resolvedByClub.filter(({ resolved }) => resolved.recipients.length === 0).map(({ organizationId }) => organizationId),
  };
}

/** The "already sent" answer: a staff draft is copied to send it to another club; a club's own send starts a new draft. */
function alreadySentMessage(scope: DraftScope) {
  return scope.organizationId === null
    ? "This draft has already been sent. Use Copy to a new draft to send another email."
    : "This draft has already been sent. Start a new draft to send another email.";
}

/** The capability and feature check, run inside every call here. */
async function guard(organizationId: string, capabilities: Pick<ClubCapabilities, "editProfile">) {
  if (!canSendClubMessages(capabilities)) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  if (!(await clubMessagesAvailable(organizationId))) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
}

/** Who a send would reach and what the Send Check says. Nothing is written. */
export async function previewClubDraftSend(
  organizationId: string, draftId: string, audience: ClubMessageAudience,
  capabilities: Pick<ClubCapabilities, "editProfile">, now = new Date(),
): Promise<DraftSendPreview> {
  await guard(organizationId, capabilities);
  return previewDraftSend({ draftScope: { organizationId }, organizationIds: [organizationId] }, draftId, audience, now);
}

/** The preview itself, for a caller that has already checked who may send to this club. */
export async function previewDraftSend(target: DraftSendTarget, draftId: string, audience: ClubMessageAudience, now = new Date()): Promise<DraftSendPreview> {
  const prisma = getPrisma();
  const draft = await getDraft(target.draftScope, draftId);
  if (!draft) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");
  const context = await loadBlockEmailContext({ subject: draft.subject, preheader: draft.preheader });
  const issues = checkBlockDocument(draft.document, context);
  const resolved = await resolveClubsAudience(prisma, target.organizationIds, audience, now);
  return {
    recipientCount: resolved.recipientCount,
    groups: resolved.groups,
    leftOutCount: displayLeftOutCount(resolved.skipped),
    issues,
    hasErrors: issues.some((issue) => issue.level === "error"),
    alreadySent: draft.sentAt !== null,
    subject: draft.subject.trim(),
    emptyClubIds: resolved.emptyClubIds,
  };
}

function auditActor(actor: ClubMessageActor) {
  return "accountId" in actor
    ? { metadata: { actorAttendeeAccountId: actor.accountId } }
    : { actorUserId: actor.userId, metadata: { ...(actor.actAsId ? { actAsId: actor.actAsId } : {}), ...(actor.viaClubsAdministrator ? { actorRole: "CLUBS_ADMINISTRATOR" } : {}) } };
}

/** The footer lines a footer block holds, written under the body the way the test send does; the layout adds the rest. */
function footerHtml(lines: string[]) {
  const P = EMAIL_PALETTE.light;
  return lines.map((line) => `<p class="em-muted" style="margin:0 0 8px;font-family:'Segoe UI',Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:${P.muted};">${escapeHtml(line)}</p>`).join("");
}

export async function sendClubDraft(
  organizationId: string, draftId: string, input: ClubDraftSendInput,
  capabilities: Pick<ClubCapabilities, "editProfile">, actor: ClubMessageActor, now = new Date(),
): Promise<DraftSendResult> {
  await guard(organizationId, capabilities);
  return sendDraft({ draftScope: { organizationId }, organizationIds: [organizationId] }, draftId, input, actor, now);
}

/** The send itself, for a caller that has already checked who may send to this club. */
export async function sendDraft(
  target: DraftSendTarget, draftId: string, input: ClubDraftSendInput, actor: ClubMessageActor, now = new Date(),
): Promise<DraftSendResult> {
  const { draftScope } = target;
  const organizationIds = [...target.organizationIds].sort();
  if (!isAccountEmailConfigured()) {
    throw new MessageDraftError("EMAIL_NOT_CONFIGURED", "Email can't be sent from this site right now, so nothing was sent. The draft is still here.");
  }
  const accountSender = getAccountEmailSender(await loadBranding());
  const prisma = getPrisma();
  const who = "accountId" in actor ? { sentByAccountId: actor.accountId, sentByUserId: null } : { sentByAccountId: null, sentByUserId: actor.userId };

  const outcome = await prisma.$transaction(async (tx) => {
    // Serialises this send with a save and with another press of Send: the second waits here and then sees the first.
    await tx.$queryRaw(
      draftScope.organizationId === null
        ? Prisma.sql`SELECT 1 FROM "MessageDraft" WHERE "id" = ${draftId} AND "organizationId" IS NULL FOR UPDATE`
        : Prisma.sql`SELECT 1 FROM "MessageDraft" WHERE "id" = ${draftId} AND "organizationId" = ${draftScope.organizationId} FOR UPDATE`,
    );
    const draft = await getDraft(draftScope, draftId, tx);
    if (!draft) throw new MessageDraftError("NOT_FOUND", "That draft could not be found.");

    const earlier = await tx.messageDraftSend.findMany({
      where: { draftId }, orderBy: { organizationId: "asc" },
      select: { id: true, requestId: true, organizationId: true, recipientCount: true, skippedCount: true },
    });
    if (earlier.length > 0) {
      // A repeat of the same press for other clubs is not a replay: the sender must not be told it went where it did not.
      const sameClubs = earlier.length === organizationIds.length && earlier.every((row) => organizationIds.includes(row.organizationId));
      if (!sameClubs || earlier.some((row) => row.requestId !== input.requestId)) throw new MessageDraftError("ALREADY_SENT", alreadySentMessage(draftScope));
      return {
        sendId: earlier[0].id,
        recipientCount: earlier.reduce((sum, row) => sum + row.recipientCount, 0),
        skippedCount: earlier.reduce((sum, row) => sum + row.skippedCount, 0),
        messageIds: [] as string[], replayed: true,
      };
    }

    // The saved copy, checked again now: the strict schema, then the Send Check with no errors.
    let document;
    try {
      document = toSendableDocument(draft.document);
    } catch {
      throw new MessageDraftError("NOT_READY", "A link in this draft is not finished, so it cannot be sent. Fix the items marked \"Fix before sending\" first.");
    }
    const context = await loadBlockEmailContext({ subject: draft.subject, preheader: draft.preheader });
    const errors = checkBlockDocument(document, context).filter((issue) => issue.level === "error");
    if (errors.length > 0) throw new MessageDraftError("NOT_READY", `Fix the Send Check errors first. ${errors[0].message}`);

    // The count again, from the roster as it is now. A different number is never sent; the person sees the new one.
    const resolved = await resolveClubsAudience(tx, organizationIds, input.audience, now);
    if (resolved.recipientCount === 0) {
      throw new MessageDraftError("NO_RECIPIENTS", "No one in that choice can get an email, so nothing was sent.", 0);
    }
    if (resolved.recipientCount !== input.expectedRecipientCount) {
      throw new MessageDraftError(
        "RECIPIENTS_CHANGED",
        `The number of people changed from ${input.expectedRecipientCount} to ${resolved.recipientCount} since you looked, so nothing was sent. Check the new number and confirm again.`,
        resolved.recipientCount,
      );
    }

    const sends = resolved.clubs.map((club) => ({ ...club, sendId: randomUUID() }));
    const claimed = await tx.messageDraftSend.createMany({
      data: sends.map((club) => ({
        id: club.sendId, draftId, organizationId: club.organizationId, requestId: input.requestId,
        recipientCount: club.recipients.length, skippedCount: club.skipped,
        parentCount: club.parents, staffCount: club.staff,
        audience: input.audience as unknown as Prisma.InputJsonValue, ...who,
      })),
      skipDuplicates: true,
    });
    // Thrown inside the transaction, so a part-claimed send is rolled back whole.
    if (claimed.count !== sends.length) throw new MessageDraftError("ALREADY_SENT", alreadySentMessage(draftScope));

    const sender = await loadSender(tx, actor);
    const { bodyHtml, bodyText, footerLines } = renderBlockEmailBody(document, context);
    const html = `${bodyHtml}${footerHtml(footerLines)}`;
    const text = [bodyText, ...(footerLines.length ? ["--", ...footerLines] : [])].filter(Boolean).join("\n\n");
    const subject = draft.subject.trim().slice(0, 220);
    const correlationId = randomUUID();
    const messages: (Prisma.MessageOutboxCreateManyInput & { id: string })[] = sends.flatMap((club) => club.recipients.map((recipient) => ({
      id: randomUUID(),
      eventId: null,
      templateKey: CLUB_MESSAGE_TEMPLATE_KEY,
      recipientKind: "ACCOUNT" as const,
      recipientEmail: recipient.email,
      recipientName: recipient.name.trim() || null,
      senderNameSnapshot: accountSender.name,
      senderEmailSnapshot: accountSender.address,
      replyToEmailSnapshot: sender.replyTo ?? accountSender.replyTo,
      subjectSnapshot: subject,
      bodyTextSnapshot: text,
      bodyHtmlSnapshot: html,
      preheaderSnapshot: draft.preheader.trim() || null,
      // `organizationId` makes the delivery worker apply this club's own opt-out as well as the opt-out of all.
      metadata: { trigger: CLUB_MESSAGE_TEMPLATE_KEY, accountEmail: true, realDelivery: true, blockEmail: true, organizationId: club.organizationId, messageDraftId: draftId, messageDraftSendId: club.sendId } satisfies Prisma.InputJsonObject,
      idempotencyKey: `block-draft:${club.sendId}:${recipient.email}`,
      correlationId,
      status: "PENDING" as const,
    })));
    await tx.messageOutbox.createMany({ data: messages });
    const audit = auditActor(actor);
    for (const club of sends) {
      await writeAuditLog({
        ...("actorUserId" in audit ? { actorUserId: audit.actorUserId } : {}),
        action: "MESSAGE_DRAFT_SENT",
        entityType: "MessageDraft",
        entityId: draftId,
        summary: sends.length > 1
          ? `Sent a block email draft to ${sends.length} clubs at once; ${club.recipients.length} of the emails ${club.recipients.length === 1 ? "is" : "are"} filed under this club.`
          : `Sent a block email draft to ${club.recipients.length} ${club.recipients.length === 1 ? "person" : "people"}.`,
        metadata: {
          organizationId: club.organizationId, sendId: club.sendId, recipients: club.recipients.length, skipped: club.skipped,
          parents: club.parents, staff: club.staff, blocks: document.blocks.length,
          ...(sends.length > 1 ? { clubsInSend: sends.length } : {}),
          audience: { parents: input.audience.parents, staff: input.audience.staff, classLevels: input.audience.classLevels, staffTypes: input.audience.staffTypes },
          ...audit.metadata,
        },
      }, tx);
    }
    return { sendId: sends[0].sendId, recipientCount: resolved.recipientCount, skippedCount: resolved.skipped, messageIds: messages.map((message) => message.id), replayed: false };
  }, { timeout: 60_000, maxWait: 10_000 });

  if (outcome.messageIds.length > 0) {
    try {
      // The rows are already committed; what does not go now stays queued for the scheduled sweep.
      await processAccountEmailQueue({ messageIds: outcome.messageIds, limit: Math.min(outcome.messageIds.length, EMAIL_DELIVERY_BATCH_SIZE) });
    } catch (error) {
      logError("A club block email was queued but could not be delivered immediately", error, { organizationId: organizationIds.join(","), draftId });
    }
  }
  return { sendId: outcome.sendId, recipientCount: outcome.recipientCount, leftOutCount: displayLeftOutCount(outcome.skippedCount), replayed: outcome.replayed };
}
