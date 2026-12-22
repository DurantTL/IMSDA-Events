import type { Metadata } from "next";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubHonorsGridPreview } from "@/components/club-honors-grid-preview";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { listActiveHonorOptions } from "@/modules/honors/member-honor-repository";

export const metadata: Metadata = { title: "Check an honors spreadsheet" };
export const dynamic = "force-dynamic";

/** Previews a club's own honors spreadsheet, for the roles that record honors. Nothing is saved. */
export default async function ClubHonorsImportPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  return <ClubHonorsGridPreview honorOptions={await listActiveHonorOptions()} organizationId={organizationId} />;
}
