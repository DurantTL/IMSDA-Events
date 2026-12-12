import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubCardPayments } from "@/components/club-card-payments";
import { ClubCardPaymentsGuide } from "@/components/club-card-payments-guide";
import { isConnectResult } from "@/modules/club-payments/domain";
import { loadClubCardPaymentsPage } from "@/modules/club-payments/page-data";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Card payments" };
export const dynamic = "force-dynamic";

/**
 * The optional Card payments page (#2093): connect the church's Square account, and see whether the conference has
 * approved it. Only the club's director and deputy (and staff acting as the director), and only while the club has Card
 * payments switched on; anyone else, and a club that has not, gets "not found". Nothing is charged here.
 */
export default async function ClubCardPaymentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ result?: string }>;
}) {
  const { organizationId } = await params;
  const { result } = await searchParams;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const page = await loadClubCardPaymentsPage(organizationId, access.capabilities);
  if (!page) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/club-info#club-optional-features`}>Back to Club settings</BackLink>
      <section aria-labelledby="card-payments-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">Club settings</p>
          <h2 id="card-payments-heading">Card payments</h2>
        </div>
        <p className="quiet-copy">
          Card payments from your club&apos;s families go into your local church&apos;s own account, not the conference&apos;s. Your
          church treasurer should agree before you connect, and the conference approves each connection. Only your club&apos;s
          director and deputy can connect or disconnect. You can turn this off in{" "}
          <a href={`${base}/club-info#club-optional-features`}>Club settings</a>.
        </p>
        <ClubCardPayments organizationId={organizationId} page={page} result={isConnectResult(result) ? result : null} />
        <ClubCardPaymentsGuide helpLink organizationId={organizationId} pictures={false} />
      </section>
    </>
  );
}
