import Link from "next/link";
import { clubAutopayEnabled } from "@/modules/club-payments/autopay-domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubCardPaymentsGuide } from "@/components/club-card-payments-guide";
import styles from "@/components/club-card-payments-guide.module.css";
import { loadClubCardPaymentsPage } from "@/modules/club-payments/page-data";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Help with card payments" };
export const dynamic = "force-dynamic";

/**
 * Help for the Card payments page (#2149): the setup steps with a marked picture placeholder for each. Same access as the
 * Card payments page itself; it shows words only and changes nothing.
 */
export default async function ClubCardPaymentsHelpPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const page = await loadClubCardPaymentsPage(organizationId, access.capabilities);
  if (!page) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/card-payments`}>Back to Card payments</BackLink>
      <section aria-labelledby="card-payments-help-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Help</p>
          <h2 id="card-payments-help-heading">Help with card payments</h2>
        </div>
        <ClubCardPaymentsGuide helpLink={false} organizationId={organizationId} pictures />
        <div className={styles.planHelp}>
          <h3 className={styles.helpTitle}>Payment plans</h3>
          <p className="quiet-copy">
            A payment plan splits one amount into 2 to 6 payments of at least $10.00, each with its own due date. Make one on the
            Charges page and type the payer&apos;s email address. On the morning of each due date the payer is emailed a private link
            for that payment, and one reminder a week later if it is still unpaid. You can cancel the unpaid payments at any time;
            payments already made stay paid.
          </p>
          {clubAutopayEnabled() ? (
            <p className="quiet-copy">
              Automatic charges are your choice for each plan (Square and Stripe only). When you offer them, the payer may tick a
              box while paying one payment; the card is then charged on the later due dates, for the amounts they agreed to. A
              refused card is tried once more after 3 days, then the payer is emailed a pay link and you are told. The payer can
              stop it from their emails, and you can stop it on the Charges page. If a Square account was connected before this
              was added, disconnect it and connect it again first on the{" "}
              <Link href={`/account/clubs/${organizationId}/card-payments`}>Card payments page</Link>.
            </p>
          ) : (
            <p className="quiet-copy">Nothing is charged automatically and no card is saved.</p>
          )}
        </div>
      </section>
    </>
  );
}
