import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ClubAwardForm, IssuedClubAwards } from "@/components/club-awards";
import { AdminPageHeader } from "@/components/admin-page-header";
import { PortalSectionHeading } from "@/components/portal-section-heading";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { loadClubAwardPage } from "@/modules/club-certificates/club-award-repository";

export const metadata: Metadata = { title: "Club awards", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Club award certificates (#2052): the conference prints a certificate of recognition for a whole club, with a verification
 * number and QR code like the clubs' own certificates. Only a system administrator or an active Clubs Administrator;
 * anyone else is sent to "no access" and a signed-out visitor to sign in, like the other Clubs administration pages.
 * Nothing is emailed.
 */
export default async function ClubAwardsPage() {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const page = await loadClubAwardPage(user);
  if (!page) redirect("/no-access");
  return (
    <>
      <AdminPageHeader path="/admin/clubs/awards" />
      <section className="page-stack">
        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Club administration" title="Club award certificates" />
          <p className="inline-notice">These certificates are issued in the conference&apos;s name, and recording one gives it a number.</p>
          <p className="field-help">
            Print a certificate of recognition for a whole club, such as a conference award. Name the award, pick its date and the
            clubs to see a preview. Nothing is recorded until you choose Record and print; then each certificate gets a verification number
            and a QR code anyone can check, and you can print or save as a PDF from your browser. Nothing is emailed. This is for conference club staff only.
          </p>
          <ClubAwardForm clubs={page.clubs} />
        </div>
        <div className="public-manage-card">
          <PortalSectionHeading eyebrow="Club award certificates" title="Issued certificates" />
          <IssuedClubAwards rows={page.issued.rows} total={page.issued.total} />
        </div>
      </section>
    </>
  );
}
