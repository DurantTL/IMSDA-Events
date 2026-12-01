import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubUnits } from "@/components/club-units";
import { loadClubUnits } from "@/modules/club-units/repository";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { yearLabel } from "@/modules/club-rosters/home-view";

export const metadata: Metadata = { title: "Units" };
export const dynamic = "force-dynamic";

/**
 * The optional units page (#1690): this club year's units and who is in each. Only the club's director and deputy (and staff
 * acting as the director), and only while the club has switched units on in Club settings; anyone else, and a club that has
 * not, gets "not found". The counselor, captain and scribe are labels, not logins.
 */
export default async function ClubUnitsPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const list = await loadClubUnits(organizationId, access.capabilities);
  if (!list) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/club-info#club-optional-features`}>Back to Club settings</BackLink>
      <section aria-labelledby="units-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{`Club year ${yearLabel(list.clubYear)}`}</p>
          <h2 id="units-heading">Units</h2>
        </div>
        <p className="quiet-copy">
          Split your club into units, choose a counselor, captain and scribe from your roster, and place each member in one unit.
          Units are for this club year. Your <a href={`${base}/roster`}>roster</a> shows each person&apos;s unit and can be filtered by it.
          Only your club&apos;s director and deputy can change units. You can turn them off in{" "}
          <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; your units are kept.
        </p>
        <ClubUnits list={list} organizationId={organizationId} />
      </section>
    </>
  );
}
