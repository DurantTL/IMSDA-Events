import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SharedFormsTable } from "@/components/club-made-form-shared";
import { StaffPageHeader } from "@/components/staff-page-header";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { resolveStaffHelper } from "@/modules/club-made-forms/access";
import { listFormsSharedWithHelper } from "@/modules/club-made-forms/help-access";

export const metadata: Metadata = { title: "Shared with you" };
export const dynamic = "force-dynamic";

/**
 * Club-made forms a club asked this staff member to help with (#2099). Only forms named in the person's own live
 * grants are listed, with no answers. Holding a staff role, system administrator included, shows nothing without a grant.
 */
export default async function StaffSharedFormsPage() {
  const helper = await resolveStaffHelper();
  if (!helper) redirect(await staffLoginRedirectPath());
  const forms = await listFormsSharedWithHelper(helper);
  return (
    <section className="page-stack">
      <StaffPageHeader description="Forms a club made and asked you to help with. You can read the answers until the time the club chose ends." />
      {forms.length === 0
        ? <p className="field-help">No club has shared a form with you right now.</p>
        : <SharedFormsTable base="/home/shared-forms" forms={forms} />}
    </section>
  );
}
