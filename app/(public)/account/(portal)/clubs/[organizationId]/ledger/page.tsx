import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubLedger } from "@/components/club-ledger";
import { ClubLedgerNav } from "@/components/club-ledger-nav";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_LEDGER_FEATURE_KEY } from "@/modules/club-ledger/domain";
import { loadClubLedger } from "@/modules/club-ledger/repository";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Club ledger" };
export const dynamic = "force-dynamic";

/**
 * The optional club ledger (#1693): the club's money in and out for a year, with a running balance. Record-keeping only;
 * nothing is paid or taken here. Only the club's director and deputy (and staff acting as the director) can see it. A
 * registrar or reporter is told it is not part of their role; another club, and a club that has not switched it on in Club
 * settings, get "not found".
 */
export default async function ClubLedgerPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ year?: string | string[] }>;
}) {
  const [{ organizationId }, { year }] = await Promise.all([params, searchParams]);
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  if (!(await isClubFeatureEnabled(organizationId, CLUB_LEDGER_FEATURE_KEY))) notFound();
  if (!access.capabilities.editProfile) return clubAccessClosed({ state: "ROLE_NOT_ALLOWED" });
  const view = await loadClubLedger(organizationId, access.capabilities, year);
  if (!view) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/club-info#club-optional-features`}>Back to Club settings</BackLink>
      <section aria-labelledby="club-ledger-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{access.club.name}</p>
          <h2 id="club-ledger-heading">Club ledger</h2>
        </div>
        <ClubLedgerNav current="ledger" organizationId={organizationId} />
        <p className="quiet-copy">
          Record the club&apos;s money in and out, with a running balance. This only keeps records: no payment is taken or sent.
          Only your club&apos;s director and deputy, or conference staff acting as your director, can see it. A line you got wrong is voided, not deleted, so the history stays. Dues and the year-end summary for your church treasurer are on the pages above.
          You can turn this off in <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; your lines are kept.
        </p>
        <ClubLedger organizationId={organizationId} view={view} />
      </section>
    </>
  );
}
