import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { ClubMadeFormBuilder } from "@/components/club-made-form-builder";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { ClubFormError } from "@/modules/club-forms/errors";
import { getMadeFormSampleForEdit } from "@/modules/club-made-forms/samples";

export const metadata: Metadata = { title: "Edit a sample form" };
export const dynamic = "force-dynamic";

/** Edits a sample club-made form (#2099). Forms clubs already started from it are not changed. System administrators and Clubs Administrators only. */
export default async function EditMadeFormSamplePage({ params }: { params: Promise<{ sampleId: string }> }) {
  const { sampleId } = await params;
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const sample = await getMadeFormSampleForEdit(user, sampleId).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "MADE_FORM_SAMPLE_NOT_FOUND") notFound();
    throw error;
  });
  return (
    <section className="page-stack">
      <AdminPageHeader path={`/admin/club-forms/made-form-samples/${sampleId}`} />
      <StaffPageHeader
        description={`Changes here reach clubs that start from this sample from now on. ${sample.form ? "" : "This sample no longer meets the form rules, so its questions are blank: fix and save it before showing it."}`}
        primary={<Link className="secondary-button" href="/admin/club-forms/made-form-samples">Back to sample forms</Link>}
      />
      <ClubMadeFormBuilder
        formId={sample.id}
        formsHref="/admin/club-forms/made-form-samples"
        initial={sample.form ?? undefined}
        organizationId=""
        sample={{ apiBase: "/api/admin/club-forms/made-form-samples", doneHref: "/admin/club-forms/made-form-samples" }}
      />
    </section>
  );
}
