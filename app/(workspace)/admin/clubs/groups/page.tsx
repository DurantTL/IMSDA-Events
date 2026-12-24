import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { ClubGroupsAdmin } from "@/components/club-groups-admin";
import { PageHeader } from "@/components/page-header";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { currentAgreement } from "@/modules/club-chat/agreement";
import { listOpenChatReports, listPendingChatRequests, listStaffChatGroups } from "@/modules/club-chat/staff-repository";
import { isClubChatEnabled } from "@/modules/club-chat/switch";
import { isClubChatTeensOn } from "@/modules/club-chat/teens";

export const metadata: Metadata = { title: "Club groups" };
export const dynamic = "force-dynamic";

/** Conference staff: club groups and reported messages (docs/CLUB-GROUP-CHAT.md). Not found while switched off. */
export default async function ClubGroupsAdminPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  if (!(await isClubChatEnabled())) notFound();
  const [groups, reports, requests, agreement] = await Promise.all([listStaffChatGroups(), listOpenChatReports(), listPendingChatRequests(), currentAgreement()]);
  return (
    <>
      <AdminPageHeader path="/admin/clubs/groups" />
      <div className="page-stack">
        <PageHeader title="Club groups" description="Private club conversations. You read a message only when a member reports it." />
        <ClubGroupsAdmin initialGroups={groups} initialReports={reports} initialRequests={requests} initialAgreement={agreement} teensOn={await isClubChatTeensOn()} />
      </div>
    </>
  );
}
