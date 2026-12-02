import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ExactValue } from "@/components/exact-value";
import { PrintReportButton } from "@/components/print-report-button";
import styles from "@/components/club-certificates.module.css";
import { BRAND_SYMBOL_PATH } from "@/lib/brand";
import { formatPersonName } from "@/lib/person-name";
import { certificateActor } from "@/modules/club-certificates/actor";
import { formatCertificateCode, formatCompletionDate } from "@/modules/club-certificates/domain";
import { certificateQr, certificateVerifyHost, certificateVerifyUrl } from "@/modules/club-certificates/qr";
import { CERTIFICATE_LAYOUTS, describePrintLayout, groupIntoPrintSheets, parseCertificateLayout, type CertificateLayout } from "@/modules/club-certificates/layout";
import { loadCertificateSheets } from "@/modules/club-certificates/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Print certificates" };
export const dynamic = "force-dynamic";

/** The small check corner of a certificate (#2052): a QR code to the public check page, the number, and where to check it by hand. */
function VerifyCorner({ code, host }: { code: string; host: string }) {
  const qr = certificateQr(certificateVerifyUrl(code));
  return (
    <div className={styles.verify}>
      <svg aria-label="QR code that opens the page to check this certificate" className={styles.verifyQr} role="img" shapeRendering="crispEdges" viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}>
        <path d={qr.path} fill="currentColor" />
      </svg>
      <span className={styles.verifyText}>
        <span>{"Verification number "}<ExactValue>{formatCertificateCode(code)}</ExactValue></span>
        <span>{"Check it at "}<ExactValue>{`${host}/verify`}</ExactValue></span>
      </span>
    </div>
  );
}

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
  searchParams: Promise<{ items?: string | string[]; layout?: string | string[] }>;
}) {
  const [{ organizationId }, { items, layout: layoutParam }] = await Promise.all([params, searchParams]);
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const result = await loadCertificateSheets(organizationId, access.capabilities, items, certificateActor(access.actor));
  if (!result) notFound();
  const host = certificateVerifyHost();
  const layout = parseCertificateLayout(layoutParam);
  const pages = groupIntoPrintSheets(result.sheets, layout);
  const layoutHref = (value: CertificateLayout) => {
    const query = new URLSearchParams();
    for (const item of Array.isArray(items) ? items : items ? [items] : []) query.append("items", item);
    if (value !== "1") query.set("layout", value);
    const text = query.toString();
    return `/account/clubs/${organizationId}/certificates/print${text ? `?${text}` : ""}`;
  };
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
                        <Image alt="" aria-hidden="true" className={styles.symbol} height={72} src={BRAND_SYMBOL_PATH} width={72} />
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
