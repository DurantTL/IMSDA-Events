import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubDues } from "@/components/club-dues";
import { ClubLedgerNav } from "@/components/club-ledger-nav";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_LEDGER_FEATURE_KEY } from "@/modules/club-ledger/domain";
import { parseDuesFilter } from "@/modules/club-ledger/dues-domain";
import { loadClubDues } from "@/modules/club-ledger/dues-repository";
import { getClubRoleAccessForPage } from "@/modules/club-rosters/access";

export const metadata: Metadata = { title: "Club dues" };
export const dynamic = "force-dynamic";

/**
 * Dues, inside the optional club ledger (#1693): the club's dues for a club year, who has paid and who still owes. A
 * payment recorded here is a money-in line in the ledger, so the balance stays in one place. Same gate as the ledger: the
 * club's director and deputy (and staff acting as the director); a registrar or reporter is told it is not part of their
 * role; another club, and a club that has not switched the ledger on, get "not found".
 */
export default async function ClubDuesPage({
  params,
  searchParams,
}: {
  params: Promise<{ organizationId: string }>;
  searchParams: Promise<{ clubYear?: string | string[]; filter?: string | string[] }>;
}) {
  const [{ organizationId }, { clubYear, filter }] = await Promise.all([params, searchParams]);
  const access = await getClubRoleAccessForPage(organizationId);
  if (access.state !== "OK") return clubAccessClosed(access);
  if (!(await isClubFeatureEnabled(organizationId, CLUB_LEDGER_FEATURE_KEY))) notFound();
  if (!access.capabilities.editProfile) return clubAccessClosed({ state: "ROLE_NOT_ALLOWED" });
  const view = await loadClubDues(organizationId, access.capabilities, clubYear);
  if (!view) notFound();
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/club-info#club-optional-features`}>Back to Club settings</BackLink>
      <section aria-labelledby="club-dues-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{access.club.name}</p>
          <h2 id="club-dues-heading">Club dues</h2>
        </div>
        <ClubLedgerNav current="dues" organizationId={organizationId} />
        <p className="quiet-copy">
          Set the dues for a club year, record what each member pays, and see who still owes. Each payment is added to your club ledger as money in under Dues, and voiding it puts the amount back on what the member owes.
          Only your club&apos;s director and deputy, or conference staff acting as your director, can see this. Nothing is charged here: it only keeps records.
        </p>
        <ClubDues filter={parseDuesFilter(filter)} organizationId={organizationId} view={view} />
      </section>
    </>
  );
}
