import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { clubAccessClosed } from "@/components/club-access-closed";
import { ClubHonorArchive } from "@/components/club-honor-archive";
import { getRosterAccessStateForPage } from "@/modules/club-rosters/access";
import { listHonorArchive } from "@/modules/honors/archive-repository";
import { requireHonorsArchiveAccess } from "@/modules/honors/member-honor-access";

export const metadata: Metadata = { title: "Past members' honors" };
export const dynamic = "force-dynamic";

/** A club's past-member archive (ADR 0025): its own director and deputy only. */
export default async function ClubHonorArchivePage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { organizationId } = await params;
  const access = await getRosterAccessStateForPage(organizationId);
  if (access.state !== "OPEN") return clubAccessClosed(access);
  if (!(await requireHonorsArchiveAccess(organizationId).then(() => true, () => false))) notFound();
  return <ClubHonorArchive organizationId={organizationId} people={await listHonorArchive(organizationId)} />;
}
