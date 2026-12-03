import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubMadeFormBuilder } from "@/components/club-made-form-builder";
import { isClubFormsRole } from "@/modules/club-forms/domain";
import { ClubFormError } from "@/modules/club-forms/errors";
import { madeFormsViewerFromAccess } from "@/modules/club-made-forms/access";
import { getMadeFormForEdit } from "@/modules/club-made-forms/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Edit club-made form", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/** Edits a club-made form's draft (#2098). A form that has been sent is locked, so this goes back to its page. */
export default async function EditClubMadeFormPage({ params }: { params: Promise<{ organizationId: string; formId: string }> }) {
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
  const loaded = await getMadeFormForEdit(made.viewer, organizationId, formId).catch((error: unknown) => {
    if (error instanceof ClubFormError && error.code === "MADE_FORM_NOT_FOUND") return null;
    throw error;
  });
  if (!loaded) notFound();
  if (loaded.status !== "DRAFT") redirect(`${base}/made/${formId}`);
  return (
    <>
      <BackLink href={`${base}/made/${formId}`}>Back to the form</BackLink>
      <section className="public-manage-card">
        <p className="public-registration-eyebrow">{access.club.name}</p>
        <h2>Edit draft</h2>
        <p>You can change this form until you send it. After the first send the questions are locked.</p>
      </section>
      <ClubMadeFormBuilder formId={formId} formsHref={base} initial={loaded.form} organizationId={organizationId} />
    </>
  );
}
