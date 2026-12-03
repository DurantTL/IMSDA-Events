import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { VerifyCorner } from "@/components/certificate-verify-corner";
import { PrintReportButton } from "@/components/print-report-button";
import styles from "@/components/club-certificates.module.css";
import { formatPersonName } from "@/lib/person-name";
import { certificateActor } from "@/modules/club-certificates/actor";
import { formatCompletionDate } from "@/modules/club-certificates/domain";
import { certificateVerifyHost } from "@/modules/club-certificates/qr";
import { CERTIFICATE_LAYOUTS, describePrintLayout, groupIntoPrintSheets, parseCertificateLayout, type CertificateLayout } from "@/modules/club-certificates/layout";
import { certificateLogos, isStoredLogo, parseCertificateLogo, resolveCertificateLogo, type CertificateLogo } from "@/modules/club-certificates/logo";
import { loadCertificateSheets } from "@/modules/club-certificates/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { siteBaseUrl } from "@/modules/calendar/subscribe";
import { loadBranding } from "@/modules/system-admin/branding";

export const metadata: Metadata = { title: "Print certificates" };
export const dynamic = "force-dynamic";

/**
 * One landscape certificate per printed page (#1696), for the `items` in the query. The server keeps only items that are
 * current completions of people on this club's active roster; anything else is dropped. A certificate holds a name, what
 * was completed, the date and the club, and nothing else from the roster; printing records it with a verification number
 * (a reprint keeps its number) and a QR code to the public check page. Same gate as the certificates page.
 */
export default async function ClubCertificatePrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ items?: string | string[]; layout?: string | string[]; logo?: string | string[] }>;
}) {
  const [{ organizationId }, { items, layout: layoutParam, logo: logoParam }] = await Promise.all([params, searchParams]);
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const result = await loadCertificateSheets(organizationId, access.capabilities, items, certificateActor(access.actor));
  if (!result) notFound();
  const host = certificateVerifyHost();
  const layout = parseCertificateLayout(layoutParam);
  const pages = groupIntoPrintSheets(result.sheets, layout);
  const logoChoice = parseCertificateLogo(logoParam);
  const branding = await loadBranding();
  const siteOrigin = siteBaseUrl();
  const logo = resolveCertificateLogo(logoChoice, result.clubKind, branding, siteOrigin);
  // The links keep the picked completions, and the layout and logo that were chosen (no logo is added until one is picked).
  const printHref = (nextLayout: CertificateLayout, nextLogo: CertificateLogo | null) => {
    const query = new URLSearchParams();
    for (const item of Array.isArray(items) ? items : items ? [items] : []) query.append("items", item);
    if (nextLayout !== "1") query.set("layout", nextLayout);
    if (nextLogo) query.set("logo", nextLogo);
    const text = query.toString();
    return `/account/clubs/${organizationId}/certificates/print${text ? `?${text}` : ""}`;
  };
  const layoutHref = (value: CertificateLayout) => printHref(value, logoChoice);
  const logoHref = (value: CertificateLogo) => printHref(layout, value);
  return (
    <>
      <div className={styles.printTools}>
        <BackLink href={`/account/clubs/${organizationId}/certificates`}>Back to certificates</BackLink>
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
            {certificateLogos(branding, siteOrigin).map((entry) => (
              <Link aria-current={entry.value === logo.value ? "true" : undefined} className={styles.layoutOption} href={logoHref(entry.value)} key={entry.value} replace>{entry.label}</Link>
            ))}
          </nav>
        )}
        {result.sheets.length > 0 && <PrintReportButton label="Print" primary />}
      </div>
      {result.sheets.length === 0
        ? <p className="inline-notice">Nothing to print. Go back and pick the completions to print.</p>
        : (
          <>
            <p className={`${styles.meta} ${styles.printTools}`}>{`${describePrintLayout(result.sheets.length, layout)}. In the print window, choose Save as PDF to keep a file.`}</p>
            <div {...(layout === "1" ? {} : { "aria-label": "Preview of the printed sheets", role: "region", tabIndex: 0 })} className={`${styles.sheets} ${styles[`layout${layout}`]}`}>
              {pages.map((page) => (
                <div className={styles.page} key={page[0]!.key}>
                  {page.map((sheet) => (
                    <section aria-label={`Certificate for ${formatPersonName(sheet)}: ${sheet.title}`} className={styles.certificate} key={sheet.key}>
                      <div className={styles.head}>
                        <Image alt="" aria-hidden="true" className={styles.symbol} height={72} src={logo.path} unoptimized={isStoredLogo(logo)} width={72} />
                        <h2 className={styles.heading}>Certificate of completion</h2>
                      </div>
                      <div className={styles.body}>
                        <p className={styles.lead}>This certifies that</p>
                        <p className={styles.name}>{formatPersonName(sheet)}</p>
                        <p className={styles.lead}>has completed</p>
                        <p className={styles.what}>{sheet.title}</p>
                        <p className={styles.when}>{formatCompletionDate(sheet.completedOn)}</p>
                        <p className={styles.club}>{result.clubName}</p>
                      </div>
                      <div className={styles.foot}>
                        <div className={styles.signatures}>
                          <span className={styles.signature}>Director</span>
                          <span className={styles.signature}>Date</span>
                        </div>
                        <VerifyCorner code={sheet.code} host={host} />
                      </div>
                    </section>
                  ))}
                </div>
              ))}
            </div>
          </>
        )}
    </>
  );
}
