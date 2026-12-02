import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ClubAwardForm, IssuedClubAwards } from "@/components/club-awards";
import { CoordinatorSectionHeading } from "@/components/coordinator-section-heading";
import { getCurrentSession } from "@/modules/access/current-session";
import { loadClubAwardPage } from "@/modules/club-certificates/club-award-repository";

export const metadata: Metadata = { title: "Club award certificates", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Club award certificates (#2052): the conference prints a certificate of recognition for a whole club, with a verification
 * number and QR code like the clubs' own certificates. Only a system administrator or an active Clubs Administrator;
 * anyone else, an Area Coordinator included, gets "not found". Layouts do not re-run on navigation, so the page checks for
 * itself (#657). Nothing is emailed.
 */
export default async function ClubAwardsPage() {
  const { user } = await getCurrentSession();
  const page = await loadClubAwardPage(user);
  if (!page) notFound();
  return (
    <section className="page-stack">
      <div className="public-manage-card">
        <CoordinatorSectionHeading eyebrow="Club coordination" title="Club award certificates" />
        <p className="inline-notice">These certificates are issued in the conference&apos;s name, and printing one records it.</p>
        <p className="field-help">
          Print a certificate of recognition for a whole club, such as a conference award. Name the award, pick its date and the
          clubs, then print or save as a PDF from your browser. Each certificate gets a verification number and a QR code anyone
          can check. Nothing is emailed. This is for conference club staff only.
        </p>
        <ClubAwardForm clubs={page.clubs} />
      </div>
      <div className="public-manage-card">
        <CoordinatorSectionHeading eyebrow="Club award certificates" title="Issued certificates" />
        <IssuedClubAwards rows={page.issued.rows} total={page.issued.total} />
      </div>
    </section>
  );
}
