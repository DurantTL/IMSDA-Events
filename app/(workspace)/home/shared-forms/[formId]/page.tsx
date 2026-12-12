import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { MadeFormCsvButton } from "@/components/club-made-form-csv-button";
import { SharedFormAnswers } from "@/components/club-made-form-shared";
import { formatInConferenceTime } from "@/modules/calendar/conference-format";
import { StaffPageHeader } from "@/components/staff-page-header";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { ClubFormError } from "@/modules/club-forms/errors";
import { resolveStaffHelper } from "@/modules/club-made-forms/access";
import { openSharedMadeForm } from "@/modules/club-made-forms/help-access";

export const metadata: Metadata = { title: "Shared form" };
export const dynamic = "force-dynamic";

/**
 * One club-made form shared with this staff member (#2099), read only. The server checks a live grant on this request, so a
 * grant that has ended or been removed answers "not found" at once, and a staff role (system administrator included) opens
 * nothing without one. Each opening is logged without any answer.
 */
export default async function StaffSharedFormPage({ params }: { params: Promise<{ formId: string }> }) {
  const { formId } = await params;
  const helper = await resolveStaffHelper();
  if (!helper) redirect(await staffLoginRedirectPath());
  const shared = await openSharedMadeForm(helper, formId).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "MADE_FORM_NOT_FOUND") notFound();
    throw error;
  });
  return (
    <section className="page-stack">
      <BackLink href="/home/shared-forms" variant="staff">Back to shared with you</BackLink>
      <StaffPageHeader description={`Shared with you by ${shared.clubName}. ${shared.endsAt ? `You can read this until ${formatInConferenceTime(shared.endsAt, { month: "short", day: "numeric", year: "numeric" })}.` : "You can read this until the club removes your access."} Read only.`} />
      <section className="public-manage-card" aria-labelledby="shared-form-heading">
        <h2 id="shared-form-heading">{shared.tracking.name}</h2>
        {shared.tracking.note && <p>{shared.tracking.note}</p>}
        <h3>Questions</h3>
        <ol>{shared.tracking.questions.map((question, index) => <li key={index}>{question.label}</li>)}</ol>
        <div className="intro-actions">
          <MadeFormCsvButton url={`/api/staff/shared-forms/${encodeURIComponent(formId)}/csv`} />
        </div>
      </section>
      <SharedFormAnswers tracking={shared.tracking} />
    </section>
  );
}
