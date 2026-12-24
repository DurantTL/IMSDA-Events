import "server-only";

import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { getPrisma } from "@/lib/prisma";
import { hashOpaqueToken } from "@/modules/access/tokens";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubYearFor } from "@/modules/club-rosters/domain";
import {
  clampLinkDays,
  clubFormEmailDelivery,
  clubFormLinkState,
  definitionForLink,
  deriveSubjectName,
  parseClubFormTemplate,
  viewerAuditFields,
  viewerCanSendLinkForClub,
  viewerCanWriteForClub,
  type ClubFormsViewer,
  clubMayDeleteSubmission,
} from "@/modules/club-forms/domain";
import { todayDateValue } from "@/modules/forms/definition";
import { acceptedFileFields, clubFormTakesFiles, withoutFileFields } from "@/modules/club-forms/file-rules";
import { commitClubFormFiles, discardStagedClubFormFiles, purgeOrphanedClubFormFiles, stageClubFormFiles, type ClubFormFileInput } from "@/modules/club-forms/files";
import { clubFormAllowsClubKind } from "@/modules/club-forms/definitions";
import { ClubFormError } from "@/modules/club-forms/errors";
import { clubFormAnswersUnderHold } from "@/modules/legal-holds/answers-under-hold";
import { loadBranding } from "@/modules/system-admin/branding";
import { CLUB_FORM_LINK_TEMPLATE_KEY, clubFormLinkEmailContent } from "@/modules/club-forms/link-email";
import { prepareFillerAnswers, sealFillerAnswers } from "@/modules/club-forms/public-fill";
import { OUTING_PERMISSION_SECTION_ID, definitionForOutingFill, outingChildPlacement, outingDateLabel, outingDetailRows, readStoredOuting } from "@/modules/club-forms/outing-domain";
import { prepareOutingAnswers } from "@/modules/club-forms/outing-fill";
import { assertClubFormTemplateCurrent } from "@/modules/club-forms/template-lock";
import { assertAnswersSize, resolveRosterMemberName } from "@/modules/club-forms/submissions";
import { getEnabledClubFormTemplate, withLiveDirectory } from "@/modules/club-forms/templates";
import { isNotificationEnabled } from "@/modules/notifications/settings";
import { sendClubFormSubmittedAlert } from "@/modules/club-forms/submission-alert";
import { getAccountEmailSender, isAccountEmailConfigured } from "@/modules/communications/account-email";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";

/**
 * Single-use private links to a club form (#610). A director or deputy types
 * one address; the link goes there in one transactional email queued in the
 * same transaction as the link and delivered after it commits. Anyone with
 * the link fills in and submits once, with no account; it is tied to one club
 * and one form, and the page it opens shows nothing else about the club.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** The one answer for every link that cannot be used, so nothing says why. */
const UNAVAILABLE_MESSAGE = "This private link is invalid or no longer active.";

function unavailable() {
  return new ClubFormError("LINK_UNAVAILABLE", UNAVAILABLE_MESSAGE);
}

/** The club's director or deputy, or an Area Coordinator (#1221), may send; see `viewerCanSendLinkForClub`. */
function senderOnly(viewer: ClubFormsViewer, organizationId: string) {
  if (!viewerCanSendLinkForClub(viewer, organizationId) || (viewer.kind !== "CLUB_LEADER" && viewer.kind !== "AREA_COORDINATOR")) {
    throw new ClubFormError("FORBIDDEN", "Your role doesn't include sending club forms.");
  }
  return viewer;
}

export function leaderOnly(viewer: ClubFormsViewer, organizationId: string) {
  if (!viewerCanWriteForClub(viewer, organizationId) || viewer.kind !== "CLUB_LEADER") {
    throw new ClubFormError("FORBIDDEN", "Your club role doesn't include club forms.");
  }
  return viewer;
}

export type CreateClubFormLinkInput = {
  organizationId: string;
  templateKey: string;
  recipientEmail: string;
  subjectName?: string;
  rosterMemberId?: string | null;
  expiresInDays?: number;
  /** An outing permission slip's link (#1672): a director's own club only, and only while the outing is open. */
  outingId?: string;
  /** With `outingId`: send again. The member's links still open for this outing are withdrawn in the same transaction; without it, a member who already has a live or signed link is refused. */
  resend?: boolean;
};

export async function createClubFormLink(viewer: ClubFormsViewer, input: CreateClubFormLinkInput, now = new Date()) {
  const leader = senderOnly(viewer, input.organizationId);
  if (!isAccountEmailConfigured()) {
    throw new ClubFormError("EMAIL_NOT_CONFIGURED", "Email isn't set up on this server, so a link can't be sent yet. Ask a system administrator at the conference office.");
  }
  const prisma = getPrisma();
  const club = await prisma.organization.findUnique({
    where: { id: input.organizationId },
    select: { type: true, isActive: true, name: true, clubKind: true },
  });
  if (!club || club.type !== "CLUB" || !club.isActive) throw new ClubFormError("CLUB_NOT_FOUND", "That club could not be found.");
  const template = await getEnabledClubFormTemplate(input.templateKey, club.clubKind, prisma);
  assertClubFormTemplateCurrent(template);
  if (input.outingId && leader.kind !== "CLUB_LEADER") {
    throw new ClubFormError("FORBIDDEN", "Only the club's director or deputy can send an outing permission slip.");
  }
  const outing = input.outingId
    ? await prisma.clubFormOuting.findFirst({
      where: { id: input.outingId, organizationId: input.organizationId },
      select: { id: true, templateId: true, status: true, details: true, questions: true, updatedAt: true },
    })
    : null;
  if (input.outingId) {
    if (!outing || outing.templateId !== template.id) throw new ClubFormError("OUTING_NOT_FOUND", "That outing could not be found.");
    if (outing.status !== "OPEN") throw new ClubFormError("OUTING_CLOSED", "This outing is closed, so slips can't be sent for it.");
  }
  const outingInput = outing ? readStoredOuting(outing) : null;
  if (outing && !outingInput) throw new ClubFormError("OUTING_NOT_FOUND", "That outing could not be found.");
  const memberName = input.rosterMemberId
    ? await resolveRosterMemberName(prisma, input.organizationId, input.rosterMemberId)
    : "";

  const days = clampLinkDays(input.expiresInDays);
  const expiresAt = new Date(now.getTime() + days * DAY_MS);
  const recipientEmail = input.recipientEmail.trim().toLowerCase();
  const sender = getAccountEmailSender(await loadBranding());
  const content = clubFormLinkEmailContent({
    clubName: club.name,
    formName: template.name,
    days,
    expiresOn: formatInConferenceTime(expiresAt, { month: "long", day: "numeric", year: "numeric" }),
    productName: (await loadBranding(prisma)).productName,
    ...(outingInput ? { outing: { activity: outingInput.details.activity, dateLabel: outingDateLabel(outingInput.details), childName: memberName } } : {}),
  });
  const actor = leader.actor;
  const creator = actor.kind === "ATTENDEE"
    ? { createdByAccountId: actor.accountId }
    : { createdByUserId: actor.userId };

  return prisma.$transaction(async (tx) => {
    if (outing) {
      // An outing can be edited or deleted until its first slip goes out (#2146). Its row is held (shared) for the rest of
      // this send, so an edit or delete waits for it, and a send that started before an edit is refused rather than
      // emailing the old details.
      await tx.$queryRaw`SELECT "id" FROM "ClubFormOuting" WHERE "id" = ${outing.id} FOR SHARE`;
      const current = await tx.clubFormOuting.findFirst({ where: { id: outing.id, organizationId: input.organizationId }, select: { status: true, updatedAt: true } });
      if (!current) throw new ClubFormError("OUTING_NOT_FOUND", "That outing could not be found.");
      if (current.status !== "OPEN") throw new ClubFormError("OUTING_CLOSED", "This outing is closed, so slips can't be sent for it.");
      if (current.updatedAt.getTime() !== outing.updatedAt.getTime()) {
        throw new ClubFormError("OUTING_CHANGED", "This outing was just changed. Reload the page and send again.");
      }
    }
    if (outing && input.rosterMemberId) {
      // One send per member at a time: the member's row is locked, so a double click or two tabs queue up and the second one
      // sees the first one's link (refused, or, for a resend, withdrawn here before the new one is made).
      await tx.$queryRaw`SELECT "id" FROM "ClubRosterMember" WHERE "id" = ${input.rosterMemberId} FOR UPDATE`;
      const held = await tx.clubFormLink.findMany({
        where: { outingId: outing.id, rosterMemberId: input.rosterMemberId },
        select: { id: true, status: true, expiresAt: true },
      });
      if (held.some((existing) => existing.status === "USED")) throw new ClubFormError("OUTING_ALREADY_SIGNED", "This family has already signed this slip.");
      const live = held.filter((existing) => existing.status === "OPEN" && existing.expiresAt > now);
      if (live.length > 0 && !input.resend) throw new ClubFormError("OUTING_ALREADY_SENT", "This family already has a slip to sign. Use Resend to send it again.");
      await tx.clubFormLink.updateMany({
        where: { outingId: outing.id, rosterMemberId: input.rosterMemberId, status: "OPEN" },
        data: { status: "REVOKED", revokedAt: now },
      });
    }
    const link = await tx.clubFormLink.create({
      data: {
        templateId: template.id,
        organizationId: input.organizationId,
        clubYear: clubYearFor(now),
        rosterMemberId: input.rosterMemberId ?? null,
        subjectName: memberName || input.subjectName?.trim().slice(0, 120) || "",
        recipientEmail,
        expiresAt,
        ...creator,
        createdAs: leader.kind,
        outingId: outing?.id ?? null,
      },
      select: { id: true },
    });
    const message = await tx.messageOutbox.create({
      data: {
        eventId: null,
        templateKey: CLUB_FORM_LINK_TEMPLATE_KEY,
        recipientKind: "ACCOUNT",
        recipientEmail,
        recipientName: null,
        senderNameSnapshot: sender.name,
        senderEmailSnapshot: sender.address,
        replyToEmailSnapshot: sender.replyTo,
        subjectSnapshot: content.subject,
        bodyTextSnapshot: content.bodyText,
        metadata: { trigger: "CLUB_FORM_LINK", accountEmail: true, realDelivery: true, clubFormLinkId: link.id },
        idempotencyKey: `club-form-link:${link.id}`,
        correlationId: randomUUID(),
        status: "PENDING",
      },
      select: { id: true },
    });
    await tx.clubFormLink.update({ where: { id: link.id }, data: { messageId: message.id } });
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_LINK_CREATED",
      entityType: "ClubFormLink",
      entityId: link.id,
      summary: "Sent a private link to fill in a club form.",
      // No address and no token: who sent it, for which club and form, and when it expires.
      metadata: { ...who.metadata, organizationId: input.organizationId, templateKey: template.key, expiresAt: expiresAt.toISOString(), ...(outing ? { outingId: outing.id } : {}) },
    }, tx);
    return { linkId: link.id, messageId: message.id, expiresAt };
  });
}

/** A club's own recent links (director and deputy only): never a token, and never another club's. */
export async function listClubFormLinks(viewer: ClubFormsViewer, organizationId: string, now = new Date()) {
  leaderOnly(viewer, organizationId);
  const prisma = getPrisma();
  const links = await prisma.clubFormLink.findMany({
    // An outing's links are listed on the outing's own page (#1672).
    where: { organizationId, outingId: null },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      messageId: true,
      recipientEmail: true,
      subjectName: true,
      status: true,
      expiresAt: true,
      usedAt: true,
      createdAt: true,
      clubYear: true,
      template: { select: { key: true, name: true } },
      submission: { select: { id: true, hasSensitiveAnswers: true } },
    },
  });
  const messageIds = links.flatMap((link) => (link.messageId ? [link.messageId] : []));
  const messages = messageIds.length === 0
    ? []
    : await prisma.messageOutbox.findMany({
      where: { id: { in: messageIds } },
      select: { id: true, status: true, providerDeliveryStatus: true },
    });
  const deliveryByMessage = new Map(messages.map((message) => [message.id, clubFormEmailDelivery(message)]));
  return links.map((link) => ({
    id: link.id,
    delivery: link.messageId ? deliveryByMessage.get(link.messageId) ?? "UNKNOWN" : "UNKNOWN",
    templateKey: link.template.key,
    templateName: link.template.name,
    recipientEmail: link.recipientEmail,
    subjectName: link.subjectName,
    state: clubFormLinkState(link, now),
    expiresAt: link.expiresAt.toISOString(),
    usedAt: link.usedAt?.toISOString() ?? null,
    createdAt: link.createdAt.toISOString(),
    clubYear: link.clubYear,
    submissionId: link.submission?.id ?? null,
    canDelete: clubMayDeleteSubmission({ enteredVia: "LINK", templateKey: link.template.key, hasSensitiveAnswers: link.submission?.hasSensitiveAnswers }),
  }));
}

export type ClubFormLinkRow = Awaited<ReturnType<typeof listClubFormLinks>>[number];

/** Withdraws an open link of this club. Another club's link is "not found". */
export async function revokeClubFormLink(viewer: ClubFormsViewer, organizationId: string, linkId: string, now = new Date()) {
  const leader = leaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const link = await tx.clubFormLink.findFirst({
      where: { id: linkId, organizationId },
      select: { id: true, status: true, template: { select: { key: true } } },
    });
    if (!link) throw new ClubFormError("LINK_NOT_FOUND", "That link could not be found.");
    const revoked = await tx.clubFormLink.updateMany({
      where: { id: link.id, status: "OPEN" },
      data: { status: "REVOKED", revokedAt: now },
    });
    if (revoked.count === 0) throw new ClubFormError("LINK_UNAVAILABLE", "That link was already used or withdrawn.");
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_LINK_REVOKED",
      entityType: "ClubFormLink",
      entityId: link.id,
      summary: "Withdrew a private link to a club form.",
      metadata: { ...who.metadata, organizationId, templateKey: link.template.key },
    }, tx);
  });
}

/**
 * Deletes a link of this club that nobody has answered (#1323): open, withdrawn
 * or expired. A link with a filled form is never deleted. The link row is
 * locked first, and the public submit spends it with a guarded update on the
 * same row, so a submission racing this delete either lands first (and this is
 * refused) or finds the link gone and is rolled back.
 */
export async function deleteUnusedClubFormLink(viewer: ClubFormsViewer, organizationId: string, linkId: string) {
  const leader = leaderOnly(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    const link = await tx.clubFormLink.findFirst({
      where: { id: linkId, organizationId },
      select: { id: true, messageId: true, template: { select: { key: true } } },
    });
    if (!link) throw new ClubFormError("LINK_NOT_FOUND", "That link could not be found.");
    await tx.$queryRaw`SELECT "id" FROM "ClubFormLink" WHERE "id" = ${link.id} FOR UPDATE`;
    const answered = await tx.clubFormSubmission.findFirst({ where: { linkId: link.id }, select: { id: true } });
    if (answered) {
      throw new ClubFormError("LINK_HAS_ANSWERS", "This link already has a filled form, so it can't be deleted.");
    }
    const who = viewerAuditFields(leader);
    // No recipient address: the form, the club and who deleted it.
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_LINK_DELETED",
      entityType: "ClubFormLink",
      entityId: link.id,
      summary: "Deleted an unused private link to a club form.",
      metadata: { ...who.metadata, organizationId, templateKey: link.template.key },
    }, tx);
    // A link email still waiting to go out is cancelled; one already sent points at a link that no longer exists.
    if (link.messageId) {
      await tx.messageOutbox.updateMany({ where: { id: link.messageId, status: "PENDING" }, data: { status: "CANCELLED", lastError: "The link was deleted before this was sent." } });
    }
    await tx.clubFormLink.delete({ where: { id: link.id } });
  });
}

/** Held (shared) like a save, so a template change that re-seals answers waits for a delete instead of tripping on it. */
export async function lockSubmissionForDelete(tx: Prisma.TransactionClient, submission: { templateId: string; linkId: string | null }) {
  await tx.$queryRaw`SELECT "id" FROM "ClubFormTemplate" WHERE "id" = ${submission.templateId} FOR SHARE`;
  if (submission.linkId) await tx.$queryRaw`SELECT "id" FROM "ClubFormLink" WHERE "id" = ${submission.linkId} FOR UPDATE`;
}

/** Deletes the submission, then the private link it came from (cancelling an email still waiting to go out). The caller audits first. */
export async function removeSubmissionAndLink(tx: Prisma.TransactionClient, submission: { id: string; linkId: string | null; link: { messageId: string | null } | null }) {
  // A form whose health-type answers are under a legal hold (#2140) is never deleted: the hold must be lifted first.
  if (await clubFormAnswersUnderHold(tx, submission.id)) {
    throw new ClubFormError("UNDER_LEGAL_HOLD", "A legal hold covers this form, so it can't be deleted until the hold is lifted.");
  }
  // A deletion request still waiting for this form has nothing left to decide: close it, so none is left without a form.
  await tx.clubFormDeletionRequest.updateMany({ where: { submissionId: submission.id, status: "REQUESTED" }, data: { status: "CANCELLED", decidedAt: new Date(), decisionNote: "The form was deleted." } });
  await tx.clubFormSubmission.delete({ where: { id: submission.id } });
  if (submission.linkId) {
    if (submission.link?.messageId) {
      await tx.messageOutbox.updateMany({ where: { id: submission.link.messageId, status: "PENDING" }, data: { status: "CANCELLED", lastError: "The form was deleted before this was sent." } });
    }
    await tx.clubFormLink.delete({ where: { id: submission.linkId } });
  }
}

/**
 * A director or deputy deletes a filled (or draft) form of their own club, and the private link it came from, so the
 * family's answers are gone and the link no longer shows. Only that club's own director or deputy, signed in as themselves,
 * may do it: staff, staff acting as the director and other clubs' leaders are refused. Open applications and the TLT forms
 * are the conference's to keep (the TLT director and staff read them), and a form with sensitive (health) answers can't be deleted by the club at all, so a club can't delete those. The audit row says who, which form and whether it held sensitive answers, never the answers
 * or the name. A roster member that "Add to roster" created from it stays on the roster.
 */
export async function deleteClubFormSubmission(viewer: ClubFormsViewer, organizationId: string, submissionId: string) {
  const leader = leaderOnly(viewer, organizationId);
  if (leader.actor.kind !== "ATTENDEE") {
    throw new ClubFormError("FORBIDDEN", "Only the club's director or deputy can delete a filled form.");
  }
  await getPrisma().$transaction(async (tx) => {
    const submission = await tx.clubFormSubmission.findFirst({
      where: { id: submissionId, organizationId },
      select: {
        id: true,
        templateId: true,
        linkId: true,
        status: true,
        enteredVia: true,
        hasSensitiveAnswers: true,
        rosterAction: true,
        template: { select: { key: true } },
        link: { select: { messageId: true } },
      },
    });
    if (!submission) throw new ClubFormError("SUBMISSION_NOT_FOUND", "That form could not be found.");
    if (!clubMayDeleteSubmission({ enteredVia: submission.enteredVia, templateKey: submission.template.key, hasSensitiveAnswers: submission.hasSensitiveAnswers })) {
      throw new ClubFormError("FORBIDDEN", submission.hasSensitiveAnswers
        ? "This form holds health or other private answers, so it can't be deleted here. Use Request deletion on the form and give the reason; the Clubs Administrator decides."
        : "The conference keeps this form, so it can't be deleted from the club.");
    }
    await lockSubmissionForDelete(tx, submission);
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_SUBMISSION_DELETED",
      entityType: "ClubFormSubmission",
      entityId: submission.id,
      summary: "Deleted a filled club form.",
      metadata: {
        ...who.metadata,
        organizationId,
        templateKey: submission.template.key,
        status: submission.status,
        enteredVia: submission.enteredVia,
        hadSensitiveAnswers: submission.hasSensitiveAnswers,
        hadLink: submission.linkId !== null,
        addedToRoster: submission.rosterAction !== null,
      },
    }, tx);
    await removeSubmissionAndLink(tx, submission);
  });
  // The form's files (#2361) are now without a form; a file that can't be deleted is retried by the sweep.
  await purgeOrphanedClubFormFiles();
}

/** Whether a usable link's form takes files, so an upload is read only for one that does (#2361). Throws for an unusable link. */
export async function clubFormLinkTakesFiles(token: string, now = new Date()) {
  const link = await findUsableLink(token, now);
  const template = parseClubFormTemplate(link.template);
  return !link.outingId && clubFormTakesFiles(template) && acceptedFileFields(template, definitionForLink(template)).size > 0;
}

// ---------------------------------------------------------------------------
// The public side: no account, only the token.

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,128}$/;

const linkSelect = {
  id: true,
  status: true,
  expiresAt: true,
  tokenHash: true,
  organizationId: true,
  rosterMemberId: true,
  subjectName: true,
  clubYear: true,
  outingId: true,
  outing: { select: { status: true, details: true, questions: true } },
  organization: { select: { name: true, isActive: true, type: true, clubKind: true } },
  template: {
    select: {
      id: true, key: true, name: true, description: true, version: true, definition: true, sectionNotes: true,
      sensitiveFieldKeys: true, birthDateFieldKeys: true, staffOnlyFieldKeys: true, hiddenFieldKeys: true, printLayout: true, fillMode: true, enabled: true, customizedAt: true,
    },
  },
} satisfies Prisma.ClubFormLinkSelect;

async function findUsableLink(token: string, now: Date) {
  if (!TOKEN_PATTERN.test(token)) throw unavailable();
  const link = await getPrisma().clubFormLink.findUnique({ where: { tokenHash: hashOpaqueToken(token) }, select: linkSelect });
  if (
    !link
    || link.status !== "OPEN"
    || link.expiresAt <= now
    || !link.template.enabled
    || !link.organization.isActive
    || link.organization.type !== "CLUB"
    || !clubFormAllowsClubKind(link.template.key, link.organization.clubKind)
    || (Boolean(link.outingId) && link.outing?.status !== "OPEN")
  ) {
    throw unavailable();
  }
  return link;
}

/**
 * The child an outing link was sent for (#2146): the roster member's name, kept on the link when it was sent. Empty for
 * an ordinary link, or an outing link with no roster member, where the parent types the name as before.
 */
function pinnedOutingChild(link: { outingId: string | null; rosterMemberId: string | null; subjectName: string }) {
  return link.outingId && link.rosterMemberId ? link.subjectName.trim() : "";
}

/**
 * What the link's page shows: the club's name, the form, and nothing else. No
 * roster member, no label the director typed, no other form or submission.
 * The one exception is an outing slip sent for one child (#2146): it names that
 * child, as a club-made form's link does, so a parent with several children in
 * the club signs each slip for the right one.
 */
export async function resolveClubFormLinkForFill(token: string, now = new Date()) {
  const link = await findUsableLink(token, now);
  const template = parseClubFormTemplate(link.template);
  assertClubFormTemplateCurrent(template);
  const outing = link.outingId && link.outing ? readStoredOuting(link.outing) : null;
  if (link.outingId && !outing) throw unavailable();
  // Files (#2361) are asked only on an ordinary link of a form that takes them.
  const takesFiles = !link.outingId && clubFormTakesFiles(template);
  const linkDefinition = await withLiveDirectory(withoutFileFields(definitionForLink(template), takesFiles ? acceptedFileFields(template, definitionForLink(template)) : undefined));
  const childName = outing ? pinnedOutingChild(link) : "";
  // An outing's slip: the permission section keeps its wording, the outing's details stand in for the three typed
  // answers (read-only), and the club's questions come next. A slip sent for one child names the child read-only.
  // Every other section is the template's own.
  const definition = outing ? definitionForOutingFill(linkDefinition, outing.questions, link.organization.name, { childPinned: childName !== "" }) : linkDefinition;
  const sectionIds = new Set(definition.sections.map((section) => section.id));
  return {
    clubName: link.organization.name,
    today: todayDateValue(now),
    form: {
      key: template.key,
      name: template.name,
      definition,
      sectionNotes: Object.fromEntries(Object.entries(template.sectionNotes).filter(([id]) => sectionIds.has(id))),
      sensitiveFieldKeys: template.sensitiveFieldKeys,
    },
    /** Read-only outing details for a parent (#1672), and the child the slip is for (#2146); null on an ordinary link. */
    outing: outing
      ? {
        detailRows: outingDetailRows(outing.details, linkDefinition),
        sectionId: OUTING_PERMISSION_SECTION_ID,
        child: childName ? { name: childName, ...outingChildPlacement(linkDefinition) } : null,
      }
      : null,
  };
}

export type PublicClubForm = Awaited<ReturnType<typeof resolveClubFormLinkForFill>>;

/**
 * Submits the form behind a link, exactly once. The link is spent by a
 * guarded update inside the same transaction that creates the submission, so
 * two requests racing with the same link cannot both succeed: the second one
 * waits on the row, then finds it spent and rolls its submission back.
 */
export async function submitClubFormViaLink(token: string, rawAnswers: Record<string, unknown>, now = new Date(), files: readonly ClubFormFileInput[] = []) {
  assertAnswersSize(rawAnswers);
  const link = await findUsableLink(token, now);
  const template = parseClubFormTemplate(link.template);
  assertClubFormTemplateCurrent(template);
  const outing = link.outingId && link.outing ? readStoredOuting(link.outing) : null;
  if (link.outingId && !outing) throw unavailable();
  const answers = outing
    ? await prepareOutingAnswers(template, outing, link.organization.name, rawAnswers, now, pinnedOutingChild(link))
    : await prepareFillerAnswers(template, rawAnswers, now);
  if (files.length > 0 && (outing || !clubFormTakesFiles(template))) throw new ClubFormError("VALIDATION_FAILED", "This form doesn't take files.");
  const submissionId = randomUUID();
  const tokenHash = hashOpaqueToken(token);
  // Read before the transaction opens (#1016): a read inside one would need a second pool connection.
  const alertEnabled = await isNotificationEnabled("CLUB_FORM_SUBMITTED");

  // Checked and written before the transaction; deleted again if the form is not saved.
  const staged = await stageClubFormFiles({ organizationId: link.organizationId, files, accepted: acceptedFileFields(template, definitionForLink(template)) });

  const result = await getPrisma().$transaction(async (tx) => {
    const { plain, sealed, hasSensitive } = await sealFillerAnswers(tx, template, submissionId, answers);
    const spent = await tx.clubFormLink.updateMany({
      where: { id: link.id, tokenHash, status: "OPEN", expiresAt: { gt: now } },
      data: { status: "USED", usedAt: now },
    });
    if (spent.count === 0) throw unavailable();
    await tx.clubFormSubmission.create({
      data: {
        id: submissionId,
        templateId: link.template.id,
        organizationId: link.organizationId,
        clubYear: link.clubYear,
        rosterMemberId: link.rosterMemberId,
        subjectName: link.subjectName || deriveSubjectName(answers),
        status: "SUBMITTED",
        answers: plain as Prisma.InputJsonValue,
        sealedSensitiveAnswers: sealed,
        hasSensitiveAnswers: hasSensitive,
        templateVersion: template.version,
        enteredVia: "LINK",
        linkId: link.id,
        submittedAt: now,
      },
    });
    await commitClubFormFiles(tx, { submissionId, organizationId: link.organizationId, clubYear: link.clubYear, staged, viewer: null, now });
    await writeAuditLog({
      action: "CLUB_FORM_LINK_SUBMITTED",
      entityType: "ClubFormSubmission",
      entityId: submissionId,
      summary: "A club form was submitted through a private link.",
      metadata: { organizationId: link.organizationId, templateKey: template.key, hasSensitiveAnswers: hasSensitive, linkId: link.id },
    }, tx);
    return { submissionId, confirmationMessage: template.definition.confirmationMessage };
  }).catch(async (error: unknown) => {
    await discardStagedClubFormFiles(staged);
    throw error;
  });
  // After the commit, and never throwing: the club's submission is saved whatever happens to the alert (#1017).
  await sendClubFormSubmittedAlert({
    submissionId,
    templateId: link.template.id,
    organizationId: link.organizationId,
    actor: null,
    submittedAt: now,
  }, alertEnabled);
  return result;
}
