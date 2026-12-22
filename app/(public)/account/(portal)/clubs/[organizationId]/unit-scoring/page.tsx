import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubUnitScoring } from "@/components/club-unit-scoring";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { loadClubUnitScoring } from "@/modules/club-unit-scoring/repository";

export const metadata: Metadata = { title: "Unit scoring" };
export const dynamic = "force-dynamic";

/**
 * The optional unit scoring page (#494): what units are scored on, each meeting's scores and the unit rankings for the club
 * year. Only the club's director and deputy (and staff acting as the director), and only while the club has switched unit
 * scoring on in Club settings; anyone else, and a club that has not, gets "not found". Nothing here is shown to other clubs.
 */
export default async function ClubUnitScoringPage({ params, searchParams }: { params: Promise<{ organizationId: string }>; searchParams: Promise<{ meeting?: string | string[] }> }) {
  const { organizationId } = await params;
  const { meeting } = await searchParams;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const page = await loadClubUnitScoring(organizationId, access.capabilities, typeof meeting === "string" ? meeting : undefined);
  if (!page) notFound();
  const base = `/account/clubs/${organizationId}`;
  return (
    <>
      <BackLink href={`${base}/tools`}>Back to Club tools</BackLink>
      <section aria-labelledby="unit-scoring-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{`Club year ${page.clubYear}`}</p>
          <h2 id="unit-scoring-heading">Unit scoring</h2>
        </div>
        <p className="quiet-copy">
          Choose what your units are scored on, enter each unit&apos;s points for a meeting, and see the unit rankings for the club
          year. Scores are only numbers, and only your club&apos;s director and deputy can see or enter them. Nothing is shown to other
          clubs. You can turn this off in <a href={`${base}/club-info#club-optional-features`}>Club settings</a>; your scores are kept.
        </p>
        <ClubUnitScoring organizationId={organizationId} page={page} />
      </section>
    </>
  );
}
