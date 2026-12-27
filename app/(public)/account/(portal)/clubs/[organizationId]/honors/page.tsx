import type { Metadata } from "next";
import { ClubHonorsWorkspace } from "@/components/club-honors-workspace";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { requireHonorsArchiveAccess } from "@/modules/honors/member-honor-access";
import { clubYearFor } from "@/modules/club-rosters/domain";
import { listActiveHonorOptions, listClubHonorsPage } from "@/modules/honors/member-honor-repository";
import { clubAccessClosed } from "@/components/club-access-closed";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { REQUIREMENT_TRACKING_FEATURE_KEY } from "@/modules/requirement-progress/domain";

export const metadata: Metadata = { title: "Honors" };
export const dynamic = "force-dynamic";

/**
 * A club's own Honors page (#486): the same roster roles that can edit the
 * roster (director, deputy, registrar) can record and edit honors here.
 */
export default async function ClubHonorsPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const canArchive = await requireHonorsArchiveAccess(organizationId).then(() => true, () => false);
  const clubYear = clubYearFor(new Date());
  const [rows, honors, requirementTracking] = await Promise.all([
    listClubHonorsPage(organizationId, clubYear),
    listActiveHonorOptions(),
    // Off by default (#1689): a club that never switches it on sees nothing new here.
    isClubFeatureEnabled(organizationId, REQUIREMENT_TRACKING_FEATURE_KEY),
  ]);
  return (
    <>
      <ClubHonorsWorkspace
        canArchive={canArchive}
        canSignOff={access.capabilities.manageTeam}
        canVoid={access.capabilities.manageTeam}
        clubYear={clubYear}
        honorOptions={honors}
        honorPageBase={`/account/clubs/${organizationId}/honors`}
        initialRows={rows}
        organizationId={organizationId}
        requirementTracking={requirementTracking}
      />
    </>
  );
}
