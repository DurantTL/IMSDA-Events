import type { Metadata } from "next";
import Image from "next/image";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import styles from "@/components/club-certificates.module.css";
import { PrintReportButton } from "@/components/print-report-button";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { isStoredLogo, resolveCertificateLogo } from "@/modules/club-certificates/logo";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { loadBranding } from "@/modules/system-admin/branding";
import { canManageClubCourses, courseDateText } from "@/modules/training-courses/domain";
import { loadClubCourseCertificate } from "@/modules/training-courses/repository";

export const metadata: Metadata = { title: "Course certificate" };
export const dynamic = "force-dynamic";

/**
 * A printable certificate for one course passed (#493), laid out like the class and honor certificates. Only the club's
 * own director and deputy; it holds a name, the course, the dates and the club. It carries no verification number.
 */
export default async function ClubCourseCertificatePage({ params }: { params: Promise<{ organizationId: string; completionId: string }> }) {
  const { organizationId, completionId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (access.actor.kind !== "ATTENDEE" || !canManageClubCourses(access.capabilities)) notFound();
  const certificate = await loadClubCourseCertificate(organizationId, completionId);
  if (!certificate) notFound();
  const logo = resolveCertificateLogo(null, certificate.clubKind, await loadBranding(), siteBaseUrl());
  return (
    <>
      <div className={styles.printTools}>
        <BackLink href={`/account/clubs/${organizationId}/courses`}>Back to courses</BackLink>
        <PrintReportButton label="Print" primary />
      </div>
      <p className={`${styles.meta} ${styles.printTools}`}>One landscape page. In the print window, choose Save as PDF to keep a file.</p>
      <div className={styles.sheets}>
        <div className={styles.page}>
          <section aria-label={`Certificate for ${certificate.name}: ${certificate.courseTitle}`} className={styles.certificate}>
            <div className={styles.head}>
              <Image alt="" aria-hidden="true" className={styles.symbol} height={72} src={logo.path} unoptimized={isStoredLogo(logo)} width={72} />
              <h2 className={styles.heading}>Certificate of completion</h2>
            </div>
            <div className={styles.body}>
              <p className={styles.lead}>This certifies that</p>
              <p className={styles.name} translate="no">{certificate.name}</p>
              <p className={styles.lead}>has completed the course</p>
              <p className={styles.what}>{certificate.courseTitle}</p>
              <p className={styles.when}>{courseDateText(certificate.completedOn)}</p>
              {certificate.expiresOn ? <p className={styles.when}>{`Valid until ${courseDateText(certificate.expiresOn)}`}</p> : null}
              <p className={styles.club}>{certificate.clubName}</p>
            </div>
            <div className={styles.foot}>
              <div className={styles.signatures}>
                <span className={styles.signature}>Director</span>
                <span className={styles.signature}>Date</span>
              </div>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}
