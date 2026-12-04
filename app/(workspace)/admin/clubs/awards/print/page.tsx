import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { VerifyCorner } from "@/components/certificate-verify-corner";
import { CertificateAutoPrint } from "@/components/certificate-auto-print";
import { CertificateRecordForm } from "@/components/certificate-record-form";
import { PrintReportButton } from "@/components/print-report-button";
import styles from "@/components/club-certificates.module.css";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { parseClubAwardQuery } from "@/modules/club-certificates/club-award-domain";
import { loadClubAwardPage, loadClubAwardPreview } from "@/modules/club-certificates/club-award-repository";
import { formatCompletionDate } from "@/modules/club-certificates/domain";
import { CERTIFICATE_LAYOUTS, describePrintLayout, groupIntoPrintSheets, parseCertificateLayout, type CertificateLayout } from "@/modules/club-certificates/layout";
import { certificateLogos, isStoredLogo, parseCertificateLogo, resolveCertificateLogo, type CertificateLogo } from "@/modules/club-certificates/logo";
import { clubAwardsPrintHref } from "@/modules/club-certificates/print-links";
import { certificateVerifyHost } from "@/modules/club-certificates/qr";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { loadBranding } from "@/modules/system-admin/branding";

export const metadata: Metadata = { title: "Club awards", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

const BASE = "/admin/clubs/awards";
const RECORD_ACTION = "/api/admin/club-award-certificates/record";

/**
 * The club award certificates to print (#2052): one certificate of recognition per picked club, one per page or two or
 * four per sheet. Opening this page only previews: each is recorded, with a verification number and a QR code to the
 * public check page, when the person presses "Record and print" (a reprint of the same club, award and date keeps its number). Same gate as the club awards page: a system administrator or an active
 * Clubs Administrator; anyone else is sent to "no access". A certificate holds the club's name, the award, the date and the
 * conference's name, and nothing else.
 */
export default async function ClubAwardPrintPage({
  searchParams,
}: {
  searchParams: Promise<{ award?: string | string[]; date?: string | string[]; club?: string | string[]; layout?: string | string[]; logo?: string | string[]; printed?: string | string[]; problem?: string | string[] }>;
}) {
  const query = await searchParams;
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const parsed = parseClubAwardQuery(query);
  // A signed-in person without the role must not learn anything from this page, so the role is checked before the query's problems are shown.
  const result = parsed.ok ? await loadClubAwardPreview(user, parsed.input) : null;
  if (!parsed.ok) {
    if (!(await loadClubAwardPage(user))) redirect("/no-access");
    return (
      <>
        <div className={styles.printTools}><BackLink href={BASE}>Back to club award certificates</BackLink></div>
        <p className="inline-notice" role="alert">{parsed.message}</p>
      </>
    );
  }
  if (!result) redirect("/no-access");
  const host = certificateVerifyHost();
  const branding = await loadBranding();
  const siteOrigin = siteBaseUrl();
  const layout = parseCertificateLayout(query.layout);
  const notRecorded = result.sheets.filter((sheet) => sheet.code === null).length;
  const pages = groupIntoPrintSheets(result.sheets, layout);
  // An explicit logo applies to every certificate; without one, each certificate uses its own club's logo.
  const logoChoice = parseCertificateLogo(query.logo);
  const printHref = (nextLayout: CertificateLayout, nextLogo: CertificateLogo | null) => clubAwardsPrintHref(parsed.input, { layout: nextLayout, logo: nextLogo });
  const layoutHref = (value: CertificateLayout) => printHref(value, logoChoice);
  const logoHref = (value: CertificateLogo | null) => printHref(layout, value);
  return (
    <>
      <div className={styles.printTools}>
        <BackLink href={BASE}>Back to club award certificates</BackLink>
        {result.sheets.length > 0 && (
          <nav aria-label="Layout" className={styles.layoutChoice}>
            <span className={styles.layoutLabel}>Layout</span>
            {CERTIFICATE_LAYOUTS.map((entry) => (
              <Link aria-current={entry.value === layout ? "true" : undefined} className={styles.layoutOption} href={layoutHref(entry.value)} key={entry.value} replace>{entry.label}</Link>
            ))}
          </nav>
        )}
        {result.sheets.length > 0 && (
          <nav aria-label="Logo" className={styles.layoutChoice}>
            <span className={styles.layoutLabel}>Logo</span>
            <Link aria-current={logoChoice === null ? "true" : undefined} className={styles.layoutOption} href={logoHref(null)} replace>Each club&apos;s own</Link>
            {certificateLogos(branding, siteOrigin).map((entry) => (
              <Link aria-current={entry.value === logoChoice ? "true" : undefined} className={styles.layoutOption} href={logoHref(entry.value)} key={entry.value} replace>{entry.label}</Link>
            ))}
          </nav>
        )}
        {result.sheets.length > 0 && notRecorded === 0 && <PrintReportButton label="Print" primary />}
      </div>
      {query.problem !== undefined && notRecorded > 0 && <p className="inline-notice" role="alert">The certificates could not all be recorded. Some may already be recorded; press Record and print again to finish.</p>}
      {notRecorded > 0 && (
        <CertificateRecordForm
          action={RECORD_ACTION}
          fields={[["award", parsed.input.awardName], ["date", parsed.input.awardDate], ...parsed.input.clubIds.map((id) => ["club", id] as const), ["layout", layout], ...(logoChoice ? [["logo", logoChoice] as const] : [])]}
          notRecorded={notRecorded}
          recorded={result.sheets.length - notRecorded}
        />
      )}
      {query.printed !== undefined && result.sheets.length > 0 && notRecorded === 0 && <CertificateAutoPrint />}
      {result.sheets.length === 0
        ? <p className="inline-notice">Nothing to print. Go back and pick active clubs.</p>
        : (
          <>
            <p className={`${styles.meta} ${styles.printTools}`}>{`${describePrintLayout(result.sheets.length, layout)}. In the print window, choose Save as PDF to keep a file.`}</p>
            {notRecorded > 0 && <p className={styles.printNote}>These certificates are not recorded yet, so they are not printed. Open this page on screen and choose Record and print.</p>}
            <div {...(layout === "1" ? {} : { "aria-label": "Preview of the printed sheets", role: "region", tabIndex: 0 })} className={[styles.sheets, styles[`layout${layout}`], notRecorded > 0 ? styles.unrecorded : null].filter(Boolean).join(" ")}>
              {pages.map((page) => (
                <div className={styles.page} key={page[0]!.organizationId}>
                  {page.map((sheet) => {
                    const sheetLogo = resolveCertificateLogo(logoChoice, sheet.clubKind, branding, siteOrigin);
                    return (
                    <section aria-label={`Certificate for ${sheet.clubName}: ${sheet.awardName}`} className={styles.certificate} key={sheet.organizationId}>
                      <div className={styles.head}>
                        <Image alt="" aria-hidden="true" className={styles.symbol} height={72} src={sheetLogo.path} unoptimized={isStoredLogo(sheetLogo)} width={72} />
                        <h2 className={styles.heading}>Certificate of recognition</h2>
                      </div>
                      <div className={styles.body}>
                        <p className={styles.lead}>presented to</p>
                        <p className={styles.name}>{sheet.clubName}</p>
                        <p className={styles.lead}>for</p>
                        <p className={styles.what}>{sheet.awardName}</p>
                        <p className={styles.when}>{formatCompletionDate(result.awardDate)}</p>
                        <p className={styles.club}>{result.conferenceName}</p>
                      </div>
                      <div className={styles.foot}>
                        <div className={styles.signatures}>
                          <span className={styles.signature}>Conference Youth Director</span>
                          <span className={styles.signature}>Date</span>
                        </div>
                        {sheet.code === null ? <div className={styles.verify}><span className={`${styles.verifyText} ${styles.verifyPending}`}>Number given when recorded</span></div> : <VerifyCorner code={sheet.code} host={host} />}
                      </div>
                    </section>
                    );
                  })}
                </div>
              ))}
            </div>
          </>
        )}
    </>
  );
}
