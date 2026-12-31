import "server-only";

import { getPrisma } from "@/lib/prisma";
import { clubLeaderRecipients, deliverDecisionEmails, queueDecisionEmails } from "@/modules/communications/decision-emails";
import { writeAuditLog } from "@/modules/audit/audit-service";
import { clubMayDeleteSubmission, isTltFormTemplateKey, viewerAuditFields, type ClubFormsViewer } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { purgeOrphanedClubFormFiles } from "@/modules/club-forms/files";
import { leaderOnly, lockSubmissionForDelete, removeSubmissionAndLink } from "@/modules/club-forms/links";
import { deletionDecisionSchema, deletionDeclineSchema, deletionRequestSchema } from "@/modules/club-forms/schemas";

/**
 * Deleting a filled form that holds health or other private answers (Caleb, Dec 8, 2026): the club's director or deputy
 * can't delete it directly. They ask, with a reason; a Clubs Administrator or system administrator approves (the form and its
 * link are then deleted) or declines with a note. The audit rows keep no answers and no names; the request row keeps the director's own reason.
 */

type Admin = { id: string };

function leaderAttendee(viewer: ClubFormsViewer, organizationId: string) {
  const leader = leaderOnly(viewer, organizationId);
  if (leader.actor.kind !== "ATTENDEE") {
    throw new ClubFormError("FORBIDDEN", "Only the club's director or deputy can ask to delete a filled form.");
  }
  return leader;
}

/** The director or deputy asks for the form to be deleted. One open request per form. */
export async function requestClubFormDeletion(viewer: ClubFormsViewer, organizationId: string, submissionId: string, rawInput: unknown) {
  const leader = leaderAttendee(viewer, organizationId);
  const { reason } = deletionRequestSchema.parse(rawInput);
  return getPrisma().$transaction(async (tx) => {
    const submission = await tx.clubFormSubmission.findFirst({
      where: { id: submissionId, organizationId },
      select: { id: true, enteredVia: true, hasSensitiveAnswers: true, template: { select: { key: true } } },
    });
    if (!submission) throw new ClubFormError("SUBMISSION_NOT_FOUND", "That form could not be found.");
    if (submission.enteredVia === "OPEN_APPLICATION" || isTltFormTemplateKey(submission.template.key)) {
      throw new ClubFormError("FORBIDDEN", "The conference keeps this form, so it can't be deleted from the club.");
    }
    if (!submission.hasSensitiveAnswers) {
      throw new ClubFormError("FORBIDDEN", "This form has no private answers, so it can be deleted directly.");
    }
    await tx.$queryRaw`SELECT "id" FROM "ClubFormSubmission" WHERE "id" = ${submission.id} FOR UPDATE`;
    const open = await tx.clubFormDeletionRequest.findFirst({ where: { submissionId: submission.id, status: "REQUESTED" }, select: { id: true } });
    if (open) throw new ClubFormError("DELETION_REQUEST_EXISTS", "Deletion of this form has already been requested.");
    const who = viewerAuditFields(leader);
    const created = await tx.clubFormDeletionRequest.create({
      data: {
        organizationId,
        submissionId: submission.id,
        templateKey: submission.template.key,
        reason,
        requestedByAccountId: leader.actor.kind === "ATTENDEE" ? leader.actor.accountId : null,
      },
      select: { id: true },
    });
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_DELETION_REQUESTED",
      entityType: "ClubFormDeletionRequest",
      entityId: created.id,
      summary: "Asked to delete a filled club form that holds private answers.",
      metadata: { ...who.metadata, organizationId, templateKey: submission.template.key, submissionId: submission.id },
    }, tx);
    return { id: created.id };
  });
}

/** The director or deputy takes their own request back while it is still waiting. */
export async function cancelClubFormDeletionRequest(viewer: ClubFormsViewer, organizationId: string, requestId: string) {
  const leader = leaderAttendee(viewer, organizationId);
  return getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubFormDeletionRequest" WHERE "id" = ${requestId} FOR UPDATE`;
    const request = await tx.clubFormDeletionRequest.findFirst({ where: { id: requestId, organizationId }, select: { id: true, status: true, templateKey: true } });
    if (!request) throw new ClubFormError("DELETION_REQUEST_NOT_FOUND", "That request could not be found.");
    if (request.status !== "REQUESTED") throw new ClubFormError("DELETION_REQUEST_CLOSED", "That request was already decided or cancelled.");
    await tx.clubFormDeletionRequest.update({ where: { id: request.id }, data: { status: "CANCELLED", decidedAt: new Date() }, select: { id: true } });
    const who = viewerAuditFields(leader);
    await writeAuditLog({
      actorUserId: who.actorUserId,
      action: "CLUB_FORM_DELETION_REQUEST_CANCELLED",
      entityType: "ClubFormDeletionRequest",
      entityId: request.id,
      summary: "Took back a request to delete a filled club form.",
      metadata: { ...who.metadata, organizationId, templateKey: request.templateKey },
    }, tx);
  });
}

/** The newest request for one form, for the club's own form page. Holds the director's own reason and the administrator's note. */
export async function getDeletionRequestForSubmission(viewer: ClubFormsViewer, organizationId: string, submissionId: string) {
  leaderOnly(viewer, organizationId);
  const row = await getPrisma().clubFormDeletionRequest.findFirst({
    where: { organizationId, submissionId },
    orderBy: { requestedAt: "desc" },
    select: { id: true, status: true, reason: true, decisionNote: true, requestedAt: true, decidedAt: true },
  });
  return row && { id: row.id, status: row.status, reason: row.reason, decisionNote: row.decisionNote, requestedAt: row.requestedAt.toISOString(), decidedAt: row.decidedAt?.toISOString() ?? null };
}

/** Requests waiting for a decision, oldest first. Callers must have passed `requireClubsAdministration`. */
export async function listOpenDeletionRequests() {
  const rows = await getPrisma().clubFormDeletionRequest.findMany({
    where: { status: "REQUESTED" },
    orderBy: { requestedAt: "asc" },
    take: 200,
    select: { id: true, reason: true, requestedAt: true, templateKey: true, organization: { select: { name: true } }, submission: { select: { subjectName: true, template: { select: { name: true } } } } },
  });
  return rows.map((row) => ({
    id: row.id,
    clubName: row.organization.name,
    formName: row.submission?.template.name ?? row.templateKey,
    subjectName: row.submission?.subjectName ?? "",
    reason: row.reason,
    requestedAt: row.requestedAt.toISOString(),
  }));
}

export type OpenDeletionRequest = Awaited<ReturnType<typeof listOpenDeletionRequests>>[number];

/** A Clubs Administrator or system administrator approves: the form and its link are deleted, and the request says who and when. */
export async function approveClubFormDeletion(admin: Admin, requestId: string, rawInput: unknown) {
  const { note } = deletionDecisionSchema.parse(rawInput);
  const outcome = await getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubFormDeletionRequest" WHERE "id" = ${requestId} FOR UPDATE`;
    const request = await tx.clubFormDeletionRequest.findFirst({ where: { id: requestId }, select: { id: true, status: true, organizationId: true, submissionId: true, templateKey: true } });
    if (!request) throw new ClubFormError("DELETION_REQUEST_NOT_FOUND", "That request could not be found.");
    if (request.status !== "REQUESTED") throw new ClubFormError("DELETION_REQUEST_CLOSED", "That request was already decided or cancelled.");
    const submission = request.submissionId
      ? await tx.clubFormSubmission.findFirst({
        where: { id: request.submissionId, organizationId: request.organizationId },
        select: { id: true, templateId: true, linkId: true, status: true, enteredVia: true, hasSensitiveAnswers: true, rosterAction: true, link: { select: { messageId: true } } },
      })
      : null;
    if (!submission) {
      // Returns instead of throwing, so closing the request is saved (a throw would undo it).
      await tx.clubFormDeletionRequest.update({ where: { id: request.id }, data: { status: "CANCELLED", decidedAt: new Date(), decisionNote: "The form no longer exists." }, select: { id: true } });
      return { deleted: false as const };
    }
    if (!clubMayDeleteSubmission({ enteredVia: submission.enteredVia, templateKey: request.templateKey, hasSensitiveAnswers: false })) {
      throw new ClubFormError("FORBIDDEN", "The conference keeps this form, so it can't be deleted.");
    }
    await lockSubmissionForDelete(tx, submission);
    await writeAuditLog({
      actorUserId: admin.id,
      action: "CLUB_FORM_SUBMISSION_DELETED",
      entityType: "ClubFormSubmission",
      entityId: submission.id,
      summary: "Deleted a filled club form after the director's request was approved.",
      metadata: {
        viewerKind: "STAFF",
        organizationId: request.organizationId,
        templateKey: request.templateKey,
        status: submission.status,
        enteredVia: submission.enteredVia,
        hadSensitiveAnswers: submission.hasSensitiveAnswers,
        hadLink: submission.linkId !== null,
        addedToRoster: submission.rosterAction !== null,
        deletionRequestId: request.id,
      },
    }, tx);
    await tx.clubFormDeletionRequest.update({ where: { id: request.id }, data: { status: "APPROVED", decidedByUserId: admin.id, decidedAt: new Date(), decisionNote: note }, select: { id: true } });
    await removeSubmissionAndLink(tx, submission);
    return { deleted: true as const };
  });
  if (outcome.deleted) await purgeOrphanedClubFormFiles();
  return outcome;
}

/** Declines, with a note the director sees, and leaves the form as it is. */
export async function declineClubFormDeletion(admin: Admin, requestId: string, rawInput: unknown) {
  const { note, emailReason } = deletionDeclineSchema.parse(rawInput);
  if (note.length < 3) throw new ClubFormError("VALIDATION_FAILED", "Say why it was declined, so the director knows.");
  const messageIds = await getPrisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "ClubFormDeletionRequest" WHERE "id" = ${requestId} FOR UPDATE`;
    const request = await tx.clubFormDeletionRequest.findFirst({ where: { id: requestId }, select: { id: true, status: true, organizationId: true, templateKey: true, requestedByAccountId: true, requestedByUserId: true } });
    if (!request) throw new ClubFormError("DELETION_REQUEST_NOT_FOUND", "That request could not be found.");
    if (request.status !== "REQUESTED") throw new ClubFormError("DELETION_REQUEST_CLOSED", "That request was already decided or cancelled.");
    await tx.clubFormDeletionRequest.update({ where: { id: request.id }, data: { status: "DECLINED", decidedByUserId: admin.id, decidedAt: new Date(), decisionNote: note }, select: { id: true } });
    await writeAuditLog({
      actorUserId: admin.id,
      action: "CLUB_FORM_DELETION_DECLINED",
      entityType: "ClubFormDeletionRequest",
      entityId: request.id,
      summary: "Declined a request to delete a filled club form.",
      metadata: { viewerKind: "STAFF", organizationId: request.organizationId, templateKey: request.templateKey },
    }, tx);
    // Whoever asked, only while they still lead this club; otherwise the club's current director and deputy.
    const leaders = await clubLeaderRecipients(tx, request.organizationId);
    const asker = request.requestedByAccountId
      ? await tx.attendeeAccount.findUnique({ where: { id: request.requestedByAccountId }, select: { email: true } })
      : null;
    const askers = leaders.filter((leader) => leader.email.trim().toLowerCase() === asker?.email.trim().toLowerCase());
    return queueDecisionEmails(tx, {
      templateKey: "CLUB_FORM_DELETION_DECLINED",
      recipients: askers.length > 0 ? askers : leaders,
      subject: "A request to delete a club form was declined",
      paragraphs: ["The conference office declined a request to delete a filled club form. The form stays as it is."],
      reason: emailReason ? note : "",
      decisionKey: `club-form-deletion-declined:${request.id}`,
      metadata: { requestId: request.id },
    });
  });
  await deliverDecisionEmails(messageIds);
}
