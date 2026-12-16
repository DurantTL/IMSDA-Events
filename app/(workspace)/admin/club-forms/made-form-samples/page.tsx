import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Plus } from "lucide-react";
import { AdminPageHeader } from "@/components/admin-page-header";
import { SampleFormActions } from "@/components/club-made-form-sample-admin";
import { StaffPageHeader } from "@/components/staff-page-header";
import { cardCell } from "@/components/table-card-labels";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { listMadeFormSamplesForAdmin } from "@/modules/club-made-forms/samples";

export const metadata: Metadata = { title: "Sample forms for clubs" };
export const dynamic = "force-dynamic";

/**
 * The sample forms every club's director can start a club-made form from (#2099). System administrators and Clubs Administrators only: add, edit,
 * hide or show, and delete. A club's draft started from a sample is its own, so none of this changes it.
 */
export default async function MadeFormSamplesPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  const samples = await listMadeFormSamplesForAdmin(user);

  return (
    <section className="page-stack">
      <AdminPageHeader path="/admin/club-forms/made-form-samples" />
      <StaffPageHeader
        description="Ready-made forms that a club's director sees under Start from a sample when building a club-made form. A club's draft is its own copy: changing, hiding or deleting a sample never changes a form a club already started."
        primary={<Link className="primary-button" href="/admin/club-forms/made-form-samples/new"><Plus aria-hidden="true" size={14} /> Add a sample</Link>}
        actions={<li><Link href="/admin/club-forms">Back to club forms</Link></li>}
      />
      <section className="panel">
        {samples.length === 0 ? (
          <p className="field-help">No samples yet. Clubs see Start from a sample only when at least one is shown.</p>
        ) : (
          <div className="report-table-wrap card-box">
            <table className="report-table table-cards" role="table">
              <caption className="sr-only">Sample forms for clubs</caption>
              <thead role="rowgroup">
                <tr role="row"><th role="columnheader" scope="col">Sample</th><th role="columnheader" scope="col">Questions</th><th role="columnheader" scope="col">Shown to clubs</th><th role="columnheader" scope="col"><span className="sr-only">Change</span></th></tr>
              </thead>
              <tbody role="rowgroup">
                {samples.map((sample) => (
                  <tr key={sample.id} role="row">
                    <th role="rowheader" scope="row">{sample.name}{!sample.usable && <small className="club-report-problem"> · No longer meets the form rules: edit it before showing it</small>}</th>
                    <td {...cardCell("Questions")}>{sample.questionCount}</td>
                    <td {...cardCell("Shown to clubs")}>{sample.isActive ? "Shown" : "Hidden"}</td>
                    <td {...cardCell(null)}>
                      <SampleFormActions isActive={sample.isActive} name={sample.name} sampleId={sample.id}>
                        <Link className="secondary-button" href={`/admin/club-forms/made-form-samples/${encodeURIComponent(sample.id)}`}>Edit<span className="sr-only"> {sample.name}</span></Link>
                      </SampleFormActions>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
