import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AdminPageHeader } from "@/components/admin-page-header";
import { ClubYmmsImportWorkspace } from "@/components/club-ymms-import-workspace";
import { getPrisma } from "@/lib/prisma";
import { getCurrentSession } from "@/modules/access/current-session";
import { staffLoginRedirectPath } from "@/modules/access/login-redirect";
import { ymmsClubYears } from "@/modules/club-imports/ymms-repository";
import { canAdministerClubOrganization } from "@/modules/organizations/access";

export const metadata: Metadata = { title: "Bring in members from YMMS" };
export const dynamic = "force-dynamic";

/** The one-time move of one Adventurer club's member list from YMMS (#842), for the staff who run the club import. */
export default async function ClubYmmsImportPage({ params }: { params: Promise<{ organizationId: string }> }) {
  const { user } = await getCurrentSession();
  if (!user) redirect(await staffLoginRedirectPath());
  const { organizationId } = await params;
  if (!(await canAdministerClubOrganization(user, organizationId))) redirect("/no-access?from=club-only");
  const club = await getPrisma().organization.findUnique({
    where: { id: organizationId },
    select: { type: true, name: true, isActive: true, clubKind: true, guestEventId: true },
  });
  if (!club || club.type !== "CLUB" || club.guestEventId !== null || club.clubKind !== "ADVENTURER") notFound();
  const clubHref = `/admin/organizations/${organizationId}/club`;
  return (
    <section className="page-stack">
      <AdminPageHeader path={`${clubHref}/ymms-import`} parentName={club.name} back={{ href: clubHref, label: `Back to ${club.name}` }} />
      <div className="page-intro">
        <div>
          <p className="eyebrow">Move from YMMS · staff</p>
          <h2 translate="no">{club.name}</h2>
          <p>
            Bring this club&apos;s member list over from a YMMS export. Only names, birth dates, gender, role and class are read.
            Health, medical, insurance, address, emergency contact and Sterling Volunteers or background check columns are never
            imported. The file isn&apos;t stored.
          </p>
        </div>
      </div>
      {club.isActive
        ? <ClubYmmsImportWorkspace clubYears={ymmsClubYears()} organizationId={organizationId} />
        : <p className="inline-notice" role="status">This club is inactive. Reactivate it before bringing members over. <Link href={clubHref}>Back to the club</Link>.</p>}
    </section>
  );
}
