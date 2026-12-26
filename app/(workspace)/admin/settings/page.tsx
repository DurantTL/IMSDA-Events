import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PlatformSettingsWorkspace } from "@/components/platform-settings-workspace";
import { platformTabFromParam } from "@/components/platform-settings-tabs";
import { getCurrentSession } from "@/modules/access/current-session";
import { getHomepageMinistriesForAdmin } from "@/modules/system-admin/homepage-ministries";
import { getEnvironmentStatusForViewer } from "@/modules/system-admin/environment-status";
import { getLeaderDirectorySwitch } from "@/modules/leader-directory/repository";
import { getYouthAccountsSwitch } from "@/modules/youth-accounts/switch";
import { getClubChatPushSwitch } from "@/modules/club-chat/push-settings";
import { getClubChatSwitch, getClubChatTeensSwitch } from "@/modules/club-chat/switch";
import { getSpanishPagesSwitch } from "@/modules/i18n/switch";
import { getSplitPaymentsSwitch } from "@/modules/payments/split-payment-switch";
import { getClubMemberPhotosSwitch } from "@/modules/profile-photos/switch";
import { getDiscordAlertSettingsView } from "@/modules/operations/discord-alert-settings";
import { getAiImageSettingsView } from "@/modules/image-generation/key-settings";
import { getMonthUsed } from "@/modules/image-generation/header-images";
import { getWalletSettingsView } from "@/modules/wallet/settings";
import { getUnionCopySwitch } from "@/modules/access/union-copy-switch";
import { getPlatformSettings } from "@/modules/system-admin/platform-settings";
import { AdminSectionHeaderFor } from "@/components/admin-section-header";
import { FormPage } from "@/components/page-templates/form-page";

export const metadata: Metadata = { title: "Platform settings" };

export default async function PlatformSettingsPage({ searchParams }: { searchParams?: Promise<{ tab?: string }> } = {}) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (user.globalRole !== "SYSTEM_ADMIN") redirect("/no-access?from=system");

  const initialTab = platformTabFromParam((await searchParams)?.tab);

  return (
    <>
      <AdminSectionHeaderFor path="/admin/settings" section="system" />
      <FormPage header={{ title: "Platform settings", description: "Identity for the platform as a whole, and the defaults a newly created event starts from." }}>
      <PlatformSettingsWorkspace
        initialSettings={await getPlatformSettings()}
        initialMinistries={await getHomepageMinistriesForAdmin()}
        initialLeaderDirectory={await getLeaderDirectorySwitch()}
        initialYouthAccounts={await getYouthAccountsSwitch()}
        initialSpanishPages={await getSpanishPagesSwitch()}
        initialSplitPayments={await getSplitPaymentsSwitch()}
        initialClubChat={{ ...await getClubChatSwitch(), ...await getClubChatPushSwitch(), ...await getClubChatTeensSwitch() }}
        initialClubMemberPhotos={await getClubMemberPhotosSwitch()}
        initialDiscordAlerts={await getDiscordAlertSettingsView()}
        initialAiImages={await getAiImageSettingsView(await getMonthUsed())}
        initialWallet={await getWalletSettingsView()}
        initialUnionCopy={await getUnionCopySwitch()}
        environmentStatus={getEnvironmentStatusForViewer(user)}
        initialTab={initialTab}
      />
      </FormPage>
    </>
  );
}
