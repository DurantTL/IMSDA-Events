import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Pencil } from "lucide-react";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubFormsStatus } from "@/components/club-forms-status";
import { CopyMadeFormButton, ReplyAlertSettings } from "@/components/club-made-form-extras";
import { MadeFormCsvButton } from "@/components/club-made-form-csv-button";
import { MadeFormHelpSection } from "@/components/club-made-form-help";
import { CloseMadeFormButton, DeleteMadeFormDraftButton, SendMadeFormPanel } from "@/components/club-made-form-actions";
import { MadeFormReplies, MadeFormTotals, MadeFormTrackingTable } from "@/components/club-made-form-tables";
import { CLUB_FORM_LINK_DEFAULT_DAYS, isClubFormsRole } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { madeFormsViewerFromAccess } from "@/modules/club-made-forms/access";
import { madeFormQuestionTypeLabel } from "@/modules/club-made-forms/domain";
import { CLUB_FORM_ALERT_MAX_RECIPIENTS } from "@/modules/club-forms/alert-recipients";
import { getMadeFormReplyAlertEmails } from "@/modules/club-made-forms/reply-alert";
import { getMadeFormHelpPanel } from "@/modules/club-made-forms/help-access";
import { getMadeFormTracking, listMadeFormRosterChoices } from "@/modules/club-made-forms/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Club-made form", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const statusText = {
  DRAFT: "Draft: you can still edit the questions. Sending locks them.",
  OPEN: "Sent: you can send and resend. The questions are locked.",
  CLOSED: "Closed: no more can be sent. Answers stay on file.",
} as const;

/** One club-made form's page (#2098): the questions, sending, who has answered, totals, each reply with Paid, and Close. */
export default async function ClubMadeFormPage({ params }: { params: Promise<{ organizationId: string; formId: string }> }) {
  const { organizationId, formId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!isClubFormsRole(access.club.role)) notFound();
  const base = `/account/clubs/${organizationId}/forms`;
  const made = madeFormsViewerFromAccess(access);
  if ("refused" in made) {
    return (
      <>
        <BackLink href={base}>Back to club forms</BackLink>
        <section className="public-manage-card" data-testid="made-forms-refused"><p>{made.refused}</p></section>
      </>
    );
  }
  const tracking = await getMadeFormTracking(made.viewer, organizationId, formId).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "MADE_FORM_NOT_FOUND") notFound();
    throw error;
  });
  const replyAlertEmails = await getMadeFormReplyAlertEmails(made.viewer, organizationId, formId);
  const sendable = tracking.status !== "CLOSED";
  const choices = sendable ? await listMadeFormRosterChoices(made.viewer, organizationId, formId) : [];
  const helpPanel = await getMadeFormHelpPanel(made.viewer, organizationId, formId);

  return (
    <>
      <BackLink href={base}>Back to club forms</BackLink>
      <section className="public-manage-card" aria-labelledby="made-form-heading">
        <p className="public-registration-eyebrow">{`${access.club.name} · Club year ${tracking.clubYear}`}</p>
        <h2 id="made-form-heading">{tracking.name}</h2>
        <p className="field-help">{statusText[tracking.status]}</p>
        <ClubFormsStatus />
        {tracking.note && <p>{tracking.note}</p>}
        {tracking.fee && <p data-testid="made-form-fee-summary">Fee: {tracking.feeSummary}. {tracking.fee.payerPaysCardFee ? "Families pay the card fee." : "Your club pays the card fee."}</p>}
        <h3>Questions</h3>
        <ol>
          {tracking.questions.map((question, index) => <li key={index}>{question.label} <small className="field-help">({madeFormQuestionTypeLabel[question.type]}{question.required ? ", required" : ""})</small></li>)}
        </ol>
        <div className="intro-actions">
          {tracking.status === "DRAFT" && <Link className="secondary-button" href={`${base}/made/${formId}/edit`}><Pencil aria-hidden="true" size={14} /> Edit draft</Link>}
          {tracking.counts.ANSWERED === 0 && <DeleteMadeFormDraftButton formId={formId} formsHref={base} organizationId={organizationId} sent={tracking.status !== "DRAFT"} />}
          <CopyMadeFormButton formId={formId} formName={tracking.name} formsHref={base} organizationId={organizationId} />
          {tracking.status === "OPEN" && <CloseMadeFormButton formId={formId} organizationId={organizationId} waitingCount={tracking.counts.WAITING} />}
        </div>
      </section>

      <section className="public-manage-card" aria-labelledby="made-form-reply-alert-heading">
        <h2 id="made-form-reply-alert-heading">Email me when a family answers</h2>
        <ReplyAlertSettings formId={formId} initial={replyAlertEmails} max={CLUB_FORM_ALERT_MAX_RECIPIENTS} organizationId={organizationId} />
      </section>

      {sendable && (
        <section className="public-manage-card" aria-labelledby="made-form-send-heading">
          <h2 id="made-form-send-heading">Choose families and send</h2>
          <SendMadeFormPanel
            choices={choices}
            defaultDays={CLUB_FORM_LINK_DEFAULT_DAYS}
            formId={formId}
            organizationId={organizationId}
            rosterHref={`/account/clubs/${organizationId}/roster`}
          />
        </section>
      )}

      <section className="public-manage-card" aria-labelledby="made-form-answers-heading">
        <h2 id="made-form-answers-heading">Who has answered</h2>
        {tracking.status !== "DRAFT" && (
          <div className="intro-actions">
            <MadeFormCsvButton url={`/api/attendee/clubs/${encodeURIComponent(organizationId)}/forms/made/${encodeURIComponent(formId)}/csv`} />
          </div>
        )}
        <p className="field-help" data-testid="made-form-counts">
          {tracking.counts.ANSWERED} answered, {tracking.counts.WAITING} waiting, {tracking.counts.EXPIRED} link expired.
        </p>
        {tracking.members.length === 0
          ? <p className="field-help">Nothing sent yet. Choose families above to send the first ones.</p>
          : <MadeFormTrackingTable formId={formId} members={tracking.members} open={tracking.status === "OPEN"} organizationId={organizationId} />}
      </section>

      {tracking.totals.length > 0 && tracking.counts.ANSWERED > 0 && (
        <section className="public-manage-card" aria-labelledby="made-form-totals-heading">
          <h2 id="made-form-totals-heading">Totals</h2>
          <MadeFormTotals totals={tracking.totals} />
        </section>
      )}

      {tracking.counts.ANSWERED > 0 && (
        <section className="public-manage-card" aria-labelledby="made-form-replies-heading">
          <h2 id="made-form-replies-heading">Answers</h2>
          <p className="field-help">
            {tracking.fee
              ? "Each answer shows what the family owed and whether it was paid by card, paid by hand or is unpaid. Card payments go to your club's own payment account; refunds are made there. Tick Paid yourself when you collect a payment by hand: that closes the card payment for that family."
              : "Tick Paid yourself when you have collected a payment. Nothing is charged here."}
          </p>
          <MadeFormReplies formId={formId} hasFee={tracking.fee !== null} members={tracking.members} organizationId={organizationId} />
        </section>
      )}

      <section className="public-manage-card" aria-labelledby="made-form-help-heading">
        <h2 id="made-form-help-heading">Ask for help</h2>
        <p className="field-help">Nobody outside your club reads these answers unless you ask for help and give access. Choose one person, and one form, for a set time.</p>
        <MadeFormHelpSection formId={formId} organizationId={organizationId} panel={helpPanel} />
      </section>
    </>
  );
}
