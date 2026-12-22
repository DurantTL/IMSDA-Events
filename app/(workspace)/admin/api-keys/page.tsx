import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { ApiKeysWorkspace } from "@/components/api-keys-workspace";
import { DetailPage } from "@/components/page-templates/detail-page";
import { getCurrentSession } from "@/modules/access/current-session";
import { listApiKeyEventChoices, listApiKeys } from "@/modules/external-api/repository";

export const metadata: Metadata = { title: "API keys" };
export const dynamic = "force-dynamic";

export default async function ApiKeysPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");

  return (
    <>
      <AdminSectionHeaderFor path="/admin/api-keys" section="system" />
      <DetailPage
        header={{
          title: "API keys",
          description: "Keys that let a partner's system connect to this one. Each key is for one partner, only the events and actions you choose, and always expires. No key can reach health information.",
        }}
      >
        <ApiKeysWorkspace events={await listApiKeyEventChoices()} initialApiKeys={await listApiKeys()} />
      </DetailPage>
    </>
  );
}
