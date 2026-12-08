import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackLink } from "@/components/back-link";
import { ClubRosterCharts } from "@/components/club-roster-charts";
import { getPrisma } from "@/lib/prisma";
import { loadAreaRosterCharts } from "@/modules/club-roster-charts/repository";
import { yearLabel } from "@/modules/club-rosters/home-view";
import { currentAreaCoordinatorMaySeeClub } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Roster charts", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Any club's roster charts, view only, for an Area Coordinator (#1704). Counts and age groups only: no birth dates, no
 * names and no birthdays list. Only for a club that has switched the optional feature on; otherwise "not found", so a
 * club that never used it shows nothing. A club outside the coordinator's ministries answers like a missing one (#843).
 */
export default async function AreaClubRosterChartsPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  if (!(await currentAreaCoordinatorMaySeeClub(organizationId))) notFound();
  const club = await getPrisma().organization.findUnique({
    where: { id: organizationId },
    select: { type: true, isActive: true },
  });
  if (!club || club.type !== "CLUB" || !club.isActive) notFound();
  const view = await loadAreaRosterCharts(organizationId);
  if (!view) notFound();
  return (
    <>
      <BackLink href={`/account/area/${encodeURIComponent(organizationId)}`}>Back to the club</BackLink>
      <section aria-labelledby="roster-charts-heading" className="public-manage-card">
        <div className="public-manage-card-heading">
          <p className="public-registration-eyebrow">{`Club year ${yearLabel(view.clubYear)}`}</p>
          <h2 id="roster-charts-heading">Roster charts</h2>
        </div>
        <p className="quiet-copy">
          Counts of the active people on the club&apos;s roster this club year, with age groups. Each chart has a table you can
          open under it. No names or birth dates are shown here.
        </p>
        <ClubRosterCharts action={`/account/area/${organizationId}/charts`} view={view} />
      </section>
    </>
  );
}
