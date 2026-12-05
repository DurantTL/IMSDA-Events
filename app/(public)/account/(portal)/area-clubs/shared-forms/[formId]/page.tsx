import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { MadeFormCsvButton } from "@/components/club-made-form-csv-button";
import { SharedFormAnswers } from "@/components/club-made-form-shared";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { ClubFormError } from "@/modules/club-forms/errors";
import { resolveCoordinatorHelper } from "@/modules/club-made-forms/access";
import { openSharedMadeForm } from "@/modules/club-made-forms/help-access";

export const metadata: Metadata = { title: "Shared form", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * One club-made form shared with this Area Coordinator (#2099), read only. The server checks a live grant on this request, so
 * a grant that has ended or been removed answers "not found" at once. Each opening is logged without any answer.
 */
export default async function SharedFormPage({ params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const helper = await resolveCoordinatorHelper();
  if (!helper) notFound();
  const shared = await openSharedMadeForm(helper, formId).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "MADE_FORM_NOT_FOUND") notFound();
    throw error;
  });
  return (
    <>
      <BackLink href="/account/area-clubs/shared-forms">Back to shared with you</BackLink>
      <section className="public-manage-card" aria-labelledby="shared-form-heading">
        <p className="public-registration-eyebrow">{`Shared with you by ${shared.clubName}`}</p>
        <h2 id="shared-form-heading">{shared.tracking.name}</h2>
        <p className="field-help">{shared.endsAt ? `You can read this until ${formatInConferenceTime(shared.endsAt, { month: "short", day: "numeric", year: "numeric" })}.` : "You can read this until the club removes your access."} Read only.</p>
        {shared.tracking.note && <p>{shared.tracking.note}</p>}
        <h3>Questions</h3>
        <ol>{shared.tracking.questions.map((question, index) => <li key={index}>{question.label}</li>)}</ol>
        <div className="intro-actions">
          <MadeFormCsvButton url={`/api/attendee/area-clubs/shared-forms/${encodeURIComponent(formId)}/csv`} />
        </div>
      </section>
      <SharedFormAnswers tracking={shared.tracking} />
    </>
  );
}
