import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { ClubMadeFormBuilder } from "@/components/club-made-form-builder";
import { StaffPageHeader } from "@/components/staff-page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";

export const metadata: Metadata = { title: "Add a sample form" };
export const dynamic = "force-dynamic";

/** Adds a sample club-made form (#2099), with the same builder and the same rules as a club's own form. System administrators and Clubs Administrators only. */
export default async function NewMadeFormSamplePage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/club-forms/made-form-samples/new" />
      <StaffPageHeader
        description="Name the sample, add a note for families and list its questions. The same rules apply as for a club's own form: no birth dates or ages, medical or diet details, or insurance, social security or ID numbers."
        primary={<Link className="secondary-button" href="/admin/club-forms/made-form-samples">Back to sample forms</Link>}
      />
      <ClubMadeFormBuilder formsHref="/admin/club-forms/made-form-samples" organizationId="" sample={{ apiBase: "/api/admin/club-forms/made-form-samples", doneHref: "/admin/club-forms/made-form-samples" }} />
    </section>
  );
}
