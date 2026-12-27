import type { Metadata } from "next";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubHonorsGridPreview } from "@/components/club-honors-grid-preview";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { listHonorsGridImports } from "@/modules/honors/grid-import-repository";
import { listActiveHonorOptions } from "@/modules/honors/member-honor-repository";

export const metadata: Metadata = { title: "Import an honors spreadsheet" };
export const dynamic = "force-dynamic";

/** A club's own honors spreadsheet: preview and save, for the roles that record honors. */
export default async function ClubHonorsImportPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  const [honorOptions, imports] = await Promise.all([listActiveHonorOptions(), listHonorsGridImports(organizationId)]);
  return <ClubHonorsGridPreview canUndo={access.capabilities.manageTeam} honorOptions={honorOptions} imports={imports} organizationId={organizationId} />;
}
