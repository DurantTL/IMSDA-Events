import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubCharges } from "@/components/club-charges";
import { clubPaymentProviderLabels } from "@/modules/club-payments/domain";
import { loadClubChargesPage } from "@/modules/club-payments/charge-repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Card payment charges" };
export const dynamic = "force-dynamic";

/**
 * The club's Charges page (#2094): make a charge that can be paid by card into the church's own account, copy its private pay
 * link, email it, and cancel it. Only the club's director and deputy (and staff acting as the director), and only while the club
 * has Card payments switched on; anyone else, and a club that has not, gets "not found".
 */
export default async function ClubChargesPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const page = await loadClubChargesPage(organizationId, access.capabilities);
  if (!page) notFound();
  const base = `/account/clubs/${organizationId}`;
  const providerLabel = page.provider ? clubPaymentProviderLabels[page.provider] : "payment";
  return (
    <>
      <BackLink href={`${base}/card-payments`}>Back to Card payments</BackLink>
      <section aria-labelledby="club-charges-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Card payments</p>
          <h2 id="club-charges-heading">Charges</h2>
        </div>
        <p className="quiet-copy">
          Make a charge, then send the family its private pay link. They pay by card on a page that needs no sign-in, and the money goes
          into your church&apos;s own {providerLabel} account. A charge is marked paid only when {providerLabel} confirms it.
        </p>
        <ClubCharges organizationId={organizationId} page={page} />
      </section>
    </>
  );
}
