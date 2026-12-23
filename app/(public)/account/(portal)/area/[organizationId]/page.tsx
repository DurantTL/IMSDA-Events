import type { Metadata } from "next";
import { Download } from "lucide-react";
import { NavigationLink as Link } from "@/components/navigation-link";
import { CoordinatorSetupHelp } from "@/components/role-setup-help";
import { notFound } from "next/navigation";
import { ClubGuardiansPanel } from "@/components/club-guardians-panel";
import styles from "./area-club-page.module.css";
import { ClubOverview } from "@/components/club-overview";
import { getPrisma } from "@/lib/prisma";
import { canSeeIssuesTextForAreaClub } from "@/modules/background-checks/notes-access";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_ROSTER_CHARTS_FEATURE_KEY } from "@/modules/club-roster-charts/domain";
import { resolveAreaGuardianViewer } from "@/modules/club-rosters/guardians-access";
import { currentAreaCoordinatorMaySeeClub } from "@/modules/organizations/area-coordinators";

export const metadata: Metadata = { title: "Club", robots: { index: false, follow: false, nocache: true } };
export const dynamic = "force-dynamic";

/**
 * Any club, view only, for an Area Coordinator (#387). Ages only, no birth
 * dates. The hero, menu and "View only" notice come from the layout (#722).
 * Sterling Volunteers status, counts and the full note are shown for the
 * club's adults (#443). Guardian contacts (#510) are shown for every club:
 * coordinators need them during events. School type and church membership
 * are shown too, view only (#1758).
 */
export default async function AreaClubPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  // Out of the coordinator's ministries answers like a missing club (#843).
  const areaCoordinatorActive = await currentAreaCoordinatorMaySeeClub(organizationId);
  if (!areaCoordinatorActive) notFound();
  const club = await getPrisma().organization.findUnique({
    where: { id: organizationId },
    select: { type: true, isActive: true },
  });
  if (!club || club.type !== "CLUB" || !club.isActive) notFound();
  // The full note for a club in scope only (#443); a club director never gets it.
  const includeNotes = canSeeIssuesTextForAreaClub({ areaCoordinatorActive }, club);

  const guardianViewer = await resolveAreaGuardianViewer(organizationId);
  // The optional roster charts (#1704): offered only when the club has switched them on, so a club that never did shows nothing.
  const showRosterCharts = await isClubFeatureEnabled(organizationId, CLUB_ROSTER_CHARTS_FEATURE_KEY);

  return (
    <>
      <p className={styles.linkRow}>
        <Link className={styles.exportLink} href={`/account/area-clubs/roster-export?club=${encodeURIComponent(organizationId)}`}>
          <Download aria-hidden="true" size={15} /> Export this club&apos;s roster
        </Link>
        {showRosterCharts && (
          <Link className={styles.exportLink} href={`/account/area/${encodeURIComponent(organizationId)}/charts`}>
            Roster charts
          </Link>
        )}
      </p>
      <ClubOverview
        portalView
        backgroundChecks={{ includeNotes }}
        honorsHref={`/account/area/${organizationId}/honors`}
        organizationId={organizationId}
        reportHref={(month) => `/account/area/${organizationId}/reports/${month}`}
        adventurerReportHref={(month) => `/account/area/${organizationId}/reports/${month}`}
        reportsEditable={false}
        // School type and church membership, view only (#1758): an active Area Coordinator (checked above) sees them for
        // every active club in their ministries (#843).
        schoolDetails
      />
      {guardianViewer && <ClubGuardiansPanel emptyHelp={<CoordinatorSetupHelp context="emergency contacts" id="club-no-emergency-contacts" />} organizationId={organizationId} viewer={guardianViewer} />}
    </>
  );
}
