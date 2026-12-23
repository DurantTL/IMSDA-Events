import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { EadventistSyncWorkspace } from "@/components/eadventist-sync-workspace";
import { FormPage } from "@/components/page-templates/form-page";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { getCurrentSession } from "@/modules/access/current-session";
import { eadventistSyncState } from "@/modules/organizations/eadventist-sync-repository";

export const metadata: Metadata = { title: "Sync with eAdventist" };

export default async function EadventistSyncPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");
  const lists = await eadventistSyncState();
  return (
    <>
      <AdminSectionHeaderFor path="/admin/organizations/eadventist" section="system" />
      <FormPage header={{ title: "Sync with eAdventist", description: "Fetch churches, schools and their officers, review what would change, then save. Fetch churches and schools first." }}>
        <EadventistSyncWorkspace lists={lists} />
      </FormPage>
    </>
  );
}
