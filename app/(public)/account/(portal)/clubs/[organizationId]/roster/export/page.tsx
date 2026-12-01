import type { Metadata } from "next";
import { BackLink } from "@/components/back-link";
import { RosterExportBuilder } from "@/components/roster-export-builder";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { listRosterExportFormats } from "@/modules/club-rosters/export-repository";
import { isClubFeatureEnabled } from "@/modules/club-features/repository";
import { CLUB_UNITS_FEATURE_KEY } from "@/modules/club-units/domain";
import { clubAccessClosed } from "@/components/club-access-closed";

export const metadata: Metadata = { title: "Roster export builder" };
export const dynamic = "force-dynamic";

export default async function ClubRosterExportPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const [formats, unitsEnabled] = await Promise.all([listRosterExportFormats(organizationId), isClubFeatureEnabled(organizationId, CLUB_UNITS_FEATURE_KEY)]);
  return (
    <>
      <BackLink href={`/account/clubs/${organizationId}/roster`}>Back to {access.club.name}&apos;s roster</BackLink>
      <RosterExportBuilder
        canSeeBirthDates={access.capabilities.seeBirthDates}
        canSeeGuardians={access.capabilities.guardians}
        unitsEnabled={unitsEnabled}
        initialFormats={formats}
        organizationId={organizationId}
      />
    </>
  );
}
