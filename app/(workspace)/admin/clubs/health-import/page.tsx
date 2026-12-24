import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { HealthImportWorkspace } from "@/components/health-import-workspace";
import { HealthPrivacyAcknowledgment } from "@/components/health-privacy-acknowledgment";
import { hasClubsAdministration } from "@/modules/access/admin-roles";
import { isUnionOnlyClubsAdministrator } from "@/modules/access/club-event-access";
import { getCurrentSession } from "@/modules/access/current-session";
import { hasAcknowledgedHealthPrivacy } from "@/modules/health-records/acknowledgment";
import { healthRecordsEnabled } from "@/modules/health-records/flag";
import { AdminPageHeader } from "@/components/admin-page-header";

export const metadata: Metadata = { title: "Import health records", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * The Cognito health record import (#878). System administrators and Clubs Administrators (#1232); with
 * the Health Record feature off the page does not exist. The one-time privacy
 * notice comes first, as it does for every health surface.
 */
export default async function HealthImportPage() {
  if (!healthRecordsEnabled()) notFound();
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  if (!(await hasClubsAdministration(user))) redirect("/no-access");
  // The Union Admin role (#2365) does not open health records.
  if (user.globalRole !== "SYSTEM_ADMIN" && (await isUnionOnlyClubsAdministrator(user.id))) redirect("/no-access");
  const acknowledged = await hasAcknowledgedHealthPrivacy({ kind: "SYSTEM_ADMIN", userId: user.id });
  return (
    <>
      <AdminPageHeader path="/admin/clubs/health-import" />
      {acknowledged ? <HealthImportWorkspace /> : <HealthPrivacyAcknowledgment as="STAFF" />}
    </>
  );
}
