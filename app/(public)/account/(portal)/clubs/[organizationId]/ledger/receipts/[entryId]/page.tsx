import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ExactValue, Money } from "@/components/exact-value";
import { PrintReportButton } from "@/components/print-report-button";
import styles from "@/components/club-dues.module.css";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_LEDGER_FEATURE_KEY } from "@/modules/club-ledger/domain";
import { clubDuesMethodLabels, type ClubDuesMethod } from "@/modules/club-ledger/dues-domain";
import { loadClubLedgerReceipt } from "@/modules/club-ledger/dues-repository";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Receipt" };
export const dynamic = "force-dynamic";

const dayLabel = (date: string) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" });

/**
 * A printable receipt for one money-in line of the club ledger (#1693): the club, the date, the amount, who paid, the
 * category, how it was paid and a receipt number made from the line's own id (the same number every time). It holds
 * nothing else about the person. A voided line says so on the receipt. Same gate as the ledger.
 */
export default async function ClubLedgerReceiptPage({ params }: { params: Promise<{ organizationId: string; entryId: string }> }) {
  const { organizationId, entryId } = await params;
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  if (!(await isClubFeatureEnabled(organizationId, CLUB_LEDGER_FEATURE_KEY))) notFound();
  if (!access.capabilities.editProfile) return clubAccessClosed({ state: "ROLE_NOT_ALLOWED" });
  const receipt = await loadClubLedgerReceipt(organizationId, access.capabilities, entryId);
  if (!receipt) notFound();
  const method = receipt.method && receipt.method in clubDuesMethodLabels ? clubDuesMethodLabels[receipt.method as ClubDuesMethod] : null;
  return (
    <>
      <div className={styles.printTools}>
        <BackLink href={`/account/clubs/${organizationId}/ledger`}>Back to the ledger</BackLink>
        <PrintReportButton label="Print receipt" primary />
      </div>
      <p className={styles.sheetFoot}>In the print window, choose Save as PDF to keep a file.</p>
      <article aria-labelledby="club-receipt-heading" className={styles.sheet}>
        <header className={styles.sheetHead}>
          <p className={styles.sheetClub}><ExactValue>{receipt.clubName}</ExactValue></p>
          <h2 className={styles.sheetTitle} id="club-receipt-heading">Receipt</h2>
          <p className={styles.sheetNumber}>{"Receipt number "}<ExactValue>{receipt.receiptNumber}</ExactValue></p>
        </header>
        {receipt.isVoided ? <p className={styles.voidNote}>{`This payment was voided and no longer counts.${receipt.voidReason ? ` Reason: ${receipt.voidReason}` : ""}`}</p> : null}
        <dl className={styles.facts}>
          <div><dt>Amount received</dt><dd className={styles.big}><Money cents={receipt.amountCents} /></dd></div>
          <div><dt>Date</dt><dd>{dayLabel(receipt.occurredOn)}</dd></div>
          <div><dt>Received from</dt><dd>{receipt.payerName ? <ExactValue>{receipt.payerName}</ExactValue> : "Not recorded"}</dd></div>
          <div><dt>Category</dt><dd>{receipt.category}</dd></div>
          <div><dt>For</dt><dd>{receipt.description}</dd></div>
          {method ? <div><dt>Paid by</dt><dd>{method}{receipt.checkNumber ? <>{", check "}<ExactValue>{receipt.checkNumber}</ExactValue></> : null}</dd></div> : null}
        </dl>
        <p className={styles.sheetFoot}>Recorded in the club&apos;s own ledger. This is the club&apos;s record of money received; no payment was taken through this site.</p>
      </article>
    </>
  );
}
