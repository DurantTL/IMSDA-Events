import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { ClubFormFillIn } from "@/components/club-form-fill-in";
import { ClubFormSubmissionView } from "@/components/club-form-submission-view";
import { CancelClubFormDeletionRequestButton, RequestClubFormDeletionButton } from "@/components/club-form-deletion-request";
import { DeleteClubFormSubmissionButton, PrintFormButton } from "@/components/club-forms-actions";
import { getDeletionRequestForSubmission } from "@/modules/club-forms/deletion-requests";
import { UNION_CANNOT_FILL_MESSAGE, unionRoleCannotFill, clubMayDeleteSubmission } from "@/modules/club-forms/domain";
import { clubFormAllowsClubKind } from "@/modules/club-forms/definitions";
import { clubLeaderViewerFromAccess } from "@/modules/club-forms/access";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { getSubmissionForViewer, listRosterChoices } from "@/modules/club-forms/submissions";
import { fileFillDefinition } from "@/modules/club-forms/files";
import { withLiveDirectory } from "@/modules/club-forms/templates";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { clubAccessClosed } from "@/components/club-access-closed";

export const metadata: Metadata = { title: "Club form", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * One filled form of the club (#610): a clean page for the paper files, with a
 * print button. A draft can be reopened for editing with `?edit=1`. Opening a
 * form with sensitive answers writes an audit row (who, what, when; no
 * answers) before anything is read.
 */
export default async function ClubFormSubmissionPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string; submissionId: string }>;
  searchParams: Promise<{ edit?: string }>;
}) {
  const [{ organizationId, submissionId }, { edit }] = await Promise.all([params, searchParams]);
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!isClubFormsRole(access.club.role)) notFound();
  const viewer = clubLeaderViewerFromAccess(access);
  const submission = await getSubmissionForViewer(viewer, submissionId, edit ? "EDIT" : "VIEW", organizationId).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "SUBMISSION_NOT_FOUND") return null;
    throw error;
  });
  if (!submission) notFound();
  const base = `/account/clubs/${organizationId}/forms`;
  // A form with private answers is deleted by request (Caleb, Dec 8): the director asks and a Clubs Administrator decides.
  const askable = viewer.kind === "CLUB_LEADER" && viewer.actor.kind === "ATTENDEE" && submission.hasSensitiveAnswers
    && clubMayDeleteSubmission({ enteredVia: submission.enteredVia, templateKey: submission.template.key });
  const deletionRequest = askable ? await getDeletionRequestForSubmission(viewer, organizationId, submissionId) : null;

  // A form that has been switched off is read-only: only new fills and links are blocked, so the past stays visible.
  const editable = submission.status === "DRAFT" && submission.template.enabled && clubFormAllowsClubKind(submission.template.key, access.club.clubKind)
    && !unionRoleCannotFill(viewer, submission.template.sensitiveFieldKeys);
  if (edit && editable) {
    const [definition, rosterMembers] = await Promise.all([withLiveDirectory(await fileFillDefinition(viewer, organizationId, submission.template, submission.template.definition)), listRosterChoices(organizationId)]);
    return (
      <>
        <BackLink href={`${base}/submissions/${submissionId}`}>Back to this form</BackLink>
        <ClubFormFillIn
          definition={definition}
          doneHref={base}
          initialAnswers={submission.answers}
          initialRosterMemberId={submission.rosterMemberId}
          initialSubjectName={submission.subjectName}
          mode="club"
          organizationId={organizationId}
          rosterMembers={rosterMembers}
          savedFiles={submission.files}
          sectionNotes={submission.template.sectionNotes}
          sensitiveFieldKeys={submission.template.sensitiveFieldKeys}
          submissionId={submission.id}
          templateKey={submission.template.key}
        />
      </>
    );
  }

  return (
    <div className="club-form-page">
      <div className="club-form-page-actions intro-actions">
        <BackLink href={base}>Back to club forms</BackLink>
        <PrintFormButton />
        {editable && <Link className="primary-button" href={`${base}/submissions/${submissionId}?edit=1`}>Continue editing</Link>}
        {/* "Add to roster" (#721): only on a form whose template allows it, for the club's director and deputy. */}
        {submission.rosterAdd?.done && (
          <Link
            className="secondary-button"
            href={`/account/clubs/${organizationId}/roster?year=${encodeURIComponent(submission.rosterAdd.done.clubYear)}#member-${submission.rosterAdd.done.memberId}`}
            title={submission.rosterAdd.done.action === "LINKED" ? "This form was linked to an existing roster member." : undefined}
          >
            Added to roster
          </Link>
        )}
        {!submission.rosterAdd?.done && submission.rosterAdd?.available && (
          <Link className="primary-button" href={`${base}/submissions/${submissionId}/roster`}>Add to roster</Link>
        )}
        {viewer.kind === "CLUB_LEADER" && viewer.actor.kind === "ATTENDEE" && clubMayDeleteSubmission({ enteredVia: submission.enteredVia, templateKey: submission.template.key, hasSensitiveAnswers: submission.hasSensitiveAnswers }) && (
          <DeleteClubFormSubmissionButton formName={submission.template.name} organizationId={organizationId} redirectTo={base} subjectName={submission.subjectName || undefined} submissionId={submissionId} />
        )}
        {askable && deletionRequest?.status !== "REQUESTED" && (
          <RequestClubFormDeletionButton formName={submission.template.name} organizationId={organizationId} subjectName={submission.subjectName || undefined} submissionId={submissionId} />
        )}
        {askable && deletionRequest?.status === "REQUESTED" && <CancelClubFormDeletionRequestButton organizationId={organizationId} requestId={deletionRequest.id} />}
      </div>
      {deletionRequest?.status === "REQUESTED" && (
        <p className="inline-notice" data-testid="deletion-requested" role="status">Deletion requested. The conference&apos;s Clubs Administrator will decide. Your reason: {deletionRequest.reason}</p>
      )}
      {deletionRequest?.status === "DECLINED" && (
        <p className="inline-notice error" data-testid="deletion-declined" role="status">Your request to delete this form was declined: {deletionRequest.decisionNote}</p>
      )}
      {submission.status === "DRAFT" && unionRoleCannotFill(viewer, submission.template.sensitiveFieldKeys) && <p className="inline-notice" role="status">{UNION_CANNOT_FILL_MESSAGE}</p>}
      <ClubFormSubmissionView fileBase={`/api/attendee/clubs/${organizationId}/forms/files`} submission={submission} />
    </div>
  );
}
